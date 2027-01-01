"""HTTP integration tests. Loopback, temporary SQLite, no speech service or network provider."""
from contextlib import closing, redirect_stderr, redirect_stdout
from http.client import HTTPConnection
from io import StringIO
import json
from pathlib import Path
import re
import stat
import sys
from tempfile import TemporaryDirectory
from threading import Thread, Timer
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import agent
import memory


MEM = '/api/memory'
SAY = '/api/speak'
LINE = {'text': 'Please wait for me.', 'tone': 'gentle'}
SAVED = {**LINE, 'label': 'please', 'confirmed': True}
VECTOR = [1.0] + [0.0] * 127
TAUGHT = {**SAVED, 'label': 'custom-012345abcdef', 'vector': VECTOR}


class AgentTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name) / 'storage'
        self.voice = Mock()
        self.voice.available.return_value = True
        self.voice.synthesize.return_value = b'RIFFfakeWAVE'
        speech = patch.object(agent, 'voice', self.voice)
        speech.start()
        self.addCleanup(speech.stop)
        self.start_server()
        self.addCleanup(self.stop_server)

    def start_server(self):
        self.server = agent.Agent(('127.0.0.1', 0), data_dir=self.folder)
        self.thread = Thread(target=self.server.serve_forever, args=(0.02,), daemon=True)
        self.thread.start()
        self.origin = 'http://127.0.0.1:' + str(self.server.server_port)

    def stop_server(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(2)
        self.assertFalse(self.thread.is_alive())

    def call(self, route, cookie='', data=None, *, method=None, status=200, headers=None):
        request = {'Origin': self.origin, 'Sec-Fetch-Site': 'same-origin'}
        if cookie:
            request['Cookie'] = cookie
        if data is not None:
            request.update({'X-My-Voice': '1', 'Content-Type': 'application/json'})
            if not isinstance(data, bytes):
                data = json.dumps(data).encode()
        request.update(headers or {})
        method = method or ('POST' if data is not None else 'GET')
        with closing(HTTPConnection(*self.server.server_address, timeout=5)) as client:
            client.request(method, route, data, {k: v for k, v in request.items() if v is not None})
            response = client.getresponse()
            body = response.read()
            self.assertEqual(response.status, status, (route, body[:150]))
            if method != 'HEAD':
                self.assertEqual(int(response.getheader('Content-Length')), len(body))
                if response.headers.get_content_type() == 'application/json':
                    body = json.loads(body)
            if route.startswith('/api/'):
                self.assertEqual(response.getheader('Cache-Control'), 'no-store')
            if status >= 400:
                self.assertEqual(set(body), {'error'})
                self.assertTrue(body['error'])
            return body, response.headers

    def visitor(self):
        _, headers = self.call('/api/health')
        return headers['Set-Cookie'].split(';')[0]

    def rows(self):
        with closing(self.server.memory.connect()) as db:
            return db.execute('SELECT label, expires FROM memory ORDER BY label').fetchall()

    def test_index_headers_cookie_and_local_assets(self):
        page, h = self.call('/')
        self.assertIn(b'My Voice', page)
        self.assertRegex(h['Set-Cookie'], r'^mv=[0-9a-f]{48};')
        for fragment in ['HttpOnly', 'SameSite=Lax', 'Max-Age=86400', 'Path=/']:
            self.assertIn(fragment, h['Set-Cookie'])
        self.assertIn("frame-ancestors 'none'", h['Content-Security-Policy'])
        self.assertIn("'wasm-unsafe-eval'", h['Content-Security-Policy'])
        self.assertIn('microphone=()', h['Permissions-Policy'])
        self.assertEqual(h['X-Content-Type-Options'], 'nosniff')
        self.assertEqual(h['Referrer-Policy'], 'no-referrer')
        data, h = self.call('/recognition.mjs?v=1', method='HEAD')
        self.assertFalse(data)
        self.assertGreater(int(h['Content-Length']), 0)
        self.assertEqual(h.get_content_type(), 'text/javascript')
        _, h = self.call('/api/health', cookie='mv=invalid', headers={
            'Host': 'demo.invalid', 'Origin': 'https://demo.invalid'})
        self.assertIn('Secure', h['Set-Cookie'])
        self.assertNotIn('invalid', h['Set-Cookie'])

    def test_results_and_credits_are_pages_not_raw_text(self):
        index, _ = self.call('/')
        for route, title in (('/results', 'How we tested My Voice'), ('/credits', 'Credits')):
            self.assertIn(f'href="{route}"'.encode(), index)
            page, h = self.call(route)
            page = page.decode()
            self.assertEqual(h['Content-Type'], 'text/html; charset=utf-8')
            self.assertNotIn('Set-Cookie', h)
            self.assertIn('name="viewport"', page)
            self.assertEqual(page.count('<h1>'), 1)
            self.assertIn(f'<h1>{title}</h1>', page)
            body = page.split('<main>')[1]
            for leftover in ('*', '](', '## ', '\n- ', '|'):
                self.assertNotIn(leftover, body)
            for link in re.findall('href="(/[^"]+)"', body):
                self.call(link)
        source = (agent.ROOT/'RESULTS.md').read_text(encoding='utf-8')
        body = self.call('/results')[0].decode()
        self.assertEqual(re.findall('<h2>(.*?)</h2>', body), re.findall('(?m)^## (.*)$', source))
        self.assertEqual(body.count('<li>'), len(re.findall(r'(?m)^(?:-|\d+\.) ', source)))

    def test_articles_keep_everything_else_as_plain_text(self):
        page = agent.article('# A <b>\n\nOne\ntwo & "three" <script>x</script> [a](javascript:x) **bold**\n\n'
                             '- see https://example.com/a?b=1&c=2.\n- [b](https://example.com/"x)\n\n2. two')
        body = page.split('<main>')[1]
        self.assertIn('<h1>A &lt;b&gt;</h1>', body)
        self.assertIn('<p>One two &amp; &quot;three&quot; &lt;script&gt;x&lt;/script&gt; [a](javascript:x) <strong>bold</strong></p>', body)
        self.assertIn('<li>see <a href="https://example.com/a?b=1&amp;c=2">https://example.com/a?b=1&amp;c=2</a>.</li>', body)
        self.assertIn('<li><a href="https://example.com/&quot;x">b</a></li>', body)
        self.assertIn('<ol><li>two</li></ol>', body)
        self.assertNotIn('<script', body)
        body = agent.article('# A\n\n| | Old |\n|---|---|\n| *One* | <b> |\n\n| a | b |\n\n5 * 4 * 3').split('<main>')[1]
        self.assertIn('<table><tr><td></td><th scope="col">Old</th></tr>'
                      '<tr><th scope="row"><em>One</em></th><td>&lt;b&gt;</td></tr></table>', body)
        self.assertIn('<p>| a | b |</p>', body)
        self.assertIn('<p>5 * 4 * 3</p>', body)

    def test_second_visitor_gets_every_compressed_file_ready_made(self):
        files=[p for p in agent.STATIC.rglob('*') if p.is_file() and p.suffix in {'.mjs','.js','.css'} and
               1024<p.stat().st_size<200_000 and not p.name.startswith('iris') and p.name not in agent.LISTENING + agent.HELPING]
        def visit():
            before=agent.compressed_asset.cache_info().misses
            for p in files:
                _,head=self.call('/'+p.relative_to(agent.STATIC).as_posix(),headers={'Accept-Encoding':'gzip'})
                self.assertEqual(head['Content-Encoding'],'gzip')
            return agent.compressed_asset.cache_info().misses-before
        visit()
        self.assertEqual(visit(),0)
        everything=[p for p in agent.STATIC.rglob('*') if p.is_file() and p.suffix in agent.COMPRESSIBLE]
        limit=agent.compressed_asset.cache_info().maxsize
        self.assertTrue(limit is None or limit>=len(everything))

    def test_gzip_only_for_static_assets_when_accepted(self):
        import gzip
        route='/asl/vendor/ort/ort-wasm-simd-threaded.wasm'
        raw,head=self.call(route,headers={'Accept-Encoding':'identity, gzip;q=0'})
        self.assertNotIn('Content-Encoding',head)
        zipped,head=self.call(route,headers={'Accept-Encoding':'br, gzip'})
        self.assertEqual(head['Vary'],'Accept-Encoding')
        self.assertEqual(head['Content-Encoding'],'gzip')
        self.assertLess(len(zipped),len(raw))
        self.assertEqual(gzip.decompress(zipped),raw)
        _,private=self.call(MEM,headers={'Accept-Encoding':'gzip'})
        self.assertNotIn('Content-Encoding',private)
        self.assertEqual(private['Cache-Control'],'no-store')

    def test_private_files_dotfiles_and_symlinks_are_not_static_assets(self):
        public = self.folder / 'www'
        public.mkdir()
        (public / '.hidden').write_text('not public')
        (public / 'outside').symlink_to(self.server.memory.file)
        (public / 'sub').symlink_to(self.folder, target_is_directory=True)
        with patch.object(agent, 'STATIC', public):
            for path in ('/.hidden', '/../phrases.db', '/%2e%2e/phrases.db', '/outside', '/sub/phrases.db'):
                self.call(path, status=404)
        for path in ('/agent.py', '/memory.py', '/voice_assets/engine.py', '/tests/test_agent.py'):
            self.call(path, status=404)

    def test_two_visitors_update_and_delete_only_their_own_memory(self):
        a, b = self.visitor(), self.visitor()
        self.assertNotEqual(a, b)
        self.assertEqual(self.call(MEM, b)[0], {'items': []})
        result, headers = self.call(MEM, a, SAVED)
        self.assertEqual(headers['Set-Cookie'].split(';')[0], a)
        self.assertEqual(set(result['items'][0]), {'label', 'text', 'tone', 'expires'})
        self.assertEqual(self.call(MEM, b)[0], {'items': []})
        self.call(MEM, b, dict(SAVED, text='A different phrase.'))
        self.call(MEM, b, {'label': 'please'}, method='DELETE')
        self.assertEqual(self.call(MEM, b)[0], {'items': []})
        self.assertEqual(self.call(MEM, a)[0], result)
        self.assertEqual(stat.S_IMODE(self.server.memory.file.stat().st_mode), 0o600)
        self.stop_server()
        self.start_server()
        self.assertEqual(self.call(MEM, a)[0], result)
        self.assertEqual(self.call(MEM, b)[0], {'items': []})
        self.call(MEM, a, {'label': 'please'}, method='DELETE')
        self.assertEqual(self.rows(), [])

    def test_three_take_vector_persists_on_text_only_updates(self):
        a, b = self.visitor(), self.visitor()
        edit = dict(SAVED, label=TAUGHT['label'], text='Changed my mind.', tone='happy')
        self.call(MEM, a, TAUGHT)
        self.call(MEM, b, edit, status=400)
        result, _ = self.call(MEM, a, edit)
        self.assertEqual(len(result['items']), 1)
        item = result['items'][0]
        self.assertEqual((item['vector'], item['text'], item['tone']), (VECTOR, edit['text'], 'happy'))
        self.call(MEM, a, {'label': edit['label']}, method='DELETE')
        self.call(MEM, a, edit, status=400)
        self.assertFalse(self.rows())

    def test_builtins_accept_confirmed_prototypes_and_keep_them_on_edits(self):
        a,b=self.visitor(),self.visitor()
        trained=dict(SAVED,label='there',vector=VECTOR)
        self.call(MEM,a,dict(trained,confirmed=False),status=400)
        self.call(MEM,a,dict(trained,vector=VECTOR[:-1]),status=400)
        self.call(MEM,a,trained)
        update=dict(SAVED,label='there',text='Over there.')
        response,_=self.call(MEM,a,update)
        item=response['items'][0]
        self.assertEqual((item['text'],item['vector']),('Over there.',VECTOR))
        self.assertEqual(self.call(MEM,b)[0],{'items':[]})
        self.call(MEM,a,{'label':'there'},method='DELETE')
        self.assertEqual(self.rows(),[])

    def test_vocabulary_matches_sign_model(self):
        words=json.loads((agent.STATIC/'asl'/'words.json').read_text())
        self.assertEqual(len(words),250)
        self.assertEqual(list(memory.WORDS),words)
        for word in words:
            self.assertTrue(memory.valid_label(word) and memory.WORDS[word])

    def test_details_must_be_confirmed_and_strictly_validated(self):
        cookie = self.visitor()
        self.call(MEM, cookie, dict(LINE, label='please'), status=400)
        for changes in [{'confirmed': v} for v in (0, 1, False, 'true', None)] + [
            {'label': 'not a sign'}, {'label': []}, {'label': 'custom-00'}, {'label': None},
            {'tone': 'unknown'}, {'text': 'x' * 241}, {'text': '  '}, {'text': 'a\0b'},
            {'visitor': 'other'}, {'expires': 999}, {'vector': []}, {'frames': []},
            {'points': [1]}, {'video': 'data'}, {'history': []}, {'label': TAUGHT['label']}
        ]:
            self.call(MEM, cookie, dict(SAVED, **changes), status=400)
        for v in (None, 'none', [], [0] * 128, [1] * 128, [True] + VECTOR[1:],
                  VECTOR[:-1], VECTOR + [0], [float('nan')] + VECTOR[1:], ['1'] + VECTOR[1:]):
            self.call(MEM, cookie, dict(TAUGHT, vector=v), status=400)
        self.call(MEM, cookie, {'label': 'please', 'visitor': 'other'}, method='DELETE', status=400)
        self.assertEqual(self.rows(), [])

    def test_exact_expiry_on_access_and_autonomous_physical_removal_when_idle(self):
        now = time.time() + 3600
        self.server.memory.clock = lambda: now
        cookie = self.visitor()
        self.call(MEM, cookie, TAUGHT)
        self.assertEqual(self.rows(), [(TAUGHT['label'], now + 86400)])
        now += 86399
        self.assertEqual(len(self.call(MEM, cookie)[0]['items']), 1)
        now += 1
        self.assertEqual(self.call(MEM, cookie)[0]['items'], [])
        self.assertEqual(self.rows(), [])
        self.call(MEM, cookie, SAVED)
        now += 86400
        # No HTTP requests. The server's idle cleanup must delete the SQLite row.
        deadline = time.monotonic() + 2
        while self.rows() and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertEqual(self.rows(), [])

    def test_full_memory_allows_replacement_and_deletion(self):
        cookie = self.visitor()
        for i in range(memory.MAX_RECORDS):
            self.call(MEM, cookie, dict(TAUGHT, label=f'custom-{i:012x}'))
        self.call(MEM, cookie, SAVED, status=409)
        first = 'custom-000000000000'
        self.call(MEM, cookie, dict(SAVED, label=first))
        self.call(MEM, cookie, {'label': first}, method='DELETE')
        self.call(MEM, cookie, SAVED)
        self.assertEqual(len(self.rows()), memory.MAX_RECORDS)

    def test_refreshing_one_phrase_does_not_extend_another(self):
        now = int(time.time()) + 3600
        self.server.memory.clock = lambda: now
        cookie = self.visitor()
        self.call(MEM, cookie, SAVED)
        self.call(MEM, cookie, TAUGHT)
        now += 7200
        self.call(MEM, cookie, dict(SAVED, tone='sad'))
        now += 86400 - 7200
        items = self.call(MEM, cookie)[0]['items']
        self.assertEqual(items, [dict(LINE, label='please', tone='sad', expires=now + 7200)])
        self.assertEqual(self.rows(), [('please', now + 7200)])

    def test_bad_requests_and_cross_origin_calls_never_reach_handlers(self):
        for route, payload in [(MEM, SAVED), (SAY, LINE)]:
            for invalid in [{'Origin': 'https://other.invalid'}, {'Origin': 'null'},
                            {'Sec-Fetch-Site': 'cross-site'}, {'Sec-Fetch-Site': 'same-site'}]:
                self.call(route, data=payload, headers=invalid, status=403)
            self.call(route, data=payload, headers={'X-My-Voice': None}, status=400)
            self.call(route, data=payload, headers={'Content-Type': 'text/plain'}, status=400)
            for bad in [b'[]', b'{bad', b'\xff', b'null', b'"text"']:
                self.call(route, data=bad, status=400)
            self.call(route, data=b'x' * 24577, status=413)
        self.call(MEM, headers={'Origin': 'https://other.invalid'}, status=403)
        self.call(SAY, method='GET', status=404)
        self.call('/api/unknown', status=404)
        self.voice.synthesize.assert_not_called()
        self.assertFalse(self.rows())

    def test_emphasis_is_a_single_word_index_only(self):
        payload={'text':"I'm so, so glad.",'tone':'happy'}
        for invalid in [-1,4,None,'so',1.25,True,[1],{}]:
            self.call(SAY,data=dict(payload,keyword=invalid),status=400)
        self.voice.synthesize.assert_not_called()
        self.call(SAY,data=dict(payload,keyword=2))
        self.voice.synthesize.assert_called_once_with(payload['text'],'happy',keyword=2)
        self.call(MEM,data=dict(SAVED,keyword=1),status=400)
        self.assertFalse(self.rows())

    def test_voice_settings_are_optional_and_checked(self):
        text = "I'm so, so glad."
        base = {'text': text, 'tone': 'happy'}
        for name, values in dict(strength=[-1, 101, 50.5, '50', True, None], speed=[.7, 1.3, '1', True, None],
                                 pitch=[-4, 3.5, 'up', False, None], voice=['EN_M1', 'deep', 1, None, []],
                                 volume=[.5], speaker=['low']).items():
            for value in values:
                self.call(SAY, data=dict(base, **{name: value}), status=400)
        for name in ('speed', 'strength', 'pitch', 'keyword'):
            for value in (float('nan'), float('inf'), -float('inf')):
                self.call(SAY, data=dict(base, **{name: value}), status=400)
        self.call(SAY, data={'tone': 'calm', 'voice': 'low'}, status=400)
        self.voice.synthesize.assert_not_called()
        self.call(SAY, data=dict(base, strength=40, speed=.9, pitch=-2, voice='low', keyword=1))
        self.voice.synthesize.assert_called_once_with(text, 'happy', strength=40, speed=.9, pitch=-2, voice='low', keyword=1)
        self.voice.synthesize.reset_mock()
        self.call(SAY, data=base)
        self.voice.synthesize.assert_called_once_with(text, 'happy')
        self.call(MEM, data=dict(SAVED, voice='low'), status=400)

    def test_word_times_belong_to_the_delivered_wav_only(self):
        class Example(bytes):
            timing={'words':[[86,261],None,[530,650]],'focus':2}
        data=Example(b'RIFFtest')
        self.voice.synthesize.return_value=data
        body,headers=self.call(SAY,data=dict(text='Bring 25 apples.',tone='calm',keyword=2))
        self.assertEqual(body,bytes(data))
        self.assertEqual(json.loads(headers['X-Word-Times']),data.timing)
        self.assertNotIn('apples',headers['X-Word-Times'])
        self.assertNotIn('X-Word-Times',self.call('/api/health')[1])
        self.assertNotIn('X-Word-Times',self.call(SAY,data=dict(LINE,tone=None),status=400)[1])

    def test_per_visitor_and_site_limits_and_next_window(self):
        a, b, c = [self.visitor() for _ in range(3)]
        minute = 0
        clock = SimpleNamespace(monotonic=lambda: minute * 60)
        with patch.dict(agent.LIMITS, speak=(2, 3), memory=(2, 3)), patch.object(agent, 'time', clock):
            for route, payload in [(MEM, None), (SAY, LINE)]:
                self.call(route, a, payload)
                self.call(route, a, payload)
                result, h = self.call(route, a, payload, status=429)
                self.assertIn('Your limit', result['error'])
                self.assertEqual(h['Retry-After'], '60')
                self.call(route, b, payload)
                result, h = self.call(route, c, payload, status=429)
                self.assertIn('site', result['error'])
                self.assertEqual(h['Retry-After'], '60')
            minute += 1
            self.call(SAY, a, LINE)
            self.call(MEM, c)
        self.assertEqual(self.voice.synthesize.call_count, 4)

    def test_voice_validation_fallback_and_no_content_in_errors_or_logs(self):
        cookie = self.visitor()
        marker = 'PrivateSpeechMarker'
        sentence = dict(LINE, text=marker)
        log = StringIO()
        with redirect_stderr(log), redirect_stdout(log):
            for changes in [{'tone': None}, {'tone': []}, {'tone': 'wrong'}, {'text': ' '},
                            {'text': 9}, {'text': 'x' * 241}, {'video': []}, {'history': []}]:
                self.call(SAY, cookie, dict(sentence, **changes), status=400)
            with patch.object(agent, 'voice', None):
                self.assertFalse(self.call('/api/health', cookie)[0]['voice'])
                self.call(SAY, cookie, sentence, status=503)
            self.voice.available.return_value = False
            self.call(SAY, cookie, sentence, status=503)
            self.voice.synthesize.assert_not_called()
            self.voice.available.return_value = True
            for error, status in ((ValueError(marker), 422), (RuntimeError(marker), 503)) * 3:
                self.voice.synthesize.side_effect = error
                body, _ = self.call(SAY, cookie, sentence, status=status)
                self.assertIn('device', body['error'])
                self.assertNotIn(marker, body['error'])
            self.voice.synthesize.side_effect = None
            body, h = self.call(SAY, cookie, sentence)
            self.assertEqual((body, h.get_content_type()), (b'RIFFfakeWAVE', 'audio/wav'))
            self.voice.synthesize.assert_called_with(marker, LINE['tone'])
            self.assertFalse(self.rows())
            self.call(MEM, cookie, dict(SAVED, text=marker))
            self.call('/' + marker, cookie, status=404)
        self.assertNotIn(marker, log.getvalue())
        self.assertNotIn(cookie, log.getvalue())

    def test_pasted_spaces_and_invisible_marks_are_ordinary_text(self):
        cookie = self.visitor()
        for text in ('Meet\u00a0me.', 'At 7:00\u202fPM.', 'Hello\u3000there.', 'To\u00admorrow\u200b.', '\ufeffHi.',
                     'My family \U0001f468\u200d\U0001f469\u200d\U0001f467', 'One.\u2028Two.'):
            self.call(SAY, cookie, dict(LINE, text=text))
            items = self.call(MEM, cookie, dict(SAVED, text=text))[0]['items']
            self.assertEqual(items[0]['text'], text)
        for text in ('\u00a0', 'a\0b', 'a\x1bb', 'a\x7fb', 'a\ud800b', 'a\ue000b'):
            self.call(SAY, cookie, dict(LINE, text=text), status=400)
            self.call(MEM, cookie, dict(SAVED, text=text), status=400)

    def test_a_short_wait_for_the_voice_beats_a_different_voice(self):
        for _ in range(5):
            self.assertTrue(self.server.voice_slots.acquire(blocking=False))
        Timer(.2, self.server.voice_slots.release).start()
        try:
            self.call(SAY, data=LINE)
        finally:
            for _ in range(4):
                self.server.voice_slots.release()

    @patch.object(agent, 'VOICE_WAIT', .05)
    def test_busy_voice_gives_up_soon_and_other_actions_remain_available(self):
        cookie = self.visitor()
        for _ in range(5):
            self.assertTrue(self.server.voice_slots.acquire(blocking=False))
        try:
            message, _ = self.call(SAY, cookie, LINE, status=503)
            self.assertIn('device', message['error'])
            self.voice.synthesize.assert_not_called()
            self.assertTrue(self.call('/api/health', cookie)[0]['voice'])
            self.call(MEM, cookie, SAVED)
        finally:
            for _ in range(5):
                self.server.voice_slots.release()
        self.call(SAY, cookie, LINE)
        self.voice.synthesize.assert_called_once()


if __name__ == '__main__':
    unittest.main()
