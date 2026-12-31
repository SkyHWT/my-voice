"""Server-side WebRTC signalling. The short-lived credential never leaves this process."""
from dataclasses import dataclass, field
from http.client import HTTPSConnection, HTTPException
import json
import re
import ssl
import time
import uuid
from threading import Event, Thread

HOST = 'api.sign-speak.com'
CALLS = '/v1/realtime/calls'
MINT = '/realtime/client_secrets'
BASE = '/api/iris/live'
ROUTES = (BASE, BASE+'/offer', BASE+'/pulse', BASE+'/end')
LIFETIME = 120
HEARTBEAT = 16
RESERVATION = 30  # Live video seconds. The budget reserves 60 upload seconds.
MAX_SDP = 65536


class Refused(Exception):
    def __init__(self, status=502):
        self.status = status
        super().__init__('signalling')


def check(ok, status=502):
    if not ok:
        raise Refused(status)


def location(value):
    # Neither the browser nor the upstream can select a host or arbitrary DELETE path.
    check(isinstance(value, str))
    path = value.removeprefix('https://'+HOST)
    check(re.fullmatch(CALLS + r'/[A-Za-z0-9_-]{1,200}', path))
    return path


def call(method, path, body, secret):
    """Direct TLS signalling only. http.client has no redirect or proxy processing."""
    if method == 'POST':
        check(path == CALLS)
    else:
        check(method == 'DELETE' and location(path) == path)
    conn = HTTPSConnection(HOST, timeout=8 if method == 'POST' else 4,
                           context=ssl.create_default_context())
    try:
        headers = {'Authorization': 'Bearer '+secret, 'User-Agent': 'VideoClient/1.0'}
        if body is not None:
            headers['Content-Type'] = 'application/sdp'
        conn.request(method, path, body, headers)
        response = conn.getresponse()
        if method == 'DELETE' or response.status != 201:
            return response.status, None, b''
        locations = response.headers.get_all('Location', [])
        check(len(locations) == 1)
        target = location(locations[0])
        # Preserve a safe cleanup target even if the SDP is truncated or invalid.
        try:
            answer = response.read(MAX_SDP*2+1)
        except (OSError, HTTPException):
            answer = b''
        return response.status, target, answer
    except (OSError, HTTPException, ValueError):
        raise Refused() from None
    finally:
        conn.close()


def mint(gateway):
    packet = dict(session=dict(modalities=['slr'], slr=dict(model=gateway.model, fps=15)),
                  expires_after_seconds=60)
    status, row, _ = gateway._http('POST', MINT, json.dumps(packet).encode(), None, 8)
    check(status in (200, 201) and isinstance(row, dict))
    auth = row.get('client_secret')
    secret = auth.get('value') if isinstance(auth, dict) else None
    check(isinstance(secret, str) and re.fullmatch(r'[!-~]{1,4096}', secret))
    servers = row.get('ice_servers')
    check(isinstance(servers, list) and len(servers) <= 32)
    ice = []
    for server in servers:
        check(isinstance(server, dict))
        urls = server.get('urls')
        if isinstance(urls, str):
            urls = [urls]
        check(isinstance(urls, list) and 1 <= len(urls) <= 64)
        check(all(isinstance(url, str) and re.fullmatch(r'(?:stun|turn)s?:[^\s@/]{1,1024}', url)
                  for url in urls))
        item = dict(urls=urls)
        for key in ('username', 'credential'):
            if key in server:
                value = server[key]
                check(isinstance(value, str) and len(value) <= 4096 and value.isprintable())
                item[key] = value
        ice.append(item)
    check(all(secret not in v and 'client_secret' not in v for r in ice
              for v in [*r['urls'], r.get('username',''), r.get('credential','')]))
    return secret, ice


def header(headers, name, pattern):
    values = headers.get_all(name, [])
    check(len(values) == 1 and re.fullmatch(pattern, values[0]), 400)
    return values[0]


@dataclass(repr=False)
class Session:
    owner: tuple
    id: str = field(default_factory=lambda: uuid.uuid4().hex)
    born: float = field(default_factory=time.monotonic)
    last: float = field(default_factory=time.monotonic)
    secret: str = ''
    target: str = ''
    offered: bool = False
    seq: int = -1
    claimed: float = 0
    signing_since: float | None = None
    measured: float = 0
    closed: Event = field(default_factory=Event)
    answered: Event = field(default_factory=Event)

    def record(self, headers, now, ending):
        # Pulses contain cumulative usage. A delayed update cannot undo a stop.
        if ending and 'X-Iris-Seq' not in headers:
            seq = self.seq + 1
        else:
            seq = int(header(headers, 'X-Iris-Seq', r'[0-9]{1,10}'))
        amount = float(header(headers, 'X-Iris-Seconds', r'[0-9]{1,9}(?:\.[0-9]{1,9})?'))
        signing = not ending and header(headers, 'X-Iris-Signing', '[01]') == '1'
        self.claimed = max(self.claimed, min(amount, now-self.born))
        if seq <= self.seq:
            return
        self.seq, self.last = seq, now
        if signing and self.signing_since is None:
            self.signing_since = now
        elif not signing and self.signing_since is not None:
            self.measured += now - self.signing_since
            self.signing_since = None

    def usage(self, now):
        duration = self.measured
        if self.signing_since is not None:
            duration += now - self.signing_since
        return min(LIFETIME, now-self.born, max(self.claimed, duration))


