"""Optional, standard-library IRIS client and HTTP adapter for one threaded agent."""
import base64
import iris_live
from collections import deque
from dataclasses import dataclass, field
from email.utils import parsedate_to_datetime
from http.client import HTTPConnection, HTTPException
import json
import math
from pathlib import Path
import re
import select
import socket
from threading import Event, Lock, Thread
import time
import uuid

MODELS = ('iris.5.view', 'iris.5.glance', 'iris.5.gaze')
MAX_BYTES = 8 * 1024 * 1024
DEADLINE = 75
# The shared UTC budget is denominated in upload seconds. Live costs twice as much.
DAILY = 1800
LIVE_RATE = 2
# One clip per browser session and a few for the whole site.
UPLOADS = 3
RETRY = {'rate_limited', 'internal_error', 'overloaded'}
EMPTY = 'No words came back. Sit a little closer and try again.'
LONG = 'Please sign this in shorter parts.'
UNAVAILABLE = "Sentence translation isn't available right now. Try one sign at a time, or type."
BUSY = 'Another sentence is still being translated. Try again in half a minute.'
PACE = 'That was a lot of sentences in a minute. Wait a moment and try again.'
SPENT = "Whole sentences have reached today's limit. Try one sign at a time, or type."
ROUTES = ('/api/iris', '/api/iris/consent', '/api/iris/cancel')
BASE = '/sign/translations'
GATEWAY = r'http://sprite\.internal(/v1/gateway/[A-Za-z0-9_-]{1,128}/[A-Za-z0-9_-]{1,128})'


class Error(Exception):
    """All codes are local constants. Never echo raw provider errors or inputs."""
    def __init__(self, code, status=502, public=UNAVAILABLE):
        self.code, self.status, self.public = code, status, public
        super().__init__(code)


def require(ok, status=400):
    if not ok:
        raise Error('rejected', status)


def validate_clip(data, mime):
    # EBML with the WebM DocType, or an ISO BMFF ftyp box with a video brand.
    if mime == 'video/webm':
        good = data.startswith(b'\x1aE\xdf\xa3') and b'\x42\x82\x84webm' in data[:512]
    elif mime == 'video/mp4':
        size = int.from_bytes(data[:4], 'big')
        good = (16 <= size <= len(data) and size % 4 == 0 and data[4:8] == b'ftyp'
                and data[8:12] in (b'isom', b'iso2', b'iso4', b'iso5', b'iso6', b'iso8',
                                   b'mp41', b'mp42', b'avc1', b'M4V ', b'cmfc'))
    else:
        good = False
    require(good, 415)
    require(len(data) <= MAX_BYTES, 413)


def seconds(row):
    usage = row.get('usage')
    n = usage.get('input_seconds') if isinstance(usage, dict) else None
    if type(n) in (int, float) and 0 <= n < math.inf:
        return n
    return None


def result(row):
    text = row.get('text')
    amount = seconds(row)
    if not isinstance(text, str) or amount is None:
        raise Error('bad_response')
    text = ' '.join(''.join(c for c in text if c.isprintable() or c.isspace()).split())
    if not text:
        raise Error('empty', 422, EMPTY)
    if len(text) > 240:
        raise Error('long', 422, LONG)
    confidence = row.get('confidence')
    if type(confidence) not in (int, float) or not -math.inf < confidence < math.inf:
        confidence = None
    return dict(text=text, seconds=amount, confidence=confidence)


def retry_delay(header, attempt):
    if header:
        try:
            if re.fullmatch(r'[0-9]{1,12}', header):
                return int(header)
            return max(0, parsedate_to_datetime(header).timestamp() - time.time())
        except (ValueError, TypeError, OverflowError, OSError):
            pass
    return .5 * 2**attempt


@dataclass
class Job:
    key: str = field(default_factory=lambda: uuid.uuid4().hex)
    id: str = ''
    stop: Event = field(default_factory=Event)
    finished: Event = field(default_factory=Event)
    terminal: bool = False
    billed: float | None = None
    uncertain: bool = False
    cancel_lock: Lock = field(default_factory=Lock)
    cancel_sent: bool = False

    def check(self, end):
        if self.stop.is_set():
            raise Error('canceled', 409)
        if time.monotonic() >= end:
            raise Error('timeout', 504)

    def wait(self, delay, end):
        self.stop.wait(max(0, min(delay, end - time.monotonic())))
        self.check(end)

    def observe(self, row):
        amount = seconds(row)
        if amount is not None:
            self.billed = max(self.billed or 0, amount)


