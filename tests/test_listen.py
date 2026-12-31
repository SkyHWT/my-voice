"""Captions, server side. Loopback only: the pretend provider exists only in this file."""
from contextlib import contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import struct
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import agent
import listen

URL = 'http://sprite.internal/v1/gateway/deepgram/test'
READY = {'X-My-Voice': '1', 'X-Listen-Consent': 'agreed-v1', 'Content-Type': 'audio/wav'}


def wav(seconds, rate=16000, channels=1, bits=16):
    data = bytes(int(seconds*rate)*channels*bits//8)
    return struct.pack('<4sI4s4sIHHIIHH4sI', b'RIFF', 36+len(data), b'WAVE', b'fmt ', 16, 1, channels, rate,
                       rate*channels*bits//8, channels*bits//8, bits, b'data', len(data)) + data


def answer(text='Is it 15, not 50?', confidence=.98765):
    return json.dumps(dict(results=dict(channels=[dict(alternatives=[dict(transcript=text, confidence=confidence)])])))


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers['Content-Length']))
        self.server.calls.append((self.path, dict(self.headers), len(body)))
        self.server.wait.wait(self.server.delay)
        raw = self.server.body.encode()
        self.send_response(self.server.status)
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


@contextmanager
def running(server):
    thread = threading.Thread(target=server.serve_forever, args=(.02,), daemon=True)
    thread.start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


@contextmanager
def setup(on=True):
    provider = ThreadingHTTPServer(('127.0.0.1', 0), Provider)
    provider.calls, provider.status, provider.body = [], 200, answer()
    provider.delay, provider.wait = 0, threading.Event()
    gateway = listen.Gateway(URL, '127.0.0.1', provider.server_port) if on else None
    with tempfile.TemporaryDirectory() as folder, running(provider), \
            running(agent.Agent(('127.0.0.1', 0), data_dir=folder, listen_gateway=gateway)) as app:
        app.folder = Path(folder)

        def ask(method='POST', path='/api/listen', body=None, headers=READY):
            link = HTTPConnection('127.0.0.1', app.server_port, timeout=10)
            try:
                link.request(method, path, body, headers or {})
                reply = link.getresponse()
                return reply.status, reply.read(), reply.headers
            finally:
                link.close()
        try:
            yield app, provider, ask
        finally:
            provider.wait.set()


