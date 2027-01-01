"""Loopback only. Keep request facts for assertions, never video or raw headers."""
import base64
from contextlib import contextmanager
from http.client import HTTPConnection
import ssl
from unittest.mock import patch
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import iris
import iris_live as rtc

PREFIX = '/v1/gateway/test/local'
PATH = PREFIX + iris.BASE
SENTENCE = 'I can meet you'


def loopback(port, model=iris.MODELS[0]):
    # No run-time URL override in the shipping client.
    gateway = iris.Gateway('http://sprite.internal'+PREFIX, model)
    gateway.host, gateway.port, gateway.poll = '127.0.0.1', port, .04
    return gateway


@contextmanager
def serving(server):
    with server:
        thread = threading.Thread(target=server.serve_forever, args=(.03,), daemon=True)
        thread.start()
        try:
            yield server
        finally:
            server.shutdown()
            thread.join()


@contextmanager
def local_signalling(fake):
    """Keep production HTTP serialization and response handling. Substitute a loopback socket."""
    def connect(host, *, timeout, context):
        assert host == rtc.HOST and context.check_hostname and context.verify_mode == ssl.CERT_REQUIRED
        return HTTPConnection(*fake.server_address,timeout=timeout)
    fake.exchange = fake.gateway.call
    with patch.object(rtc,'HTTPSConnection',connect), patch.object(fake.gateway,'call',rtc.call):
        yield


class Fake(ThreadingHTTPServer):
    def __init__(self):
        super().__init__(('127.0.0.1', 0), Handler)
        self.gateway = loopback(self.server_port)
        self.calls = []
        self.jobs = {}
        self.started = threading.Event()
        self.canceled = threading.Event()
        self.scenario = 'ok'
        self.delay = 0
        self.usage = 3
        self.text = SENTENCE
        self.confidence = .78

    def handle_error(self, *args):
        pass

    def count(self, kind):
        return sum(call['kind'] == kind for call in self.calls)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, status, data, retry=None):
        raw = data if isinstance(data, bytes) else json.dumps(data).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(raw)))
        if retry is not None:
            self.send_header('Retry-After', str(retry))
        self.end_headers()
        self.wfile.write(raw)

    def error(self, status, code, retry=None):
        self.send(status, dict(error=dict(code=code, message='private error'), request_id='local'), retry)

    def signal(self):
        assert self.client_address[0]=='127.0.0.1'
        auth=self.headers.get('Authorization','')
        assert auth.startswith('Bearer ')
        data=None
        if self.command=='POST':
            assert self.headers.get_content_type()=='application/sdp'
            data=self.rfile.read(int(self.headers['Content-Length']))
        status,target,answer=self.server.exchange(self.command,self.path,data,auth[7:])
        self.send_response(status)
        if target:
            self.send_header('Location',target)
        self.send_header('Content-Type','application/sdp')
        self.send_header('Content-Length',str(len(answer)))
        self.end_headers()
        self.wfile.write(answer)

    def do_DELETE(self):
        assert self.path.startswith(rtc.CALLS+'/')
        return self.signal()

    def do_POST(self):
        if self.path==rtc.CALLS:
            return self.signal()
        f = self.server
        if self.path.endswith('/cancel'):
            ident = self.path.split('/')[-2]
            if self.path != PATH+'/'+ident+'/cancel' or ident not in f.jobs.values():
                return self.error(404, 'missing')
            f.calls.append(dict(kind='cancel', id=ident))
            f.canceled.set()
            return self.send(200, dict(status='canceled', usage=dict(input_seconds=0)))
        if self.path != PATH:
            return self.error(404, 'missing')
        data = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        key = self.headers.get('Idempotency-Key')
        mime = data['input']['mime_type']
        clip = base64.b64decode(data['input']['data'], validate=True)
        iris.validate_clip(clip, mime)
        assert self.headers['Content-Type'] == 'application/json'
        assert 'Authorization' not in self.headers and self.headers['User-Agent'] == 'VideoClient/1.0'
        assert data['response_format'] == 'json' and set(data) <= {'model','input','response_format','hint'}
        assert set(data['input']) == {'mime_type','data'} and key
        again = any(c.get('key') == key for c in f.calls)
        f.calls.append(dict(kind='post', key=key, when=time.monotonic(), mime=mime,
                            size=len(clip), model=data['model'], hint='hint' in data))
        scenario = f.scenario
        errors = {'401':(401,'invalid_api_key'), '402':(402,'insufficient_credits'),
                  'quota':(429,'quota_exceeded'), 'wrong':(403,'wrong_key_type'),
                  'unknown':(503,'unexpected'), 'overload':(503,'overloaded'),
                  'always429':(429,'rate_limited')}
        if scenario in errors:
            return self.error(*errors[scenario], retry=0)
        if scenario == '429' and not again:
            return self.error(429, 'rate_limited', 1)
        if scenario == '503' and not again:
            return self.error(503, 'internal_error', 0)
        if scenario == 'bad_json':
            return self.send(202, b'{')
        if scenario == 'redirect':
            return self.send(307, {})
        ident = f.jobs.setdefault(key, 'job_'+str(len(f.jobs)+1))
        f.started.set()
        if scenario == 'slow_post':
            time.sleep(.45)
        self.send(202, dict(id=ident, status='queued'))

    def do_GET(self):
        f = self.server
        ident = self.path.split('/')[-1]
        if self.path != PATH+'/'+ident or ident not in f.jobs.values():
            return self.error(404, 'missing')
        n = sum(c.get('id') == ident and c['kind']=='get' for c in f.calls)
        f.calls.append(dict(kind='get', id=ident))
        scenario = f.scenario
        if scenario == 'poll_retry' and not n:
            return self.error(503, 'overloaded', 0)
        if scenario == 'poll_bad':
            return self.send(200, b'{broken')
        if scenario == 'slow_poll':
            time.sleep(.8)
        if scenario in ('failed','canceled'):
            return self.send(200, dict(status=scenario, usage=dict(input_seconds=1)))
        if scenario == 'queue' or (scenario == 'long_queue' and n < 8):
            return self.send(200, dict(status='queued'))
        if n == 0:
            return self.send(200, dict(status='processing'))
        time.sleep(f.delay)
        text = {'empty':' \n\u0001 ', 'long':'a'*241}.get(scenario, f.text)
        self.send(200, dict(status='completed', text=text, usage=dict(input_seconds=f.usage),
                            confidence=f.confidence, segments=[]))