class Gateway:
    """Only server-minted RTC sessions can use the direct signalling transport."""
    call = staticmethod(iris_live.call)

    def __init__(self, url, model=MODELS[0]):
        match = re.fullmatch(GATEWAY, url)
        if not match or model not in MODELS:
            raise ValueError('Check the managed IRIS gateway and model.')
        self.host, self.port, self.prefix = 'sprite.internal', 80, match[1]
        self.model = model
        self.poll = .65

    def _http(self, method, path, body, key, timeout):
        http = HTTPConnection(self.host, self.port, timeout=timeout)
        headers = {'User-Agent': 'VideoClient/1.0', 'Accept': 'application/json'}
        if key:
            headers['Idempotency-Key'] = key
        if body is not None:
            headers['Content-Type'] = 'application/json'
        try:
            http.request(method, self.prefix + path, body, headers)
            reply = http.getresponse()
            raw = reply.read(262145)
            if len(raw) > 262144 or reply.headers.get_content_type() != 'application/json':
                raise Error('bad_response')
            row = json.loads(raw.decode('utf-8'))
            if not isinstance(row, dict):
                raise Error('bad_response')
            return reply.status, row, reply.getheader('Retry-After')
        except (OSError, HTTPException, ValueError, RecursionError):
            raise Error('gateway') from None
        finally:
            http.close()

    def request(self, job, end, method, path, body=None, key=None):
        for attempt in range(3):
            job.check(end)
            if path == BASE:
                job.uncertain = True
            status, row, retry = self._http(method, path, body, key,
                                            max(.001, end - time.monotonic()))
            if status in (200, 202):
                return row
            if path == BASE:
                job.uncertain = False
            error = row.get('error')
            code = error.get('code') if isinstance(error, dict) else None
            if (not isinstance(code, str) or code not in RETRY or attempt == 2
                    or status in (401, 402) or 300 <= status < 400):
                raise Error('provider')
            job.wait(retry_delay(retry, attempt), end)

    def cancel(self, job):
        # A blocked poll must not prevent a second connection from canceling.
        with job.cancel_lock:
            if not job.id or job.terminal or job.cancel_sent:
                return
            job.cancel_sent = True
            try:
                row = self.request(Job(), time.monotonic()+3, 'POST',
                                   BASE+'/'+job.id+'/cancel', key=job.key+'-cancel')
                job.observe(row)
            except Error:
                pass  # Best effort. Keep the reservation when usage is unknown.

    def translate(self, job, data, mime, end, *, hint=None, on_id=None):
        """A bench may resume an existing id. New jobs submit exactly once per key."""
        try:
            if not job.id:
                validate_clip(data, mime)
                packet = dict(model=self.model, response_format='json',
                              input=dict(data=base64.b64encode(data).decode('ascii'), mime_type=mime))
                if hint is not None:
                    require(isinstance(hint, str) and hint.isprintable() and 1 <= len(hint) <= 240)
                    packet['hint'] = hint
                row = self.request(job, end, 'POST', BASE, json.dumps(packet).encode(), job.key)
                ident = row.get('id')
                if not isinstance(ident, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,180}', ident):
                    raise Error('bad_id')
                job.id = ident
                if on_id:
                    on_id(ident)
            elif not re.fullmatch(r'[A-Za-z0-9_-]{1,180}', job.id):
                job.id = ''
                raise Error('bad_id')
            while True:
                row = self.request(job, end, 'GET', BASE+'/'+job.id)
                job.observe(row)
                state = row.get('status')
                if state in ('completed', 'failed', 'canceled'):
                    job.terminal = True
                    if state != 'completed':
                        raise Error(state)
                    job.check(end)
                    return row
                if state not in ('queued', 'processing', 'running', 'in_progress'):
                    raise Error('bad_status')
                job.wait(self.poll, end)
        finally:
            if job.id and not job.terminal:
                self.cancel(job)