class Calls:
    """A single site slot shared with the upload client. Network I/O stays outside its lock."""
    def __init__(self, service):
        self.service = service
        self.lock = service.lock
        self.gateway = service.gateway
        self.current = None
        self.closing = False
        self.workers = set()
        self.pending = set()
        self.lifetime, self.heartbeat = LIFETIME, HEARTBEAT
        self.credits = {}

    def _delete(self, target, secret):
        try:
            self.gateway.call('DELETE', target, None, secret)
        except Exception:
            pass  # Best effort. Never log transport exceptions or authenticated headers.

    def _close(self, session):
        """Called under the service lock, at most once for a given session."""
        if session is not self.current:
            return
        self.current = None
        session.closed.set()
        if session.target:
            self.workers = {w for w in self.workers if w.is_alive()}
            worker = Thread(target=self._delete, args=(session.target,session.secret), daemon=True)
            self.workers.add(worker)
            worker.start()
        session.secret = ''
        try:
            self.service.budget.settle(RESERVATION, session.usage(time.monotonic()), live=True)
        except OSError:
            self.service.budget.exhaust()

    def _watch(self, session):
        while not session.closed.is_set():
            with self.lock:
                if self.current is not session:
                    return
                now = time.monotonic()
                left = min(self.lifetime-(now-session.born), self.heartbeat-(now-session.last))
                if not session.offered:
                    left = min(left, 60-(now-session.born))
                available = self.service.budget.live_allowance(RESERVATION) - session.usage(now)
                if left <= 0 or available <= 0:
                    return self._close(session)
                if session.signing_since is not None:
                    left = min(left, available)
            session.closed.wait(min(left, .5))

    def shutdown(self):
        with self.lock:
            self.closing = True
            if self.current:
                self._close(self.current)
            workers = list(self.workers)
            pending = list(self.pending)
        # A late 201 in an in-flight handler must also result in a DELETE.
        until = time.monotonic()+13
        for t in workers:
            t.join(max(0, until-time.monotonic()))
        for done in pending:
            done.wait(max(0, until-time.monotonic()))

    def transfer(self, owner, ident):
        """One backup upload may exchange its own live slot without a second rate hit."""
        call = self.current
        if call:
            check(call.owner == owner and (not ident or call.id == ident), 429)
            self._close(call)
        credit = self.credits.get(owner)
        if credit and credit[1] > time.monotonic() and (not ident or ident == credit[0]):
            del self.credits[owner]
            return True
        return False

    def start(self, owner):
        with self.lock:
            check(not self.closing and not self.current and not self.service.jobs, 429)
            self.service.budget.reserve(owner[0], RESERVATION, live=True)
            session = self.current = Session(owner)
            self.credits = {k:v for k,v in self.credits.items() if v[1] > session.born}
            self.credits[owner] = (session.id, session.born+LIFETIME+30)
            Thread(target=self._watch, args=(session,), daemon=True).start()
        try:
            secret, ice = mint(self.gateway)
            with self.lock:
                check(self.current is session, 409)
                session.secret = secret
                session.last = time.monotonic()
            return dict(id=session.id, ice_servers=ice)
        except Exception:
            with self.lock:
                self._close(session)
            raise Refused() from None

    def offer(self, session, body):
        with self.lock:
            check(session is self.current and not session.offered and session.secret, 409)
            check(time.monotonic()-session.born < 60, 409)
            session.offered = True
            self.pending.add(session.answered)
            secret = session.secret
        try:
            status, target, answer = self.gateway.call('POST', CALLS, body, secret)
            check(status == 201)
            target = location(target)
            with self.lock:
                closed = self.current is not session
                if not closed:
                    session.target = target
                    session.last = time.monotonic()
            if closed:
                self._delete(target,secret)
                raise Refused(409)
            check(isinstance(answer, bytes) and len(answer) <= MAX_SDP*2
                  and answer.startswith(b'v=0') and secret.encode() not in answer
                  and b'client_secret' not in answer and b'\x00' not in answer)
            return answer
        except Exception:
            with self.lock:
                self._close(session)
            raise Refused() from None
        finally:
            session.answered.set()
            with self.lock:
                self.pending.discard(session.answered)

    def handle(self, handler, owner, length):
        headers, path = handler.headers, handler.path
        if path == BASE:
            check(length == 0, 400)
            return self.start(owner)
        ident = header(headers, 'X-Iris-Live', '[0-9a-f]{32}')
        with self.lock:
            session = self.current
            if not session or session.owner != owner or session.id != ident:
                if path == BASE+'/end':
                    return dict(ended=True)
                raise Refused(409)
            if path != BASE+'/offer':
                check(length == 0, 400)
                ending = path == BASE+'/end'
                try:
                    session.record(headers,time.monotonic(),ending)
                finally:
                    if ending:
                        self._close(session)
                if not ending and session.usage(time.monotonic()) >= self.service.budget.live_allowance(RESERVATION):
                    self._close(session)
                    raise Refused(429)
                return dict(ended=ending)
        check(0 < length <= MAX_SDP, 413)
        check(headers.get_all('Content-Type') == ['application/sdp'], 415)
        body = handler.rfile.read(length)
        check(len(body) == length and body.startswith(b'v=0') and b'\x00' not in body, 400)
        return self.offer(session, body)

    def disconnected(self, owner, ident):
        with self.lock:
            if self.current and self.current.owner == owner and self.current.id == ident:
                self._close(self.current)