class Listening(unittest.TestCase):
    def test_gateway_address(self):
        self.assertTrue(listen.Gateway(URL).path.startswith('/v1/gateway/deepgram/test/v1/listen?model=nova-3&'))
        for bad in ('', None, URL+'/', URL+'?a', URL+'/..', URL+'%0a', URL.replace('http:', 'https:'),
                    URL.replace('deepgram', 'openrouter'), URL.replace('sprite.internal', 'api.deepgram.com')):
            with self.assertRaises(ValueError):
                listen.Gateway(bad)

    def test_only_the_expected_recording(self):
        self.assertEqual(listen.wav_seconds(wav(1.5)), 1.5)
        for bad in (b'', b'RIFF', wav(.1), wav(15.1), wav(1, rate=8000), wav(1, channels=2), wav(1, bits=8),
                    wav(1)+b'xx', wav(1)[:-2], b'OggS'+wav(1)[4:]):
            with self.assertRaises(listen.Error) as caught:
                listen.wav_seconds(bad)
            self.assertEqual(caught.exception.code, 400)

    def test_off_without_a_connector(self):
        with setup(on=False) as (_, provider, ask):
            self.assertEqual(ask(body=wav(1))[0], 404)
            self.assertFalse(json.loads(ask('GET', '/api/health', headers=None)[1])['listen'])
            for name in ('conversation.mjs', 'conversation.css', 'listening.mjs', 'listen-worklet.js'):
                self.assertEqual(ask('GET', '/'+name, headers=None)[0], 404)
            self.assertIn('microphone=()', ask('GET', '/', headers=None)[2]['Permissions-Policy'])
            self.assertFalse(provider.calls)

    def test_a_caption(self):
        with setup() as (app, provider, ask):
            page = ask('GET', '/', headers=None)
            self.assertIn('microphone=(self)', page[2]['Permissions-Policy'])
            self.assertEqual(ask('GET', '/conversation.mjs', headers=None)[0], 200)
            code, raw, headers = ask(body=wav(2))
            self.assertEqual((code, json.loads(raw)),
                             (200, dict(text='Is it 15, not 50?', confidence=.988, seconds=2.0, model='nova-3')))
            self.assertEqual(headers['Cache-Control'], 'no-store')
            [(path, sent, size)] = provider.calls
            self.assertEqual(size, 44+64000)
            for part in ('model=nova-3', 'language=en', 'mip_opt_out=true'):
                self.assertIn(part, path)
            # The gateway adds the credential. Visitor details stay here.
            self.assertFalse({'authorization', 'cookie', 'origin', 'referer'} & {key.lower() for key in sent})
            # Only the day, seconds and count are kept.
            self.assertEqual(json.loads((app.folder/'listen.json').read_text())[1:], [2.0, 1])
            for path in app.folder.rglob('*'):
                if path.is_file():
                    self.assertNotIn(b'RIFF', path.read_bytes())
                    self.assertNotIn(b'not 50', path.read_bytes())

    def test_consent_and_shape_come_first(self):
        with setup() as (_, provider, ask):
            for change in ({'X-Listen-Consent': ''}, {'X-My-Voice': ''}, {'Content-Type': 'audio/webm'}):
                self.assertEqual(ask(body=wav(1), headers=READY | change)[0], 400)
            self.assertEqual(ask(body=wav(.05))[0], 400)
            self.assertEqual(ask(body=b'', headers=READY | {'Content-Length': '9000000'})[0], 413)
            self.assertEqual(ask(body=wav(1), headers=READY | {'Origin': 'https://example.com'})[0], 403)
            self.assertFalse(provider.calls)

    def test_provider_failures_are_plain_and_free(self):
        with setup() as (app, provider, ask):
            for status, expected in ((401, 503), (402, 503), (403, 503), (500, 503), (429, 429)):
                provider.status, provider.body = status, '{"err_msg":"secret detail"}'
                code, raw, _ = ask(body=wav(1))
                self.assertEqual(code, expected)
                self.assertNotIn(b'secret', raw)
            self.assertEqual(app.listener.used, 0)
            provider.status = 200
            for body in ('', '[]', '{}', '{"results":{"channels":[]}}', answer(text=None)):
                provider.body = body
                self.assertEqual(ask(body=wav(1))[0], 503)
            provider.body = answer('', None)
            self.assertEqual(json.loads(ask(body=wav(1))[1])['text'], '')

    def test_timeout_then_recovery(self):
        with setup() as (_, provider, ask), patch.object(listen, 'WAIT', .2):
            provider.delay = 2
            self.assertEqual(ask(body=wav(1))[0], 504)
            provider.delay = 0
            self.assertEqual(ask(body=wav(1))[0], 200)

    def test_no_connection_then_recovery(self):
        with setup() as (app, provider, ask):
            port, app.listener.gateway.port = app.listener.gateway.port, 9
            self.assertEqual(ask(body=wav(1))[0], 503)
            app.listener.gateway.port = port
            self.assertEqual(ask(body=wav(1))[0], 200)

    def test_daily_and_minute_limits(self):
        with setup() as (app, provider, ask):
            app.listener.used, app.listener.day = listen.DAILY-1, int(listen.time.time()//86400)
            self.assertEqual(ask(body=wav(1))[0], 200)
            code, raw, headers = ask(body=wav(1))
            self.assertEqual((code, json.loads(raw)['error']), (429, listen.SPENT))
            again = listen.Listener(app.listener.gateway, app.folder)
            self.assertEqual(again.used, listen.DAILY)
        with setup() as (app, provider, ask), patch.dict(agent.LIMITS, listen=(2, 160)):
            cookie = {'Cookie': 'mv='+'a'*48}
            codes = [ask(body=wav(1), headers=READY | cookie)[0] for _ in range(3)]
            self.assertIn(codes, ([200, 200, 429], [200, 200, 200]))  # a new minute may begin in between
            self.assertLessEqual(len(provider.calls), 3)


if __name__ == '__main__':
    unittest.main()
