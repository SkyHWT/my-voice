"""Loopback signalling checks. The call transport is replaced before server startup."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, ExitStack, redirect_stdout, redirect_stderr
from http.client import HTTPConnection
from io import StringIO
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from threading import Event
import time
import unittest
from unittest.mock import patch
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import agent
import iris
import iris_live as rtc
from fake_iris import Fake, serving

WEBM = b'\x1aE\xdf\xa3\x87\x42\x82\x84webm'+bytes(30)
OFFER = b'v=0\r\ns=offer-preview\r\n'
ANSWER = b'v=0\r\ns=answer-preview\r\n'
LOCATION = rtc.CALLS+'/fake_1'


class Fixture:
    def __init__(self):
        self.stack = ExitStack()
        self.deleted = Event()
        self.entered = Event()
        self.proceed = Event()
        self.proceed.set()
        self.calls = []
        self.mints = []
        self.marker = uuid.uuid4().hex
        self.turn = uuid.uuid4().hex
        self.target = 'https://'+rtc.HOST+LOCATION
        self.answer = ANSWER
        self.status = 201
        self.ice = [dict(urls=['turn:example.invalid:3478?transport=udp'],username=self.turn,
                         credential=self.turn,ignored=self.marker)]

    def __enter__(self):
        self.fake = self.stack.enter_context(serving(Fake()))
        gateway = self.fake.gateway
        upload = gateway._http
        def mint(method, path, body, key, timeout):
            if path != rtc.MINT:
                return upload(method,path,body,key,timeout)
            self.mints.append((method, json.loads(body)))
            return 200, dict(client_secret=dict(value=self.marker), ice_servers=self.ice,
                             extra=self.marker), None
        def transport(method, path, body, secret):
            if secret != self.marker:
                raise AssertionError('Wrong signalling capability')
            self.calls.append((method,path))
            if method == 'POST':
                self.entered.set()
                self.proceed.wait(3)
                return self.status,self.target,self.answer
            if method != 'DELETE' or path != LOCATION:
                raise AssertionError('Invalid hangup')
            self.deleted.set()
            return 204,None,b''
        gateway._http = mint
        gateway.call = transport
        gateway.model = 'iris.5.glance'
        self.folder = Path(self.stack.enter_context(TemporaryDirectory()))
        server = agent.Agent(('127.0.0.1',0),data_dir=self.folder,iris_gateway=gateway,iris_live=True,iris_public=True)
        self.app = self.stack.enter_context(serving(server))
        self.service = server.iris
        self.headers = {'Origin':'http://127.0.0.1:'+str(self.app.server_port),
                        'X-My-Voice':'1','X-Iris-Consent':'agreed-v1'}
        self.authorize()
        return self

    def __exit__(self, *args):
        self.proceed.set()
        self.stack.close()

    def request(self, path, body=b'', headers=None, timeout=10):
        h = dict(self.headers)
        h.update(headers or {})
        with closing(HTTPConnection(*self.app.server_address,timeout=timeout)) as c:
            c.request('POST','/api/iris'+path,body,h)
            r = c.getresponse()
            data = r.read()
            if self.marker.encode() in data or b'client_secret' in data or self.marker in str(r.headers):
                raise AssertionError('Leaked signalling field')
            return r.status, data

    def authorize(self):
        with closing(HTTPConnection(*self.app.server_address,timeout=3)) as c:
            c.request('GET','/api/health')
            r = c.getresponse()
            self.headers['Cookie'] = r.getheader('Set-Cookie').split(';')[0]
            r.read()
        _,data = self.request('/consent')
        self.headers['X-Iris-Session'] = json.loads(data)['session']

    def start(self):
        code,data = self.request('/live')
        assert code == 200,code
        row = json.loads(data)
        self.headers['X-Iris-Live'] = row['id']
        return row

    def offer(self, body=OFFER):
        return self.request('/live/offer',body,{'Content-Type':'application/sdp'})

    def pulse(self, seq, amount=0, signing=False, end=False):
        return self.request('/live/end' if end else '/live/pulse', headers={
            'X-Iris-Seq':str(seq),'X-Iris-Seconds':str(amount),'X-Iris-Signing':str(int(signing))})

    def upload(self, seq=1):
        return self.request('',WEBM,{'X-Iris-Clip':str(seq),'Content-Type':'video/webm',
                                     'X-Iris-Seconds':'2'},timeout=81)


class Live(unittest.TestCase):
    def setUp(self):
        self.f = self.enterContext(Fixture())

    def test_session_policy_and_no_disclosure(self):
        f = self.f
        log = StringIO()
        with redirect_stdout(log), redirect_stderr(log):
            row = f.start()
            self.assertEqual(set(row),{'id','ice_servers'})
            self.assertEqual(set(row['ice_servers'][0]), {'urls','username','credential'})
            self.assertEqual(f.mints,[('POST',dict(session=dict(modalities=['slr'],
                slr=dict(model='iris.5.glance',fps=15)),expires_after_seconds=60))])
            self.assertEqual(f.offer(),(200,ANSWER))
            self.assertEqual(f.offer()[0],409)
            self.assertEqual(f.pulse(1,end=True)[0],200)
            self.assertTrue(f.deleted.wait(1))
            self.assertEqual(f.pulse(2,end=True)[0],200)
            self.assertEqual(f.calls,[('POST',rtc.CALLS),('DELETE',LOCATION)])
        for data in [log.getvalue().encode(),*(p.read_bytes() for p in f.folder.iterdir() if p.is_file())]:
            for needle in (f.marker.encode(), f.turn.encode(), b'client_secret', OFFER, ANSWER):
                self.assertFalse(needle in data)

    def test_tls_and_restricted_location(self):
        for path in (LOCATION,'https://'+rtc.HOST+LOCATION):
            self.assertEqual(rtc.location(path),LOCATION)
        for path in ('https://elsewhere.invalid'+LOCATION,'http://'+rtc.HOST+LOCATION,
                     '//'+rtc.HOST+LOCATION,LOCATION+'?h', LOCATION+'#',LOCATION+'/../x',
                     LOCATION+'%2Fx',rtc.CALLS+'/',LOCATION+'\r\n',None):
            with self.assertRaises(rtc.Refused):
                rtc.location(path)
        import ssl
        with patch.object(rtc,'HTTPSConnection') as ctor:
            response = ctor.return_value.getresponse.return_value
            response.status = 307
            self.assertEqual(rtc.call('POST',rtc.CALLS,OFFER,self.f.marker),(307,None,b''))
            self.assertEqual(ctor.call_count,1)
            self.assertEqual(ctor.call_args.args[0], rtc.HOST)
            context = ctor.call_args.kwargs['context']
            self.assertTrue(context.check_hostname)
            self.assertEqual(context.verify_mode,ssl.CERT_REQUIRED)
            self.assertEqual(ctor.return_value.request.call_count,1)

    def test_bad_answer_and_sanitized_ice(self):
        f = self.f
        f.ice[0]['credential'] = f.marker
        self.assertEqual(f.request('/live')[0],502)
        f.ice = []
        f.start()
        f.answer = ANSWER+f.marker.encode()
        self.assertEqual(f.offer()[0],502)
        self.assertTrue(f.deleted.wait(1))
        f.start()
        f.status = 307
        self.assertEqual(f.offer()[0],502)
        f.start()
        f.status = 201
        f.target = 'https://example.invalid'+LOCATION
        self.assertEqual(f.offer()[0],502)
        self.assertEqual(f.calls.count(('DELETE',LOCATION)),1)

    def test_consent_owner_size_and_claims(self):
        f = self.f
        for h in ({'Origin':'null'},{'X-Iris-Consent':'no'},{'X-Iris-Session':'other'}):
            self.assertEqual(f.request('/live',headers=h)[0],403)
        f.start()
        self.assertEqual(f.service.budget.used,60)
        self.assertEqual(f.request('/live')[0],429)
        self.assertEqual(f.request('/live/offer',OFFER)[0],415)
        self.assertEqual(f.offer(b'v=0'+bytes(65534))[0],413)
        owner = f.headers.copy()
        f.authorize()
        self.assertEqual(f.offer()[0],409)
        self.assertEqual(f.upload()[0],429)
        self.assertEqual(f.pulse(1,end=True)[0],200)
        self.assertIsNotNone(f.service.calls.current)
        f.headers = owner
        self.assertEqual(f.offer()[0],200)
        self.assertEqual(f.pulse(1,'NaN')[0],400)
        self.assertEqual(f.pulse(2,signing=True)[0],200)
        time.sleep(.11)
        self.assertEqual(f.pulse(3,end=True)[0],200)
        self.assertTrue(.2 <= f.service.budget.used < 2)

    def test_accounting_bounds_and_rate(self):
        f = self.f
        f.start()
        f.offer()
        time.sleep(.13)
        f.pulse(2,.1)
        f.pulse(1,0)
        f.pulse(3,end=True)
        self.assertAlmostEqual(f.service.budget.used,.2,places=3)
        for i in range(3):
            f.start()
            f.offer()
            f.pulse(1,9000,end=True)
        self.assertLess(f.service.budget.used,3)
        self.assertEqual(f.request('/live')[0],429)
        self.assertEqual(f.upload()[0],200)
        self.assertEqual(f.upload(2)[0],429)

    def test_daily_limit_and_session_not_a_clip(self):
        b = self.f.service.budget
        b.reserve('x',30,live=True)
        b.settle(30,57.5,live=True)
        self.assertEqual(b.used,115)
        b.used = 1741
        self.assertEqual(self.f.request('/live')[0],429)
        b.used = 1740
        self.f.start()
        self.assertEqual(b.used,1800)
        self.f.pulse(1,end=True)
        self.assertEqual(b.used,1740)

    def test_live_mixed_usage_and_restart(self):
        f = self.f
        f.start()
        self.assertEqual(f.offer()[0],200)
        self.assertEqual(iris.Budget(f.folder).used,60)
        with f.service.lock:
            f.service.calls.current.born -= 2
        self.assertEqual(f.pulse(1,1,end=True)[0],200)
        self.assertEqual(iris.Budget(f.folder).used,2)
        self.assertEqual(f.upload()[0],200)
        self.assertEqual(iris.Iris(f.fake.gateway,f.folder).budget.used,5)

    def test_live_spends_last_units_and_rejects_after_restart(self):
        f = self.f
        b = f.service.budget
        b.reserve('seed',1740)
        f.start()
        self.assertEqual(f.offer()[0],200)
        with f.service.lock:
            f.service.calls.current.born -= 32
        self.assertEqual(f.pulse(1,30)[0],429)
        self.assertTrue(f.deleted.wait(1))
        self.assertIsNone(f.service.calls.current)
        restarted = iris.Iris(f.fake.gateway,f.folder,live=True)
        self.assertEqual(restarted.budget.used,1800)
        with self.assertRaises(iris.Error):
            restarted.calls.start(('other','new'))
        with self.assertRaises(iris.Error):
            restarted.budget.reserve('other',.5)

    def test_live_watchdog_limits_active_time_without_final_report(self):
        f = self.f
        f.service.budget.reserve('seed',1740)
        f.start()
        self.assertEqual(f.offer()[0],200)
        with f.service.lock:
            session = f.service.calls.current
            session.born -= 31
            session.signing_since = time.monotonic()-29.9
        self.assertTrue(f.deleted.wait(1.5))
        self.assertEqual(iris.Budget(f.folder).used,1800)

    def test_disconnect_timeout_and_late_offer(self):
        f = self.f
        f.service.calls.heartbeat = .22
        f.start()
        f.offer()
        self.assertTrue(f.deleted.wait(1))
        f.deleted.clear()
        f.entered.clear()
        f.proceed.clear()
        f.start()
        with ThreadPoolExecutor() as pool:
            answer = pool.submit(f.offer)
            self.assertTrue(f.entered.wait(1))
            f.pulse(1,end=True)
            f.proceed.set()
            self.assertNotEqual(answer.result()[0],200)
        self.assertTrue(f.deleted.wait(1))
        self.assertEqual(f.calls.count(('DELETE',LOCATION)),2)

    def test_shutdown_and_rejected_after_close(self):
        f = self.f
        f.start()
        f.offer()
        f.app.shutdown()
        self.assertTrue(f.deleted.is_set())
        self.assertEqual(f.calls.count(('DELETE', LOCATION)),1)
        self.assertIsNone(f.service.calls.current)
