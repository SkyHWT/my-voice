"""Offline, muted Chrome acceptance test. Run python3 -B tests/browser_conversation.py [--screens DIR]."""
import argparse
from array import array
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import math
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
from unittest.mock import patch
import wave

import browser
from browser import Chrome, LocalOnly, ROOT, agent, check
import listen
from test_listen import URL, answer, running


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        audio = self.rfile.read(int(self.headers['Content-Length']))
        self.server.calls.append(audio)
        body = answer(self.server.text, .98).encode() if self.server.status == 200 else b'{"error":"Unavailable"}'
        self.send_response(self.server.status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


RATE = 48000


def wav(pcm):
    output = io.BytesIO()
    with wave.open(output, 'wb') as file:
        file.setparams((1, 2, RATE, 0, 'NONE', ''))
        file.writeframes(pcm)
    return output.getvalue()


def silence(tenths):
    return bytes(RATE * tenths // 10 * 2)


def tone(hz, tenths):
    step = 2 * math.pi / RATE
    block = array('h', (int((14000 + 6000 * math.sin(10 * i * step)) * math.sin(hz * i * step))
                        for i in range(RATE // 10)))
    return block.tobytes() * tenths


def microphone():
    # A long turn for draft + final, then two shorter turns for the two retries.
    # During the playback test only the first tone overlaps My Voice.
    return wav(silence(8) + tone(400, 36) + silence(20) + tone(1200, 10) +
               silence(22) + tone(800, 10) + silence(60))


def contains_tone(audio, hz):
    """Check the full 16 kHz upload, including pre-roll, for the marker frequency."""
    samples = array('h', audio[44:])
    step = 2 * math.pi * hz / 16000
    # Overlapping 20 ms Hann windows limit leakage at abrupt changes in level.
    basis = [complex(math.cos(i * step), math.sin(i * step)) * math.sin(math.pi * i / 320)**2
             for i in range(320)]
    peaks = [abs(sum(x * y for x, y in zip(samples[i:i+320], basis))) / 80
             for i in range(0, len(samples) - 319, 160)]
    return sum(level > 500 for level in peaks) >= 3


# The shared probe parses JSON request bodies. WAV bodies are binary.
PROBE = browser.PROBE.replace('if(options?.body)', 'if(typeof options?.body==="string")') + """
globalThis.state = ()=>q('#conversation')?.dataset.state
globalThis.partners = ()=>[...document.querySelectorAll('#turns li[data-who=partner]')]
globalThis.tracks = []
globalThis.micCalls = 0
globalThis.posts = []
const acquire = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
navigator.mediaDevices.getUserMedia = async constraints=>{
  if(constraints.audio){
    micCalls++
    if(window.denyMic) throw new DOMException('Permission denied','NotAllowedError')
  }
  const stream = await acquire(constraints)
  tracks.push(...stream.getAudioTracks())
  return stream
}
const request = window.fetch
window.fetch = function(url, options){
  if(url==='/api/listen') posts.push([state(),options.body.byteLength])
  return request.apply(this,arguments)
}
void 0
"""


@contextmanager
def session(app, folder, screens):
    chrome = shutil.which('google-chrome') or shutil.which('chromium') or \
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    mic = folder / 'microphone.wav'
    mic.write_bytes(microphone())
    # On macOS the separate sandboxed audio service can read the fixture as silence.
    cmd = ['/bin/sh', '-c', 'exec 3<&0 4>&1 </dev/null >/dev/null; exec "$@"', 'chrome', chrome,
           '--headless', '--remote-debugging-pipe', '--user-data-dir=' + str(folder / 'profile'),
           '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
           '--disable-component-update', '--disable-sync', '--disable-gpu', '--mute-audio',
           '--disable-features=AudioServiceSandbox,AudioServiceOutOfProcess',
           '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
           '--use-file-for-fake-audio-capture=' + str(mic), '--autoplay-policy=user-gesture-required',
           '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1',
           '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank']
    with running(app), subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                       stderr=subprocess.DEVNULL) as proc:
        try:
            with patch.object(browser, 'PROBE', PROBE):
                yield Chrome(proc, 'http://127.0.0.1:' + str(app.server_port), screens)
        finally:
            proc.terminate()


def disabled(page, app, size):
    with patch.object(app, 'listener', None):
        page.open(*size)
        page.wait("window.voiceReady")  # The health response has been read.
        check(page.js("!q('#conversation-open') && !q('#conversation') && !micCalls && !posts.length"),
              'Conversation was available without a caption connector')


def ask(page, size, words=None):
    page.open(*size)
    if words:
        page.type('#words', words)
    page.click('#conversation-open')
    page.wait("state()==='off' && !q('#conversation').hidden")
    page.click('#listen')
    page.wait("state()==='asking'")
    page.layout()


def agree(page):
    page.click('#listen-agree')
    page.wait("state()==='listening' && tracks.at(-1)?.readyState==='live'", 30)
    page.layout()


def new_partner(page):
    before = page.js('[micCalls, posts.length]')
    page.click('#listen')
    page.wait("state()==='asking'")
    check(page.js('[micCalls, posts.length]') == before, 'Started recording before the new partner agreed')
    page.click('#listen-decline')


def consent(page, fake, size):
    ask(page, size)
    page.image('conversation-consent')
    page.click('#listen-decline')
    page.wait("state()==='off'")
    page.click('#listen')
    page.wait("state()==='asking'")
    check(page.js('!micCalls && !posts.length') and not fake.calls, 'Captured or posted before consent')
    page.js('window.denyMic=true')
    page.click('#listen-agree')
    page.wait("micCalls===1 && state()==='off' && /blocked|denied|allow/i.test(q('#listen-status').innerText)")
    check(page.js('!tracks.length && !posts.length') and not fake.calls, 'Permission denial leaked audio')
    page.image('conversation-denied')


def network(page, offline):
    page.call('Network.emulateNetworkConditions', offline=offline, latency=0,
              downloadThroughput=-1, uploadThroughput=-1)


def captions(page, fake, size):
    ask(page, size, 'I am still writing.')
    fake.text = 'Can you meet'
    agree(page)
    page.wait("partners()[0]?.dataset.state==='draft'")
    check(page.js("partners().length===1 && partners()[0].innerText.includes('Can you meet') && "
                  "value()==='I am still writing.'"), 'Missing draft or overwritten editor')
    page.js('window.firstTurn=partners()[0]; void 0')
    fake.text = 'Can you meet on Friday?'
    page.image('conversation-draft')
    page.wait("firstTurn.dataset.state==='final'")
    check(page.js("partners().length===1 && partners()[0]===firstTurn && "
                  "firstTurn.innerText.includes('Can you meet on Friday?') && value()==='I am still writing.'"),
          'Final duplicated the draft or overwrote the editor')
    check(len(fake.calls) == 2 and len(fake.calls[0]) < len(fake.calls[1]) and
          all(contains_tone(audio, 400) for audio in fake.calls), 'Expected two lengths of the first recording')
    fake.status = 503
    page.image('conversation-final')
    page.wait("partners()[1]?.dataset.state==='failed' && q('#turns .retry')")
    check(len(fake.calls) == 3, 'Missing failed request or automatic retries')
    fake.status, fake.text = 200, 'How about noon?'
    page.click('#turns .retry')
    page.wait("partners()[1].dataset.state==='final' && partners()[1].innerText.includes('How about noon?')")
    check(len(fake.calls) == 4 and fake.calls[2] == fake.calls[3] and contains_tone(fake.calls[3], 1200),
          'Retry changed the recording')
    try:
        network(page, True)
        page.wait("partners()[2]?.dataset.state==='failed' && q('#turns .retry')")
        check(len(fake.calls) == 4 and page.js('posts.length===5'), 'Offline audio reached the provider')
        page.layout()
    finally:
        network(page, False)
    fake.text = 'See you then.'
    page.click('#turns .retry')
    page.wait("partners()[2].dataset.state==='final' && partners()[2].innerText.includes('See you then.')")
    page.click('#listen')
    page.wait("state()==='off' && tracks.every(t=>t.readyState==='ended')")
    check(len(fake.calls) == 5 and contains_tone(fake.calls[4], 800) and
          page.js("partners().length===3 && !q('#turns .retry') && value()==='I am still writing.'"),
          'Recovery used the wrong audio, lost words or duplicated turns')
    page.image('conversation-recovered')


def playback(page, fake, size):
    ask(page, size, 'Yes, please.')
    fake.text = 'After playback.'
    agree(page)
    page.click('#speak')
    page.wait("state()==='paused' && trace.some(([kind])=>kind==='play')")
    check(page.js('!tracks[0].enabled'), 'Microphone was enabled during playback')
    page.image('conversation-paused')
    page.wait("state()==='listening' && tracks[0].enabled")
    check(page.js("!posts.length && !partners().length && "
                  "q('#turns li[data-who=you][data-state=final]')?.innerText.includes('Yes, please.')")
          and not fake.calls, 'Playback leaked a turn or failed to show the spoken line')
    page.wait("partners()[0]?.dataset.state==='final'")
    check(len(fake.calls) == 1 and page.js('posts.length===1') and contains_tone(fake.calls[0], 1200),
          'Expected only the second microphone tone after playback')
    check(not contains_tone(fake.calls[0], 400), 'Audio captured during playback was sent after resume')
    page.image('conversation-resumed')
    page.click('#conversation-close')
    page.wait("q('#conversation').hidden && state()==='off' && tracks.every(t=>t.readyState==='ended')")
    check(page.js("!q('#turns li') && value()==='Yes, please.'"), 'Close left turns or changed the editor')
    page.click('#conversation-open')
    new_partner(page)


def signing(page, fake, size):
    ask(page, size)
    agree(page)
    page.js("window.testClip='hello'")
    # Signing is next to your words, also while two people talk.
    check(page.js("(r=>r.top>=0 && r.bottom<=innerHeight)(q('#add-sign').getBoundingClientRect())"),
          'The sign button is off screen during a conversation')
    page.click('#add-sign')
    page.wait("pressed('#options')?.textContent==='hello' && value()==='hello'")
    check(page.js("state()==='listening' && tracks[0].readyState==='live'"), 'Signing stopped listening')
    page.click('#close')
    page.wait("partners()[0]?.dataset.state==='final'")
    check(page.js("value()==='hello' && q('#blocks').childElementCount===1"),
          'A caption changed the signed words')
    page.image('conversation-signed')
    page.click('#conversation-close')
    page.click('#conversation-open')
    before = page.js('[micCalls, posts.length]')
    page.click('#speak')
    page.wait("q('#turns li[data-who=you]')?.innerText.includes('hello')")
    time.sleep(.6)  # Include the echo guard after the player finishes.
    check(page.js("state()==='off' && tracks.every(t=>t.readyState==='ended')") and
          page.js('[micCalls, posts.length]') == before, 'Speaking turned on an idle microphone')


def clear(page, fake, size):
    ask(page, size, 'Keep my draft.')
    agree(page)
    page.wait("partners()[0]?.dataset.state==='hearing'")
    time.sleep(.4)  # A long enough partial turn to be sent if Clear accidentally flushes it.
    page.click('#conversation-clear')
    check(page.js("!q('#turns li') && value()==='Keep my draft.'"), 'Clear left turns or lost the draft')
    check(page.js("state()==='off' && tracks.length===1 && tracks[0].readyState==='ended'"),
          'Clear did not stop the microphone track')
    check(page.js('!posts.length') and not fake.calls, 'Clear sent a discarded recording')
    new_partner(page)


def switching(page, fake, size):
    # The way in is labelled at every size, and nothing is lost by pressing it again.
    page.open(*size)
    page.wait("q('#conversation-open')")
    shown = "(e=>{const r=e.getBoundingClientRect();return r.height>0&&r.top>=0&&r.bottom<=innerHeight})"
    check(page.js(shown + "(q('#conversation-open span'))"), 'The Conversation button has no label')
    check(page.js("q('#conversation-jump').hidden"), 'Two ways in at once')
    page.js("scrollTo({top:9999,behavior:'instant'})")
    page.wait("!q('#conversation-jump').hidden && q('#conversation-jump').textContent==='Conversation'")
    page.js("q('#conversation-jump').click()")
    page.wait("!q('#conversation').hidden && " + shown + "(q('#listen')) && q('#conversation-jump').hidden")
    page.click('#listen')
    agree(page)
    page.wait("partners()[0]?.dataset.state==='final'")
    page.type('#words', 'See you at noon.')
    page.js("q('#conversation').scrollIntoView({block:'start',behavior:'instant'})")
    check(page.js(shown + "(q('#turns')) && " + shown + "(q('#words')) && " + shown + "(q('#tones')) && " + shown + "(q('#speak'))"),
          'Their words and your words do not share the screen')
    check(page.js("innerWidth>820 || Math.abs(q('.paper').offsetWidth-q('#conversation').offsetWidth)<2"), 'The editor is narrower')
    page.js("q('#conversation-open').click()")
    check(page.js("!q('#conversation').hidden && state()==='listening' && partners().length>0 && value()==='See you at noon.'"),
          'Pressing Conversation again lost the conversation')
    page.js("document.body.style.paddingBottom='150vh'; scrollTo({top:99999,behavior:'instant'})")
    page.wait("q('#conversation-jump').dataset.to==='talk' && !q('#conversation-jump').hidden")
    page.js("q('#words').blur()")
    page.click('#conversation-jump')
    page.wait(shown + "(q('#listen')) && q('#conversation-jump').hidden")
    page.js("q('#conversation').style.marginBottom='150vh'; void 0")
    page.wait("q('#conversation-jump').dataset.to==='words'")
    page.click('#conversation-jump')
    page.wait(shown + "(q('#words')) && q('#conversation-jump').dataset.to==='talk'")
    page.js("q('#speak').click()")
    page.wait("q('#turns li[data-who=you]') && " + shown + "(q('#listen'))")
    page.click('#conversation-close')
    check(page.js("!document.body.classList.contains('talking') && !q('#turns li')"), 'Close left something behind')
    # A link straight to it. Nothing is heard until someone agrees.
    page.js("history.replaceState(null,'','#conversation'); window.oldDocument=true; location.reload()")
    page.wait("!window.oldDocument && window.state && q('#conversation') && !q('#conversation').hidden && state()==='off'")
    check(page.js('!micCalls'), 'The link opened the microphone')


TALKS = {'clinic': (2, 'Front desk', 'qualified interpreter', ['Hi there! Do you have an appointment today?',
        "Great, you're all checked in. Is there anything you need for your visit?",
        'Of course. The interpreter will be here in fifteen minutes. Is that okay?'],
        ['Yes, at 3:30 with Dr. Lee.', "I'm deaf. Could I have an ASL interpreter, please?", 'Yes, thank you so much!']),
         'pharmacy': (3, 'Pharmacist', 'printed label', ['Hi! Are you picking up a prescription?',
        'Here you go. It is one blue pill, twice a day, with food.',
        'Of course. It is all on the label now. Is there anything else?'],
        ["Yes, please. I'm deaf, so I'll type some of this.", 'Twice a day, not once? Please write it down for me.',
         "No, that's clear now. Thank you so much!"])}


def clinic(page, fake, size, talk='clinic'):
    scene, who, over, desk, replies = TALKS[talk]
    # The sample needs no microphone and says nothing until Speak.
    page.open(*size)
    page.wait("q('#conversation-open')")
    page.click('#watch')
    page.wait("pressed('#options')?.dataset.label==='hello'")
    check(page.js("q('#talk-sample').hidden"), 'The front desk belongs to the clinic scene')
    page.click(f'#samples button:nth-child({scene})')
    page.wait("pressed('#options') && !q('#talk-sample').hidden")
    check(page.js("q('#talk-sample').textContent").endswith(who.lower()), 'The wrong person is offered')
    page.image(f'conversation-{talk}-scene')
    fake.text = desk[0]
    page.click('#talk-sample')
    for step, (line, reply) in enumerate(zip(desk, replies)):
        page.wait(f"partners().length==={step + 1} && partners()[{step}].dataset.state!=='hearing' && !q('#replies').hidden", 20)
        check(page.js(f"partners()[{step}].querySelector('p').textContent") == line, 'Wrong caption for the front desk')
        check(page.js(f"partners()[{step}].innerText.includes('{who}') && state()==='sample'"), 'The sample partner needs a name')
        check(page.js("q('#replies').querySelectorAll('button').length===2"), 'Expected two replies')
        page.image(f'conversation-{talk}-{step}')
        if step == 1:  # Answer with a sign and type the rest, without leaving the conversation.
            page.click('#answer-type')
            check(page.js("document.activeElement===q('#words')"), 'Type it did not lead to the words')
            page.click('#clear')
            page.js("window.testClip='blue'")
            page.click('#answer-sign')
            page.wait("pressed('#options')?.dataset.label==='blue' && value()==='blue'")
            page.type('#words', ' pen, please.', append=True)
            check(page.js("value()==='blue pen, please.' && q('#blocks').childElementCount===1 && state()==='sample' && !q('#replies').hidden"),
                  'Signing and typing an answer broke the conversation')
            page.image(f'conversation-{talk}-signed')
            page.click('#close')
        page.click('#replies button')
        check(page.js('value()') == reply, 'The reply did not reach the editor')
        check(page.js("!q('#feel').hidden && q('#feel #compare').textContent.startsWith('Hear it ')"), 'The reply has no feelings to choose from')
        check(page.js("!trace.some(([kind])=>kind==='/api/speak') && q('#turns').children.length===" + str(2 * step + 1)),
              'A reply was spoken without Speak')
        if not page.js("q('#hint').hidden"):
            page.click('#hint')
        page.image(f'conversation-{talk}-{step}-reply')
        if step == 1:
            fake.status = 503  # The script stands in when captions fail.
        elif step == 0:
            fake.text = desk[1]
        page.js('trace.length=0')
        page.click('#speak')
        page.wait(f"q('#turns').querySelectorAll('li[data-who=you]').length==={step + 1}")
        page.js("trace=trace.filter(([kind])=>kind!=='/api/speak'); void 0")
    page.wait("state()==='off' && q('#listen-status').textContent.includes('" + over + "')")
    check(page.js("partners().map(p=>p.dataset.state).join()") == 'final,final,script', 'A script must not pass for a caption')
    check(page.js('!micCalls') and len(fake.calls) == 3, 'The sample used the microphone or sent extra audio')
    page.image(f'conversation-{talk}-end')
    if talk != 'clinic':
        return
    # Clear, real listening and Close each end a sample while the desk is still talking.
    fake.status = 200
    for button, ended in [('#conversation-clear', "state()==='off'"), ('#listen', "state()==='asking'"),
                          ('#conversation-close', "q('#conversation').hidden")]:
        page.js("q('#listen-agreement').hidden || q('#listen-decline').click(); q('#conversation-samples [data-talk=pharmacy]').click()")
        page.wait("state()==='sample' && partners().at(-1)?.dataset.state==='hearing'")
        time.sleep(.3)
        page.js(f"q('{button}').click()")
        page.wait(ended)
    time.sleep(4)  # Longer than the desk's first line.
    check(page.js("q('#replies').hidden && !q('#turns li') && !micCalls"), 'A sample went on after it was ended')


def pharmacy(page, fake, size):
    clinic(page, fake, size, 'pharmacy')


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--screens', type=Path)
    cli.add_argument('--width', type=int, choices=(390, 1440), help='Test one size only')
    args = cli.parse_args()
    if args.screens:
        args.screens = args.screens.resolve()
        if args.screens.is_relative_to(ROOT):
            cli.error('Choose a screenshot folder outside this repository.')
        args.screens.mkdir(parents=True, exist_ok=True)

    def speech(text, tone, **options):
        return wav(silence(48 if text == 'Yes, please.' else 4))

    failures = []
    with tempfile.TemporaryDirectory() as folder, running(ThreadingHTTPServer(('127.0.0.1', 0), Provider)) as fake:
        gateway = listen.Gateway(URL, host='127.0.0.1', port=fake.server_port)
        app = agent.Agent(('127.0.0.1', 0), data_dir=folder, listen_gateway=gateway)
        app.RequestHandlerClass = LocalOnly
        with patch.object(agent, 'can_speak', return_value=True), patch.object(agent.voice, 'synthesize', speech), \
                session(app, Path(folder), args.screens) as page:
            for size in [(390, 844), (1440, 900)]:
                if args.width not in (None, size[0]):
                    continue
                disabled(page, app, size)
                print(size, 'disabled passed', flush=True)
                for test in (consent, captions, playback, signing, clear, switching, clinic, pharmacy):
                    fake.calls, fake.status, fake.text = [], 200, 'Hello.'
                    try:
                        test(page, fake, size)
                        page.layout()
                        print(size, test.__name__, 'passed', flush=True)
                    except AssertionError as error:
                        info = page.js("[state(), q('#listen-status')?.innerText, posts, "
                                       "tracks.map(t=>t.readyState), q('#turns')?.innerText]")
                        failures.append(f'{size} {test.__name__}: {error} {info}')
                        print(failures[-1], flush=True)
    check(not failures, '\n'.join(failures))


if __name__ == '__main__':
    main()
