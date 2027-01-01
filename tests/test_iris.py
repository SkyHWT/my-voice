"""Run with python3 -B -m unittest discover -s tests. No external services."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stderr, redirect_stdout
from http.client import HTTPConnection
from io import StringIO
import json
from pathlib import Path
import re
import socket
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import iris
import iris_live
from fake_iris import Fake, serving
from agent import Agent

WEBM = b'\x1aE\xdf\xa3\x87\x42\x82\x84webm'+bytes(30)
MP4 = b'\x00\x00\x00\x18ftypisom'+bytes(4)+b'isommp42'


class Offline(unittest.TestCase):
    def test_gateways(self):
        base = 'http://sprite.internal/v1/gateway/p/name'
        self.assertEqual(iris.Gateway(base).model, 'iris.5.view')
        for bad in (base+'/', base+'?a', base+'#', base+'@host', base+'/..', base+'%0a',
                    base.replace('http:', 'https:'), base.replace('sprite.internal','127.0.0.1'),
                    base.replace('sprite.internal','sprite.internal:80'), base.replace('p/name','../name')):
            with self.assertRaises(ValueError):
                iris.Gateway(bad)
        with self.assertRaises(ValueError):
            iris.Gateway(base, 'bad')

    def test_quota_day_restart_and_overrun(self):
        now = [100]
        with tempfile.TemporaryDirectory() as directory:
            budget = iris.Budget(directory, lambda:now[0])
            for i in range(90):
                budget.reserve(str(i), 10)
                budget.settle(10, 20)
            self.assertEqual(budget.used, 1800)
            budget = iris.Budget(directory, lambda:now[0])
            with self.assertRaises(iris.Error):
                budget.reserve('new', .5)
            now[0] += 86400
            budget.reserve('new', 1)
            budget.settle(1, 30.1)
            with self.assertRaises(iris.Error):
                budget.reserve('another', 1)
            self.assertEqual(json.loads(budget.file.read_text()), [1,1800])

    def test_refunds_after_overrun_and_utc_rollover(self):
        now = [0]
        budget = iris.Budget(clock=lambda:now[0])
        budget.reserve('seed', iris.DAILY-11)
        budget.reserve('one', 1)
        day = budget.reserve('two', 10)
        budget.settle(1, 6)
        budget.settle(10, 0)
        self.assertEqual(budget.used, iris.DAILY-5)
        budget.reserve('three', 1)
        budget.reserve('four', 2)
        budget.reserve('five', 2)
        budget.settle(1, 31)
        budget.settle(2, 0)
        with self.assertRaises(iris.Error):
            budget.reserve('six', 1)
        now[0] = 86400
        budget.reserve('seven', 3)
        budget.settle(2, 0, day=day)
        self.assertEqual(budget.used, 3)

    def test_a_lower_daily_limit(self):
        with tempfile.TemporaryDirectory() as directory:
            budget = iris.Budget(directory, lambda:100, daily=600)
            for i in range(30):
                budget.reserve(str(i), 20)
            with self.assertRaises(iris.Error) as caught:
                budget.reserve('late', 1)
            self.assertEqual(caught.exception.public, iris.SPENT)
            self.assertEqual(json.loads(budget.file.read_text()), [0,600])
            # A restart keeps the count, also under another limit.
            self.assertEqual(iris.Budget(directory, lambda:100, daily=600).used, 600)
            with self.assertRaises(iris.Error):
                iris.Budget(directory, lambda:100, daily=300).reserve('late', 1)
            app = Agent(('127.0.0.1',0), data_dir=directory, iris_gateway=Mock(), iris_public=True, iris_daily=600)
            self.assertEqual(app.iris.budget.daily, 600)
            app.server_close()
        for wrong in (0, 29, 1801, 60.5, True):
            with self.assertRaises(ValueError):
                iris.Budget(daily=wrong)

    def test_release_prefix(self):
        pattern = re.compile(rb'(?i)s8k_[a-z0-9_-]{14,}')
        self.assertTrue(pattern.search(b's8k_' + b'X'*20))
        for name in ('iris.py','public/iris.mjs','public/iris.css'):
            self.assertFalse(pattern.search((ROOT/name).read_bytes()), name)


class Requests(unittest.TestCase):
    def setUp(self):
        self.fake = self.enterContext(serving(Fake()))
        self.app = self.enterContext(serving(Agent(('127.0.0.1',0),
            data_dir=self.enterContext(tempfile.TemporaryDirectory()), iris_gateway=self.fake.gateway, iris_public=True)))
        self.service = self.app.iris
        self.seq = 0
        self.base = {'Origin':'http://127.0.0.1:'+str(self.app.server_port),
                     'X-My-Voice':'1','X-Iris-Consent':'agreed-v1'}
        self.visitor()

    def visitor(self):
        conn = HTTPConnection(*self.app.server_address, timeout=3)
        conn.request('GET','/api/health')
        r = conn.getresponse()
        self.base['Cookie'] = r.getheader('Set-Cookie').split(';')[0]
        self.assertTrue(json.loads(r.read())['iris'])
        conn.close()
        status, data = self.send('/consent', b'', self.base)
        self.assertEqual(status,200)
        self.base['X-Iris-Session'] = data['session']

    def send(self, path, body, headers, leave=False):
        conn = HTTPConnection(*self.app.server_address, timeout=4)
        conn.request('POST', '/api/iris'+path, body, headers)
        if leave:
            return conn
        try:
            reply = conn.getresponse()
            data = reply.read()
            self.assertNotIn(b'private error', data)
            return reply.status, json.loads(data)
        finally:
            conn.close()

    def clip(self, body=WEBM, omit=(), leave=False, **changes):
        self.seq += 1
        h = dict(self.base, **{'Content-Type':'video/webm', 'X-Iris-Seconds':'1',
                               'X-Iris-Clip':str(self.seq)})
        h.update(changes)
        for key in omit:
            del h[key]
        return self.send('', body, h, leave)

    def test_real_time_needs_its_own_switch(self):
        def fetch(app, path):
            conn = HTTPConnection(*app.server_address, timeout=3)
            conn.request('GET', path)
            reply = conn.getresponse()
            data = reply.read()
            conn.close()
            return reply.status, data
        self.assertIsNone(self.service.calls)
        self.assertEqual({k: v for k, v in json.loads(fetch(self.app,'/api/health')[1]).items() if 'iris' in k},
                         dict(iris=True, iris_live=False))
        self.assertEqual([fetch(self.app,p)[0] for p in ('/iris.mjs','/iris.css','/iris-word.mjs','/iris-live.mjs')], [200,200,200,404])
        for path in iris_live.ROUTES:
            self.assertEqual(self.send(path.removeprefix('/api/iris'), b'', self.base)[0], 404, path)
        self.assertEqual(self.fake.calls, [])
        # A stale page may still name a call. The clip is accepted as usual.
        self.assertEqual(self.clip(**{'X-Iris-Live':'f'*32})[0], 200)
        with tempfile.TemporaryDirectory() as folder:
            for gateway, live, flags, status in ((self.fake.gateway, True, (True, True), 200),
                                                 (None, True, (False, False), 404)):
                with serving(Agent(('127.0.0.1',0), data_dir=folder, iris_gateway=gateway, iris_live=live, iris_public=True)) as app:
                    row = json.loads(fetch(app,'/api/health')[1])
                    self.assertEqual((row['iris'], row['iris_live']), flags)
                    self.assertEqual(fetch(app,'/iris-live.mjs')[0], status)

    def test_validation(self):
        for name in ('Origin','Cookie','Content-Type','X-Iris-Consent','X-My-Voice',
                     'X-Iris-Session','X-Iris-Seconds','X-Iris-Clip'):
            with self.subTest(name=name):
                self.assertIn(self.clip(omit=[name])[0], (400,403,415))
        for key, value in [('Origin','https://example.invalid'),('Sec-Fetch-Site','cross-site'),
                           ('X-Iris-Consent','no'),('Cookie','mv='+'a'*32),
                           ('X-Iris-Session','forged'),('Content-Type','video/mp4'),
                           ('Content-Type','text/plain'),('Content-Encoding','gzip')]:
            self.assertIn(self.clip(**{key:value})[0], (400,403,415))
        for n in ['0.499','20.01','-1','NaN','inf','1e2','', '0']:
            self.assertEqual(self.clip(**{'X-Iris-Seconds':n})[0],400)
        for bad in [b'bad', WEBM[:4], MP4]:
            self.assertEqual(self.clip(bad)[0],415)
        self.assertEqual(self.clip(**{'Content-Length':str(iris.MAX_BYTES+1)})[0],413)
        self.assertEqual(self.fake.calls,[])
        self.assertEqual(self.clip(MP4, **{'Content-Type':'video/mp4','X-Iris-Seconds':'0.5'})[0],200)
        self.assertEqual(self.clip(**{'X-Iris-Seconds':'20'})[0],200)
        self.assertEqual(self.clip(**{'X-Iris-Clip':str(self.seq)})[0],409)
        self.assertEqual(len(self.fake.jobs),2)

    def test_normal_and_usage_on_rejected_text(self):
        self.fake.text = ' Hi!\n  A\x00B\u202e\t ok '
        self.assertEqual(self.clip(), (200, {'text':'Hi! AB ok','seconds':3,'confidence':.78}))
        post = self.fake.calls[0]
        self.assertEqual((post['model'], post['mime'], post['hint']), ('iris.5.view','video/webm',False))
        for mode, message in [('empty',iris.EMPTY),('long',iris.LONG)]:
            self.fake.scenario = mode
            self.assertEqual(self.clip(),(422,dict(error=message)))
        self.assertEqual(self.service.budget.used,9)

    def test_errors_never_retry(self):
        for mode in ['failed','canceled','401','402','quota','wrong','unknown','bad_json','poll_bad','redirect']:
            with self.subTest(mode=mode):
                self.visitor()
                self.fake.scenario = mode
                self.fake.calls.clear()
                self.assertEqual(self.clip(),(502,dict(error=iris.UNAVAILABLE)))
                self.assertEqual(self.fake.count('post'),1)
        self.assertTrue(self.fake.canceled.is_set())

    def test_long_queue_and_retry_only_known_codes(self):
        for mode, posts, code in [('long_queue',1,200),('429',2,200),('503',2,200),
                                  ('overload',3,502),('always429',3,502),('poll_retry',1,200)]:
            with self.subTest(mode=mode):
                self.visitor()
                self.fake.scenario = mode
                self.fake.calls.clear()
                prev = len(self.fake.jobs)
                self.assertEqual(self.clip()[0],code)
                calls = [c for c in self.fake.calls if c['kind']=='post']
                self.assertEqual(len(calls),posts)
                self.assertEqual(len({c['key'] for c in calls}),1)
                self.assertEqual(len(self.fake.jobs)-prev,int(code==200))
                if mode == '429':
                    self.assertGreaterEqual(calls[1]['when']-calls[0]['when'],.99)
                if mode == 'long_queue':
                    self.assertGreaterEqual(self.fake.count('get'),9)

    def test_no_gateway_connection(self):
        with socket.socket() as closed:
            closed.bind(('127.0.0.1', 0))
            self.fake.gateway.port = closed.getsockname()[1]
            closed.listen(1)
            closed.settimeout(2)
            with ThreadPoolExecutor() as pool:
                request = pool.submit(self.clip)
                client, _ = closed.accept()
                client.close()
                self.assertEqual(request.result(), (502, dict(error=iris.UNAVAILABLE)))

    def test_limit_http(self):
        now = [59]
        budget = self.service.budget
        budget.clock = lambda:now[0]
        for _ in range(4):
            self.assertEqual(self.clip()[0],200)
        now[0] += 2
        self.assertEqual(self.clip()[0],429)
        now[0] += 58
        self.assertEqual(self.clip()[0],200)
        budget.used = 1799
        self.assertEqual(self.clip(**{'X-Iris-Seconds':'2'})[0],429)
        self.assertEqual(self.clip()[0],200)
        self.assertEqual(self.clip()[0],429)
        now[0] += 86400
        self.fake.usage = 31
        self.assertEqual(self.clip()[0],200)
        self.visitor()
        self.assertEqual(self.clip()[0],429)

    def until(self, ready):
        end = time.monotonic()+2
        while not ready():
            self.assertLess(time.monotonic(), end)
            time.sleep(.005)

    def test_people_share_a_few_slots(self):
        self.fake.scenario = 'queue'
        busy = (429, dict(error=iris.BUSY))
        with ThreadPoolExecutor() as pool:
            waiting = []
            for n in range(1, iris.UPLOADS+1):
                if n > 1:
                    self.visitor()
                answer = pool.submit(self.clip)
                self.until(lambda: len(self.fake.jobs) == n)
                waiting.append((answer, dict(self.base, **{'X-Iris-Clip':str(self.seq)})))
                # One sentence at a time in each browser.
                self.assertEqual(self.clip(), busy)
            self.visitor()
            self.assertEqual(self.clip(), busy)
            self.assertEqual(self.fake.count('post'), iris.UPLOADS)
            self.assertEqual(self.service.budget.used, iris.UPLOADS)
            # Canceling one makes room. The others keep waiting.
            answer, caller = waiting.pop(1)
            self.assertEqual(self.send('/cancel', b'', caller)[0],200)
            self.assertEqual(answer.result()[0],409)
            self.until(lambda: len(self.service.jobs) == iris.UPLOADS-1)
            self.assertFalse(any(answer.done() for answer, _ in waiting))
            self.fake.scenario = 'ok'
            self.assertEqual(self.clip()[0],200)
            for answer, caller in waiting:
                self.send('/cancel', b'', caller)
                self.assertIn(answer.result()[0],(200,409))
        self.until(lambda: not self.service.jobs)
        self.assertGreaterEqual(self.fake.count('cancel'),1)

    def test_two_tabs_share_one_slot_but_cannot_cancel_each_other(self):
        self.fake.scenario = 'queue'
        sender = self.clip(leave=True)
        self.addCleanup(sender.close)
        self.until(lambda: len(self.fake.jobs) == 1)
        status, tab = self.send('/consent', b'', self.base)
        self.assertEqual(status, 200)
        self.base['X-Iris-Session'] = tab['session']
        self.assertEqual(self.send('/cancel', b'', dict(self.base, **{'X-Iris-Clip':'1'}))[0], 200)
        self.assertEqual(self.clip(), (429, dict(error=iris.BUSY)))
        self.fake.scenario = 'ok'
        self.assertEqual(sender.getresponse().status, 200)
        self.assertEqual(self.fake.count('cancel'), 0)

    def test_disconnect_refunds_only_one_of_three(self):
        self.fake.scenario = 'queue'
        waiting = []
        for i in range(3):
            if i:
                self.visitor()
            waiting.append(self.clip(leave=True))
            self.addCleanup(waiting[-1].close)
            self.until(lambda: len(self.fake.jobs) == i+1)
        waiting.pop(1).close()
        self.until(lambda: len(self.service.jobs) == 2)
        self.assertEqual(self.fake.count('cancel'), 1)
        self.assertEqual(self.service.budget.used, 2)
        self.fake.scenario = 'ok'
        for sender in waiting:
            self.assertEqual(sender.getresponse().status, 200)
        self.assertEqual(self.service.budget.used, 2*self.fake.usage)
        self.assertEqual(iris.Budget(self.service.budget.file.parent).used, 2*self.fake.usage)

    def test_parallel_uploads_keep_one_exact_budget(self):
        people = []
        for _ in range(9):
            self.visitor()
            people.append(dict(self.base, **{'Content-Type':'video/webm','X-Iris-Seconds':'5','X-Iris-Clip':'1'}))
        def sign(headers):
            while True:
                status, data = self.send('', WEBM, headers)
                if (status, data.get('error')) != (429, iris.BUSY):
                    return status
                time.sleep(.01)
        with ThreadPoolExecutor(9) as pool:
            self.assertEqual(set(pool.map(sign, people)), {200})
        self.assertEqual(self.service.budget.used, 9*self.fake.usage)
        self.assertEqual(json.loads(self.service.budget.file.read_text())[1], 9*self.fake.usage)
        self.assertEqual(self.service.jobs, {})

    def test_limits_say_why(self):
        for _ in range(4):
            self.assertEqual(self.clip()[0],200)
        self.assertEqual(self.clip(),(429,dict(error=iris.PACE)))
        self.visitor()
        self.service.budget.used = iris.DAILY
        self.assertEqual(self.clip(),(429,dict(error=iris.SPENT)))

    def test_timeout(self):
        self.service.timeout = .2
        self.fake.scenario = 'queue'
        self.assertEqual(self.clip()[0],504)
        self.assertTrue(self.fake.canceled.wait(1))
        self.assertEqual(self.fake.count('cancel'),1)

    def test_disconnect_during_stalled_poll(self):
        self.fake.scenario = 'slow_poll'
        conn = self.clip(leave=True)
        self.assertTrue(self.fake.started.wait(1))
        time.sleep(.08)
        conn.close()
        self.assertTrue(self.fake.canceled.wait(.5))
        self.assertEqual(self.fake.count('cancel'),1)

    def test_disconnect_before_id(self):
        self.fake.scenario = 'slow_post'
        conn = self.clip(leave=True)
        self.assertTrue(self.fake.started.wait(1))
        conn.close()
        self.assertTrue(self.fake.canceled.wait(1))
        self.assertEqual(self.fake.count('cancel'),1)

    def test_bench_client_resume_and_hint(self):
        job = iris.Job()
        ids = []
        self.fake.gateway.model = 'iris.5.glance'
        for _ in range(2):
            row = self.fake.gateway.translate(job, MP4, 'video/mp4', time.monotonic()+2,
                                              hint='meeting', on_id=ids.append)
            self.assertEqual(row['confidence'],.78)
        self.assertEqual(ids, [job.id])
        self.assertTrue(self.fake.calls[0]['hint'])
        self.assertEqual(self.fake.count('post'),1)


class PrivateLink(unittest.TestCase):
    """Whole sentences stay closed on a public page until someone opens the private link."""
    def setUp(self):
        self.fake = self.enterContext(serving(Fake()))
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def app(self, **options):
        return serving(Agent(('127.0.0.1',0), data_dir=self.folder, iris_gateway=self.fake.gateway, **options))

    def call(self, app, method, path, data=None, cookie='', **headers):
        conn = HTTPConnection(*app.server_address, timeout=3)
        headers = {'Origin':'http://127.0.0.1:'+str(app.server_port), 'X-My-Voice':'1',
                   'Content-Type':'application/json', 'Cookie':cookie, **headers}
        try:
            conn.request(method, path, None if data is None else json.dumps(data), headers)
            reply = conn.getresponse()
            cookies = {name: rest for name, rest in (c.split('=',1) for c in reply.headers.get_all('Set-Cookie',[]))}
            return reply.status, json.loads(reply.read()), cookies
        finally:
            conn.close()

    def health(self, app, cookie=''):
        row = self.call(app, 'GET', '/api/health', cookie=cookie)[1]
        return row['iris'], row['iris_live']

    def consent(self, app, cookie):
        return self.call(app, 'POST', '/api/iris/consent', cookie=cookie,
                         **{'X-Iris-Consent':'agreed-v1','Content-Length':'0'})[0]

    def test_closed_until_the_link_is_used(self):
        with self.app(iris_live=True) as app:
            self.assertEqual(self.health(app), (False, False))
            person = 'mv='+self.call(app, 'GET', '/api/health')[2]['mv'].split(';')[0]
            for path in ('/api/iris','/api/iris/consent','/api/iris/cancel',*iris_live.ROUTES):
                self.assertEqual(self.call(app, 'POST', path, {}, person)[0], 404, path)
            code = app.invite.code
            for body, status in [({'code':code[:-1]+('a' if code[-1]!='a' else 'b')},403), ({'code':code+'é'},403),
                                 ({'code':''},403), ({'code':None},403), ({},400), ({'code':code,'more':1},400)]:
                got = self.call(app, 'POST', '/api/invite', body, 'mv='+'%048x' % id(body))
                self.assertEqual((got[0], 'mv_invite' in got[2]), (status, False), body)
                self.assertNotIn(code, json.dumps(got[1]))
            self.assertEqual(self.call(app, 'POST', '/api/invite', {'code':code}, person, Origin='https://example.invalid')[0], 403)
            status, row, cookies = self.call(app, 'POST', '/api/invite', {'code':code}, person)
            self.assertEqual((status, row), (200, {'iris':True}))
            value, rest = cookies['mv_invite'].split(';',1)
            self.assertNotIn(code, value)
            for flag in ('HttpOnly','SameSite=Lax','Max-Age=604800','Path=/'):
                self.assertIn(flag, rest)
            opened = person+'; mv_invite='+value
            self.assertEqual(self.health(app, opened), (True, True))
            self.assertEqual(self.consent(app, opened), 200)
            # Nothing changes for anyone else.
            self.assertEqual(self.health(app, person), (False, False))
            self.assertEqual(self.health(app, person+'; mv_invite='+'0'*64), (False, False))
            self.assertEqual(self.consent(app, person), 404)
        self.assertEqual(self.fake.calls, [])

    def test_writing_help_only_without_the_private_link(self):
        with self.app(connector=lambda *_: []) as app:
            self.assertTrue(self.call(app, 'GET', '/api/health')[1]['connector'])
            value = self.call(app, 'POST', '/api/invite', {'code':app.invite.code})[2]['mv_invite'].split(';')[0]
            self.assertFalse(self.call(app, 'GET', '/api/health', cookie='mv_invite='+value)[1]['connector'])

    def test_private_assets_and_no_invite_in_page_or_logs(self):
        logs = StringIO()
        with redirect_stdout(logs), redirect_stderr(logs), self.app(iris_live=True) as app:
            code = app.invite.code
            value = self.call(app, 'POST', '/api/invite', {'code':code})[2]['mv_invite'].split(';')[0]
            for cookie in ('', 'mv_invite='+value):
                for path in ('/', '/iris.mjs', '/iris.css', '/iris-word.mjs', '/iris-live.mjs?v=1'):
                    for method in ('GET', 'HEAD'):
                        conn = HTTPConnection(*app.server_address, timeout=3)
                        try:
                            conn.request(method, path, headers={'Cookie':cookie})
                            reply = conn.getresponse()
                            self.assertEqual(reply.status, 200 if cookie or path=='/' else 404)
                            body = reply.read()
                            self.assertFalse(code.encode() in body or value.encode() in body)
                            if method == 'HEAD':
                                self.assertEqual(body, b'')
                        finally:
                            conn.close()
        self.assertFalse(code in logs.getvalue() or value in logs.getvalue())

    def test_private_data_cannot_be_served(self):
        with unittest.mock.patch('agent.STATIC', self.folder):
            with self.assertRaises(ValueError):
                Agent(('127.0.0.1',0), data_dir=self.folder/'data', iris_gateway=self.fake.gateway)
            self.assertFalse((self.folder/'data').exists())

    def test_link_survives_a_restart_and_can_be_replaced(self):
        with self.app() as app:
            code = app.invite.code
            self.assertEqual(app.invite.file.stat().st_mode & 0o777, 0o600)
            opened = 'mv_invite='+self.call(app, 'POST', '/api/invite', {'code':code})[2]['mv_invite'].split(';')[0]
        with self.app() as app:
            self.assertEqual(app.invite.code, code)
            self.assertEqual(self.health(app, opened), (True, False))
            app.invite.file.unlink()
        with self.app() as app:
            self.assertNotEqual(app.invite.code, code)
            self.assertEqual(self.health(app, opened), (False, False))
            self.assertEqual(self.call(app, 'POST', '/api/invite', {'code':code})[0], 403)
            app.invite.file.write_text('short\n')
        with self.assertRaises(ValueError):
            Agent(('127.0.0.1',0), data_dir=self.folder, iris_gateway=self.fake.gateway)

    def test_public_or_absent(self):
        with self.app(iris_public=True) as app:
            self.assertEqual(self.health(app), (True, False))
            self.assertEqual(self.call(app, 'POST', '/api/invite', {'code':'a'*32})[0], 404)
        with serving(Agent(('127.0.0.1',0), data_dir=self.folder)) as app:
            self.assertEqual(self.health(app), (False, False))
            self.assertEqual(self.call(app, 'POST', '/api/invite', {'code':'a'*32})[0], 404)
        self.assertFalse((self.folder/'invite').exists())

    def test_guessing_is_limited(self):
        with self.app() as app:
            person = 'mv='+'a'*48
            guesses = [self.call(app, 'POST', '/api/invite', {'code':'a'*32}, person)[0] for _ in range(7)]
            self.assertEqual(guesses, [403]*6+[429])