class Budget:
    """Inputs are video seconds. Persist only UTC day and upload-equivalent seconds."""
    def __init__(self, directory=None, clock=time.time, daily=DAILY):
        if type(daily) is not int or not 30 <= daily <= DAILY:
            raise ValueError('The daily limit is 30 to 1800 seconds.')
        self.clock = clock
        self.daily = daily
        self.file = Path(directory)/'iris-usage.json' if directory else None
        self.recent = {}
        self.day, self.used = None, 0
        self.blocked = False
        if self.file and self.file.exists():
            self.day, self.used = json.loads(self.file.read_text())
            if type(self.day) is not int or not 0 <= self.used <= DAILY:
                raise ValueError('Invalid usage file.')

    def save(self):
        if self.file:
            temp = self.file.with_suffix('.tmp')
            # Keep any overrun in memory until concurrent refunds have settled.
            temp.write_text(json.dumps([self.day, min(self.daily, self.used)]))
            temp.replace(self.file)

    def reserve(self, visitor, duration, *, transfer=False, live=False):
        units = duration * (LIVE_RATE if live else 1)
        now = self.clock()
        day = int(now // 86400)
        if day != self.day:
            self.day, self.used, self.blocked = day, 0, False
        self.recent = {v: q for v, q in self.recent.items() if q[-1] > now - 60}
        history = self.recent.get(visitor, deque())
        while history and history[0] <= now - 60:
            history.popleft()
        if self.used + units > self.daily:
            raise Error('limit', 429, SPENT)
        if not transfer and len(history) >= 4:
            raise Error('limit', 429, PACE)
        if not transfer:
            history.append(now)
            self.recent[visitor] = history
        self.used += units
        self.save()
        return day

    def live_allowance(self, reserved):
        """Live seconds available to this call, including its own reservation."""
        return (self.daily - self.used) / LIVE_RATE + reserved

    def exhaust(self):
        self.used = self.daily
        self.blocked = True

    def settle(self, duration, billed, *, live=False, day=None):
        # Another upload may already have opened the next UTC day's ledger.
        if billed is None or (day is not None and day != self.day):
            return
        if not live and billed > 30:
            self.exhaust()
        elif not self.blocked:
            difference = (billed - duration) * (LIVE_RATE if live else 1)
            self.used = max(0, self.used + difference)
        self.save()


def gone(sock):
    try:
        return bool(select.select([sock], [], [], 0)[0]) and not sock.recv(1, socket.MSG_PEEK)
    except OSError:
        return True


def single(headers, name):
    values = headers.get_all(name, [])
    require(len(values) == 1)
    return values[0]


class Iris:
    def __init__(self, gateway, directory=None, *, live=False, daily=DAILY):
        """Uploads only, unless the host asks for real-time calls as well."""
        self.gateway = gateway
        self.budget = Budget(directory, daily=daily)
        self.lock = Lock()
        self.sessions = {}
        self.jobs = {}
        self.timeout = DEADLINE
        self.calls = iris_live.Calls(self) if live else None
        self.routes = ROUTES + (iris_live.ROUTES if live else ())

    def shutdown(self):
        if self.calls:
            self.calls.shutdown()

    def dispatch(self, handler):
        try:
            payload = self.handle(handler)
        except iris_live.Refused as exc:
            return handler.reply(exc.status, dict(error=UNAVAILABLE))
        except Error as exc:
            return handler.reply(exc.status, dict(error=exc.public))
        except TimeoutError:
            return handler.reply(504, dict(error=UNAVAILABLE))
        except OSError:
            return handler.reply(503, dict(error=UNAVAILABLE))
        try:
            if isinstance(payload, bytes):
                return handler.reply(200, payload, 'application/sdp')
            return handler.reply(200, payload)
        except OSError:
            if handler.path in iris_live.ROUTES:
                owner = (handler.visitor, handler.headers.get('X-Iris-Session'))
                ident = payload.get('id') if handler.path == iris_live.BASE else handler.headers.get('X-Iris-Live')
                self.calls.disconnected(owner, ident)
            raise

    def handle(self, handler):
        h, visitor = handler.headers, handler.visitor
        host = single(h, 'Host')
        local = re.fullmatch(r'(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?', host)
        origins = ['https://'+host] + (['http://'+host] if local else [])
        require(h.get_all('Origin', []) == [h.get('Origin')] and h.get('Origin') in origins and
                h.get_all('Sec-Fetch-Site', []) in ([], ['same-origin']) and
                h.get_all('X-My-Voice') == ['1'] and h.get_all('X-Iris-Consent') == ['agreed-v1']
                and not handler.new_cookie, 403)
        require('Transfer-Encoding' not in h and 'Content-Encoding' not in h)
        size = single(h, 'Content-Length')
        require(re.fullmatch(r'[0-9]{1,10}', size))
        length = int(size)
        now = time.monotonic()
        end = now + self.timeout
        with self.lock:
            if handler.path == '/api/iris/consent':
                require(length == 0)
                self.sessions = {k:v for k,v in self.sessions.items() if v[1] > now}
                require(len(self.sessions) < 4096, 429)
                session = uuid.uuid4().hex
                self.sessions[visitor, session] = [0, now + 86400]
                return dict(session=session)
            session = single(h, 'X-Iris-Session')
            record = self.sessions.get((visitor, session))
            require(record and record[1] > now, 403)
        owner = (visitor, session)
        if handler.path in iris_live.ROUTES:
            return self.calls.handle(handler, owner, length)
        with self.lock:
            serial = single(h, 'X-Iris-Clip')
            require(re.fullmatch('[1-9][0-9]{0,8}', serial))
            serial = int(serial)
            if handler.path == '/api/iris/cancel':
                require(length == 0)
                record[0] = max(record[0], serial)
                running = self.jobs.get(owner)
                if running and running[0] == serial:
                    running[1].stop.set()
                return dict(canceled=True)
            require(handler.path == '/api/iris', 404)
            require(serial > record[0], 409)
            require(0 < length <= MAX_BYTES, 413)
            mime = single(h, 'Content-Type').strip().lower()
            require(mime in ('video/webm', 'video/mp4'), 415)
            raw = single(h, 'X-Iris-Seconds')
            require(re.fullmatch(r'[0-9]{1,2}(?:\.[0-9]{1,6})?', raw))
            duration = float(raw)
            require(.5 <= duration <= 20)
            if len(self.jobs) >= UPLOADS or any(who == visitor for who, _ in self.jobs):
                raise Error('busy', 429, BUSY)
            transfer = self.calls.transfer(owner, h.get('X-Iris-Live')) if self.calls else False
            job = Job()
            record[0] = serial
            self.jobs[owner] = (serial, job)
        # Hold the slot through body validation, requests, cancel and settlement.
        try:
            data = bytearray()
            while len(data) < length:
                job.check(end)
                handler.connection.settimeout(max(.001, end - time.monotonic()))
                chunk = handler.rfile.read1(min(65536, length-len(data)))
                require(chunk)
                data.extend(chunk)
            validate_clip(data, mime)
            job.check(end)
            require(not gone(handler.connection))
            with self.lock:
                day = self.budget.reserve(visitor, duration, transfer=transfer)
            outcome = []
            def work():
                try:
                    outcome.append(result(self.gateway.translate(job, data, mime, end)))
                except Error as exc:
                    outcome.append(exc)
                except Exception:
                    outcome.append(Error('gateway'))
                finally:
                    with self.lock:
                        try:
                            # Keep a conservative reservation for a lost receipt.
                            amount = job.billed if job.id or job.uncertain else 0
                            self.budget.settle(duration, amount, day=day)
                        except OSError:
                            self.budget.exhaust()
                            outcome[:] = [Error('usage_storage', 503)]
                        finally:
                            del self.jobs[owner]
                    job.finished.set()

            Thread(target=work, daemon=True).start()
        except BaseException:
            with self.lock:
                self.jobs.pop(owner, None)
            raise
        while not job.finished.wait(min(.05, max(0, end - time.monotonic()))):
            expired = time.monotonic() >= end
            if expired or job.stop.is_set() or gone(handler.connection):
                job.stop.set()
                if job.id:
                    Thread(target=self.gateway.cancel, args=(job,), daemon=True).start()
                raise Error('timeout' if expired else 'canceled', 504 if expired else 409)
        if job.stop.is_set():
            raise Error('canceled', 409)
        if isinstance(outcome[0], Error):
            raise outcome[0]
        return outcome[0]
