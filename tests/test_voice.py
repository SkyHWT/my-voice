"""Local Parlando checks, including real 24 kHz synthesis with the bundled model."""
from io import BytesIO
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch
import wave

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import voice
from voice_assets.expression import LONGEST
from voice_assets.vendor.dizione.symbols import VOWEL_SET


class VoiceTests(unittest.TestCase):
    def test_missing_libraries_do_not_block_startup(self):
        # Start without site-packages, just like a host with no speech libraries.
        code = ("import voice; assert not voice.available()\n"
                "try: voice.synthesize('Can I have water?', 'calm')\n"
                "except RuntimeError: pass\n"
                "else: raise AssertionError('expected device fallback')")
        subprocess.run([sys.executable, "-B", "-S", "-c", code], cwd=ROOT, check=True)

    def test_invalid_requests_never_load_the_model(self):
        with patch.object(voice, "_renderer", side_effect=AssertionError):
            for text, tone in [(None, "sad"), ("  ", "calm"), ("A" * 241, "calm"),
                               ("Hi!", "unknown"), ("Hi!", ["happy"])]:
                with self.assertRaises(ValueError):
                    voice.synthesize(text, tone)

    def test_three_deliveries_send_exactly_the_same_text(self):
        sentence = "You did that all by yourself."
        with patch.object(voice, "_renderer") as renderer:
            for tone in ("happy", "playful", "sad"):
                voice.synthesize(sentence, tone)
                renderer.return_value.assert_called_with(sentence, tone, 75)

    def test_keyword_must_be_one_written_word(self):
        with patch.object(voice, "_renderer", side_effect=AssertionError):
            for index in (-1, 4, False, "so", 2.0, []):
                with self.assertRaises(ValueError):
                    voice.synthesize("Thank you so much.", "happy", keyword=index)

    def test_keyword_changes_one_vowel_without_rewriting_or_moving_lexical_stress(self):
        from voice_assets import engine
        session = engine._session()
        observations = []

        class Trace:
            def run(self, outputs, feeds):
                audio, lengths = session.run(outputs, feeds)
                observations.append((feeds, lengths.flatten()))
                return audio, lengths

        for line, index in (("Thank you so much.", 2), ("You did that all by yourself.", 3)):
            observations.clear()
            with patch.object(engine, "_session", return_value=Trace()):
                for tone in ("happy", "playful", "sad"):
                    voice.synthesize(line, tone)
                voice.synthesize(line, "playful", keyword=index)
            self.assertEqual(len(observations), 4)
            (happy, h), (playful, p), (sad, s), (manual, _) = observations
            for key in ("tokens", "voice", "stress"):
                self.assertEqual(len({feeds[key].tobytes() for feeds, _ in observations}), 1)
            ph = next(engine._utterances(line))
            target = engine.word_groups(ph)[index]
            vowel = next(i for i in target if ph.stress[i] == 1)
            # A tapped word gets the same gesture on a slightly shorter vowel.
            self.assertAlmostEqual(manual["duration_scale"][0, vowel], LONGEST[0], places=5)
            manual["duration_scale"][0, vowel] = playful["duration_scale"][0, vowel]
            for key in playful:
                self.assertEqual(playful[key].tobytes(), manual[key].tobytes())
            self.assertEqual((playful["duration_scale"][0] > 2).nonzero()[0].tolist(), [vowel])
            self.assertLessEqual(happy["duration_scale"][0, vowel], 1)
            self.assertGreater(p[vowel], h[vowel] * 2)
            self.assertGreater(s.sum(), h.sum())
            self.assertLess(playful["glides"][0, vowel, 1], 0)
            last = engine.word_groups(ph)[-1][0]
            self.assertLess(sad["glides"][0, last, 0], 0)
            self.assertLess(playful["word_offsets"][0, last, 1], 0)

    def test_repeated_keyword_after_a_number_affects_only_one_chunk(self):
        from voice_assets import engine
        line = "We need 25 apples. " * 10
        with patch.object(engine, "_render", wraps=engine._render) as render:
            result=voice.synthesize(line, "playful", keyword=39)
        self.assertEqual(result.timing['focus'],39)
        self.assertEqual(len(result.timing['words']),40)
        for i in range(2,40,4):
            before,number,after=result.timing['words'][i-1:i+2]
            self.assertTrue(before[1]<=number[0]<number[1]<=after[0])
        self.assertGreater(result.timing['words'][39][0],result.timing['words'][35][1])
        self.assertGreater(len(render.call_args_list), 1)
        accents = [call.args[3] for call in render.call_args_list]
        self.assertEqual(len([a for a in accents if a is not None]), 1)
        self.assertEqual(accents[-1], len(engine.word_groups(render.call_args.args[0])) - 1)

    def test_chart_alignment_uses_actual_frame_counts_and_repeated_words(self):
        from voice_assets import engine
        import numpy as np
        session=engine._session()
        captured=[]

        class Trace:
            def run(self,outputs,feeds):
                y,durations=session.run(outputs,feeds)
                captured.append(durations.ravel())
                return y,durations

        line="I'm so, so glad."
        with patch.object(engine,'_session',return_value=Trace()):
            result=voice.synthesize(line,'calm',keyword=2)
        edges=np.concatenate(([0],np.cumsum(captured[0]))) * (1000*engine.HOP/engine.RATE)
        expected=[[round(edges[w[0]]),round(edges[w[-1]+1])]
                  for w in engine.word_groups(next(engine._utterances(line)))]
        self.assertEqual(result.timing,dict(words=expected,focus=2))
        with wave.open(BytesIO(result)) as wav:
            self.assertAlmostEqual(edges[-1],1000*wav.getnframes()/wav.getframerate())
        self.assertEqual(voice.synthesize('Bring 25 apples.','calm',keyword=1).timing['focus'],1)

    def test_each_written_word_finds_its_spoken_words(self):
        from voice_assets import engine
        from voice_assets.vendor.dizione.normalize import Word
        # Written word, spoken words, and the one that takes the stress.
        cases = {
            'I said 15, not 50.': '15=fifteen 50=fifty',
            'Take bus 21, not bus 24.': '21=twenty-one!one 24=twenty-four!four',
            'Come at 7:05, not 9:05.': '7=seven 05=oh-five!five 9=nine 05=oh-five!five',
            'It costs $12.50 and $3.': '12=twelve 50=fifty 3=three',
            'I have 3 books and three pens.': '3=three three=three',
            'It is 3.5 miles.': '3=three 5=five',
            '1,205 seats or $1,200.50': "1=one-thousand!one 205=two-hundred-five!five 1=one-thousand!one 200=two-hundred!two 50=fifty",
            'I spent $1,200, not $1,000.': "1=one-thousand!one 200=two-hundred!two 1=one-thousand!one 000=none",
            'Bus 007 at 5pm on the 3rd': '007=zero-zero-seven!seven 5pm=five 3rd=third',
            'Meet at 13:00 or 00:00.': '13=thirteen 00=hundred 00=midnight 00=none',
            '50% of $1,000 or $0.50': '50=fifty 1=one-thousand!one 000=none 0=none 50=fifty',
            'It is -5 and 5 kg.': '5=five 5=five kg=kilograms',
            'Dr. Lee lives on St. Paul St.': 'Dr=doctor St=saint St=street',
        }
        for text, expected in cases.items():
            with self.subTest(text=text):
                _, tokens = engine._prepare(text)
                spoken = [t.text for t in tokens if isinstance(t, Word)]
                written = voice.WORD.findall(text)
                places = engine._align(text, tokens)
                self.assertEqual(len(places), len(written))
                shown = []
                for word, place in zip(written, places):
                    if place is None:
                        shown.append(word + '=none')
                        continue
                    first, last, stressed = place
                    self.assertTrue(first <= stressed <= last)
                    said = '-'.join(spoken[first:last + 1])
                    if word.lower() != said or word == 'three':
                        shown.append(word + '=' + said + ('' if first == last else '!' + spoken[stressed]))
                self.assertEqual(' '.join(shown), expected)

    def test_a_tapped_number_stands_out_and_keeps_its_value(self):
        import numpy as np
        for text, k, other in (('I said 15, not 50.', 4, 2), ('Meet at 8:15, not 8:50.', 3, 6),
                               ('It costs $12.50, not $12.15.', 6, 3)):
            for tone in ('calm', 'playful', 'sad'):
                with self.subTest(text=text, tone=tone):
                    rows = []
                    for keyword in (k, other):
                        data = voice.synthesize(text, tone, keyword=keyword)
                        self.assertEqual(data.timing['focus'], keyword)
                        with wave.open(BytesIO(data)) as f:
                            samples = np.frombuffer(f.readframes(f.getnframes()), dtype='<i2') / 32768.
                        a, b = data.timing['words'][k]
                        rows.append((b - a, 10 * np.log10(np.mean(samples[24*a:24*b]**2) + 1e-12)))
                    (on, level), (off, rest) = rows
                    self.assertGreater(on, off)
                    self.assertGreater(level - rest, 2.5)

    def test_a_tapped_word_is_never_drawn_out_until_it_sounds_like_another(self):
        from voice_assets import engine
        session = engine._session()
        # Text, tapped word, sounds of that word, sound of the stressed vowel.
        cases = (('I said 15, not 50.', 2, 'f ɪ f t iː n', 'iː'), ('I have 15 minutes.', 2, 'f ɪ f t iː n', 'iː'),
                 ('I said 40, not 14.', 2, 'f ɔːɹ ɾ i', 'ɔːɹ'), ('They told me parking was free.', 3, 'p ɑːɹ k ɪ ŋ', 'ɑːɹ'),
                 ('It is twenty-one.', 3, 'w ʌ n', 'ʌ'), ('I am so glad.', 1, 'æ m', 'æ'),
                 ('I can do it.', 1, 'k æ n', 'æ'), ('Go to the desk.', 1, 't uː', 'uː'))
        for text, k, sounds, vowel in cases:
            for tone in voice.TONES:
                with self.subTest(text=text, tone=tone):
                    seen = []

                    class Trace:
                        def run(self, outputs, feeds):
                            seen.append({key: value.copy() for key, value in feeds.items()})
                            return session.run(outputs, feeds)

                    with patch.object(engine, '_session', return_value=Trace()):
                        self.assertEqual(voice.synthesize(text, tone, keyword=k).timing['focus'], k)
                    names = [engine.symbols.SYMBOLS[i] for i in seen[0]['tokens'][0]]
                    longest = seen[0]['duration_scale'][0]
                    peak = int(longest.argmax())
                    first = peak - sounds.split().index(vowel)
                    self.assertEqual(' '.join(names[first:first + len(sounds.split())]), sounds)
                    self.assertEqual(seen[0]['stress'][0, peak], 1)
                    limit = LONGEST[sum(s in VOWEL_SET for s in sounds.split()) > 1]
                    self.assertGreater(longest[peak], 1.25)
                    self.assertLessEqual(longest[peak], limit + 1e-5)

    def test_whole_hours_on_a_24_hour_clock_can_be_spoken(self):
        from voice_assets import engine
        for hour in range(24):
            for minute in ('00', '01', '30'):
                said = engine.normalize(f'Meet me at {hour}:{minute}.').rstrip(' .').removeprefix('meet me at ')
                if minute == '00':
                    self.assertEqual(said, 'midnight' if not hour else engine.cardinal(hour) + (' hundred' if hour > 12 else " o'clock"))
        self.assertEqual(engine.normalize('Come at 00:00').split()[-1], 'midnight')
        for unclear in ('Come at 24:00.', 'Come at 8:75.', 'Come at 13:00 pm.'):
            with self.assertRaises(ValueError):
                engine.normalize(unclear)

    def test_comparison_reports_same_anchor_and_distinct_durations(self):
        for line,k in [('Thank you so much.',2),('You did that all by yourself.',3)]:
            lengths={}
            for tone in ('happy','playful','sad'):
                chart=voice.synthesize(line,tone).timing
                self.assertEqual(chart['focus'],k)
                a,b=chart['words'][k]
                lengths[tone]=b-a
            self.assertGreater(lengths['playful'],1.5*lengths['happy'])
            self.assertGreater(lengths['sad'],lengths['happy'])

    def test_manual_emphasis_in_all_six_styles_on_both_sentences(self):
        import numpy as np
        for text in ('Thank you so much.','Can I have some water?'):
            written=voice.WORD.findall(text)
            n=len(written)
            for tone in voice.TONES:
                rows=[]
                for focus in range(n):
                    data=voice.synthesize(text,tone,keyword=focus)
                    self.assertEqual(data.timing['focus'],focus)
                    self.assertEqual(len(data.timing['words']),n)
                    with wave.open(BytesIO(data)) as f:
                        samples=np.frombuffer(f.readframes(f.getnframes()),dtype='<i2')/32768.
                    self.assertLess(np.max(np.abs(samples)),.995)
                    row=[]
                    for a,b in data.timing['words']:
                        x=samples[24*a:24*b]
                        row.append([b-a,10*np.log10(np.mean(x*x)+1e-12)])
                    rows.append(row)
                for k in range(n):
                    with self.subTest(text=text,tone=tone,index=k):
                        on,db=rows[k][k]
                        off,other_db=np.mean([rows[j][k] for j in range(n) if k!=j],axis=0)
                        # A long word is stressed by loudness and pitch more than by length.
                        self.assertGreaterEqual(on,(1 if written[k]=='water' else 1.15)*off)
                        # Allow a small margin for vocoder noise and the rounded ms boundaries.
                        self.assertGreater(db-other_db,2.5)

    def test_settings_stay_in_range_and_never_load_the_model_otherwise(self):
        for good in (dict(), dict(strength=0), dict(strength=100, speed=.8, pitch=-3, voice='low'),
                     dict(speed=1, pitch=1.5), dict(speed=1.2, pitch=3, voice='middle')):
            self.assertTrue(voice.valid_delivery(good), good)
        bad = [dict(strength=v) for v in (-1, 101, 50., True, '50', None)]
        bad += [dict(speed=v) for v in (.79, 1.21, 0, True, float('nan'), float('inf'), '1')]
        bad += [dict(pitch=v) for v in (-3.1, 4, False, float('nan'), [])]
        bad += [dict(voice=v) for v in ('EN_F1', 'loud', '', 0, None, ['low'])]
        bad += [dict(volume=.5), dict(speaker='low')]
        with patch.object(voice, '_renderer', side_effect=AssertionError):
            for options in bad:
                with self.subTest(options=str(options)), self.assertRaises(ValueError):
                    voice.synthesize('Hi there.', 'calm', **options)

    def test_settings_change_only_their_own_model_inputs(self):
        from voice_assets import engine
        import math
        session = engine._session()
        seen = []

        class Trace:
            def run(self, outputs, feeds):
                seen.append({key: value.copy() for key, value in feeds.items()})
                return session.run(outputs, feeds)

        line = 'Can I have some water?'
        with patch.object(engine, '_session', return_value=Trace()):
            voice.synthesize(line, 'happy')
            voice.synthesize(line, 'happy', strength=75, speed=1, pitch=0, voice='high')
            for options in (dict(voice='middle'), dict(voice='low'), dict(speed=.8), dict(pitch=-3), dict(strength=20)):
                voice.synthesize(line, 'happy', **options)
        first, again, middle, low, slow, deep, light = seen
        def changed(other):
            return {key for key in first if first[key].tobytes() != other[key].tobytes()}
        self.assertEqual(changed(again), set())
        self.assertEqual([changed(row) for row in (middle, low, slow, deep)], [{'voice'}, {'voice'}, {'speed'}, {'pitch_shift'}])
        self.assertEqual([int(row['voice'][0]) for row in (first, middle, low)], [0, 1, 2])
        self.assertAlmostEqual(float(slow['speed'][0] / first['speed'][0]), .8, places=5)
        self.assertAlmostEqual(float(deep['pitch_shift'][0] - first['pitch_shift'][0]), -3 * math.log(2) / 12, places=5)
        self.assertTrue({'style', 'speed', 'pitch_shift', 'pitch_range'} <= changed(light))
        self.assertFalse({'tokens', 'stress', 'voice'} & changed(light))

    def test_a_tapped_word_stands_out_at_any_strength_and_voice(self):
        import numpy as np
        text = 'Can I have some water?'
        n = len(voice.WORD.findall(text))
        for options in (dict(strength=0), dict(strength=100), dict(voice='low', strength=25), dict(voice='middle', speed=1.2)):
            rows = []
            for focus in range(n):
                data = voice.synthesize(text, 'calm', keyword=focus, **options)
                self.assertEqual(data.timing['focus'], focus)
                with wave.open(BytesIO(data)) as f:
                    samples = np.frombuffer(f.readframes(f.getnframes()), dtype='<i2') / 32768.
                self.assertLess(np.max(np.abs(samples)), .995)
                rows.append([(b - a, 10 * np.log10(np.mean(samples[24*a:24*b]**2) + 1e-12)) for a, b in data.timing['words']])
            for k in range(n):
                with self.subTest(options=str(options), index=k):
                    on, level = rows[k][k]
                    off, other = np.mean([rows[j][k] for j in range(n) if j != k], axis=0)
                    self.assertGreaterEqual(on, 1.15 * off)
                    self.assertGreater(level - other, 1.5)

    def test_ellipsis_has_a_real_gap_longer_than_a_comma(self):
        import numpy as np
        def gap(punctuation,tone):
            speech=voice.synthesize('I'+punctuation+' like you a lot.',tone)
            left,right=speech.timing['words'][:2]
            if punctuation!=',':
                with wave.open(BytesIO(speech)) as f:
                    samples=np.frombuffer(f.readframes(f.getnframes()),dtype='<i2')
                middle=samples[(left[1]+12)*24:(right[0]-12)*24]
                self.assertGreater(len(middle),500*24)
                self.assertFalse(middle.any())
            return right[0]-left[1]
        for tone in voice.TONES:
            comma=gap(',',tone)
            for mark in ('...','…'):
                pause=gap(mark,tone)
                self.assertGreater(pause,comma)
                self.assertTrue(500<=pause<=600)

    def test_real_six_tones_keep_phonemes_and_change_acoustics(self):
        self.assertTrue(voice.available(), "Install speech dependencies to run the real model checks.")
        from voice_assets import engine
        self.assertEqual(set(voice.TONES), set(engine.STYLES))
        self.assertEqual(len(voice.TONES), 6)
        session = engine._session()
        inputs = []

        class TracedSession:
            def run(self, outputs, feeds):
                inputs.append({key: tensor.tobytes() for key, tensor in feeds.items()})
                return session.run(outputs, feeds)

        outputs = set()
        with patch.object(engine, "_session", return_value=TracedSession()):
            for tone in voice.TONES:
                data = voice.synthesize("Well, that was quite a surprise.", tone)
                with wave.open(BytesIO(data)) as wav:
                    self.assertEqual(wav.getparams()[:3], (1, 2, 24000))
                    samples = wav.readframes(wav.getnframes())
                    self.assertGreater(len(samples), 24000)
                    self.assertTrue(any(samples))
                    outputs.add(samples)
                self.assertEqual(engine._frontend()._cache, {})
        self.assertEqual(len(outputs), 6)
        # Audio bytes alone could differ because of vocoder noise.
        self.assertEqual(len(inputs), 6)
        for key in ("tokens", "stress", "voice"):
            self.assertEqual(len({entry[key] for entry in inputs}), 1)
        for key in ("style", "speed", "pitch_shift"):
            self.assertEqual(len({entry[key] for entry in inputs}), 6)

    def test_ambiguous_numbers_and_markup_stop_before_inference(self):
        from voice_assets import engine
        self.assertEqual(engine.normalize("Bring 15 tickets, not 50."),
                         "bring fifteen tickets , not fifty .")
        with patch.object(engine, "_render", side_effect=AssertionError):
            for text in ("Use 1/3.", "At 11:99.", "Read <voice>this</voice>."):
                with self.assertRaises(ValueError):
                    voice.synthesize(text, "playful")

    def test_pasted_text_is_read_as_people_see_it(self):
        with patch.object(voice, "_renderer") as renderer:
            for text, read in (("Meet\u00a0me at 7:00\u202fPM.", "Meet me at 7:00 PM."),
                               ("\ufeffSee you to\u00admorrow\u200b.", "See you tomorrow."),
                               ("I am here 24/7.", "I am here 24 7."), ("(24/7)", "(24 7)"),
                               ("Split it 50/50 or 50-50.", "Split it 50 50 or 50 50."),
                               # These have more than one reading. Leave them to the engine.
                               ("On 24/7/27.", None), ("Pages 24/75.", None), ("A 50-50-20 split.", None),
                               ("It is 3/24/7.", None), ("$50-50", None), ("Add 1/2 cup.", None)):
                voice.synthesize(text, "calm")
                renderer.return_value.assert_called_with(read or text, "calm", 75)
        from voice_assets import engine
        self.assertEqual(engine.normalize(voice._typed("Open 24/7, split 50/50.")),
                         "open twenty four seven , split fifty fifty .")
        data = voice.synthesize("Meet\u00a0me at 7:00\u202fPM.", "calm", keyword=1)
        self.assertEqual((len(data.timing["words"]), data.timing["focus"]), (6, 1))

    def test_failure_discards_words_and_hides_request_text(self):
        from voice_assets import engine
        with patch.object(engine, "_render", side_effect=RuntimeError("private sentence")):
            with self.assertRaisesRegex(RuntimeError, "^Expressive speech is unavailable[.]$"):
                voice.synthesize("This is my private sentence.", "gentle")
        self.assertEqual(engine._frontend()._cache, {})


if __name__ == "__main__":
    unittest.main()
