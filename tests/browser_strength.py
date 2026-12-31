"""Offline smile → suggestion → delivery checks in muted Chrome, with a test WAV.

Optionally serve a second tree's public/ on loopback to compare ignored cues
byte for byte. The recorded hand motion is real, the face scores are synthetic.
"""
import argparse
import base64
import io
import json
from pathlib import Path
import struct
import tempfile
import time
from unittest.mock import patch

from browser import ROOT, agent, check, fixture
from browser_upload import session, state
from fake_iris import Fake, serving

SIZES = [(390, 844), (1440, 900)]
KEY = 'my-voice-sound-1'
CUSTOM = dict(voice='middle', strength=40, speed=1.1, pitch=-1, volume=.6)
# Run the production frame reader, expression tracker, capture and sign model.
# Calibrate at rest before the short HELLO clip starts.
INJECT = """
        const observed = holistic(points)
        const shapes = obj => [{categories:Object.entries(obj).map(([categoryName,score])=>({categoryName,score}))}]
        if(time===0) for(let i=-22;i<0;i++)
          read({faceLandmarks:observed.faceLandmarks, faceBlendshapes:shapes({_neutral:1})},i*33)
        observed.faceBlendshapes = shapes(window.testFace)
        held = {faceLandmarks:observed.faceLandmarks, faceBlendshapes:observed.faceBlendshapes}
        onFrame(read(observed,time,4/3))
"""


class Offline(agent.Handler):
    def dispatch(self):
        if self.client_address[0] != '127.0.0.1' or self.headers.get_all('Host') != ['127.0.0.1:'+str(self.server.server_port)]:
            return self.reply(403, {})
        if self.path == '/camera.mjs':
            if self.server.iris:
                source=Path(__file__).with_name('virtual-camera.mjs').read_text()
                source=source.replace("tone:'happy'", "tone:'happy',strength:window.testLevel")
                return self.reply(200,source.encode(),'text/javascript')
            mock = Path(__file__).with_name('mock-camera.mjs').read_text()
            # Keep the expression through the pause. While signing, ASL
            # brow grammar correctly suppresses a Sad reading.
            mock = mock.replace('const base=time', 'let held; const base=time').replace('read({},time)', 'read(held,time)')
            start = mock.index('const result = read(')
            end = mock.index('\n      }', start)
            return self.reply(200, (mock[:start]+INJECT+mock[end:]).encode(), 'text/javascript')
        return super().dispatch()

    def body(self):
        if self.path == '/api/speak':
            # Save exactly what the server received, before parsing the JSON.
            raw = self.rfile.read(int(self.headers['Content-Length']))
            self.server.requests.append(raw)
            self.rfile = io.BytesIO(raw)
        return super().body()


def sign(page, score=.99):
    face = (dict(mouthFrownLeft=.6, mouthFrownRight=.6, browInnerUp=.6) if score is None
            else dict(mouthSmileLeft=score, mouthSmileRight=score))
    page.js("window.testClip='hello';window.testFace="+json.dumps(face))
    page.click('#copy')
    page.click('#capture')
    page.wait("value()==='hello' && !q('#hint').hidden")
    page.click('#capture')
    check(page.js("!trace.length"), 'Signing triggered a request or sound')
    return page.js("q('#hint').textContent")


def check_view(page, name, accepted=False):
    page.layout()
    controls = ['#hint'] if not accepted else ['#undo-reading', '#strength']
    controls += ['#adjust-toggle', '#preview', '#speak', '#tones button']
    check(page.js("""(selectors=>{
      const rect=s=>q(s).getBoundingClientRect()
      const y=(rect('#tone-line').top+rect('#speak').bottom-innerHeight)/2
      scrollBy({top:y,behavior:'instant'})
      return [...document.querySelectorAll(selectors.join(','))].every(el=>{
        const r=el.getBoundingClientRect()
        return r.width && r.height && r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight &&
          [.15,.5,.85].every(f=>el.contains(document.elementFromPoint(r.left+f*r.width,r.top+r.height/2)))
      })
    })(""" + json.dumps(controls)+')'), 'A cue or control is clipped or covered in '+name)
    if page.screens:
        png = base64.b64decode(page.call('Page.captureScreenshot', format='png')['data'])
        check(struct.unpack('>II',png[16:24]) == (page.width,page.height), 'Bad screenshot size')
        target = page.screens / f'{page.width}x{page.height}-{name}.png'
        check(not target.is_symlink(), 'Bad screenshot location')
        target.write_bytes(png)


def speak(page, app):
    check(page.js("!trace.length"), 'Audio or request before Speak')
    before = len(app.requests)
    page.click('#speak')
    page.wait("q('#output').textContent==='Finished speaking.'")
    check(len(app.requests)==before+1 and page.js(
        "trace.filter(([kind])=>kind==='play').length===1 && trace.some(([kind,id])=>kind==='resume' && id==='speak')"),
        'Expected one playback with a trusted Speak tap')
    return app.requests[-1]


def ignored(page, app, size, custom, live):
    page.open(*size)
    page.js("localStorage.clear()")
    if custom:
        page.js(f"localStorage.setItem('{KEY}',JSON.stringify({json.dumps(CUSTOM)}))")
    page.open(*size)
    page.wait('window.voiceReady')
    if custom:
        page.click('[data-tone=playful]')
    hint = sign(page)
    if live:
        check(hint=='Try Happy, stronger?', hint)
    if custom:
        page.click('#stress-toggle')
        page.click('#stress-words button')
    data = speak(page, app)
    expected = dict(text='hello',tone='calm')
    if custom:
        expected = dict(text='hello',tone='playful',voice='middle',strength=40,speed=1.1,pitch=-1,keyword=0)
    check(json.loads(data)==expected, data)
    return data


def accepted(page, app, size):
    # Previous check left a non-default saved profile. Undo should restore
    # both controls without undoing an unrelated message or speed change.
    page.open(*size)
    page.wait('window.voiceReady')
    saved = f"localStorage.getItem('{KEY}')"
    old = page.js(saved)
    page.click('[data-tone=sad]')
    check(sign(page)=='Try Happy, stronger?', 'Missing strength')
    check(page.js("pressed('#tones').dataset.tone==='sad' && q('#strength').value==='40'"), 'Applied before tap')
    check_view(page, 'offered')
    page.click('#hint')
    check(page.js("!q('#adjust').hidden && !q('#undo-reading').hidden && q('#hint').hidden && "
                  "pressed('#tones').dataset.tone==='happy' && q('#strength').value==='100' && "
                  "q('#strength-row output').textContent==='100%' && value()==='hello'"), 'Invisible or incorrect change')
    check(page.js(saved)==old, 'A suggestion overwrote the profile')
    check_view(page, 'applied', True)
    page.js("q('#speed').value='.95'; q('#speed').dispatchEvent(new Event('input'))")
    check(json.loads(page.js(saved))==dict(CUSTOM,speed=.95), 'Speed persisted the suggested strength')
    page.click('#undo-reading')
    check(page.js("pressed('#tones').dataset.tone==='sad' && +q('#strength').value===40 && "
                  "+q('#speed').value===.95 && value()==='hello' && !trace.length"), 'Bad Undo')
    page.open(*size)
    page.wait('window.voiceReady')
    sign(page)
    page.click('#hint')
    page.click('#drop')
    check(page.js("!value() && +q('#strength').value===40 && q('#hint').hidden && "
                  "pressed('#tones').dataset.tone==='calm' && !trace.length"), 'Empty draft kept a reading')
    for score, tone, level, label in [(.99,'happy',100,'stronger'),(.35,'gentle',50,'softer'),
                                      (.82,'happy',75,'normal'),(None,'sad',75,'normal')]:
        page.open(*size)
        page.wait('window.voiceReady')
        hint = sign(page,score)
        check(hint==f'Try {tone.title()}, {label}?', hint)
        page.click('#hint')
        check(page.js("[pressed('#tones').dataset.tone,+q('#strength').value]")==[tone,level], 'Wrong selection')
        payload = json.loads(speak(page, app))
        check(payload==dict(text='hello',tone=tone,voice='middle',speed=.95,pitch=-1,
                            **({'strength':level} if level!=75 else {})),payload)
        page.click('#clear')
        check(page.js("q('#undo-reading').hidden && +q('#strength').value===40 && !value() && "
                      "pressed('#tones').dataset.tone==='calm'"), 'Temporary reading escaped the draft')
        page.layout()


def exercise(tree, live, screens=None):
    results = {}
    with tempfile.TemporaryDirectory() as folder, patch.object(agent, 'STATIC', tree/'public'), \
            patch.object(agent, 'can_speak',return_value=True), \
            patch.object(agent.voice,'synthesize',lambda text,tone,**kw:fixture(text,tone)):
        app = agent.Agent(('127.0.0.1',0),data_dir=folder)
        app.RequestHandlerClass = Offline
        app.requests = []
        with session(app) as page:
            page.screens = screens
            for size in SIZES:
                for custom in (False,True):
                    data = ignored(page,app,size,custom,live)
                    results[size,custom] = data
                    print(tree.name,size,'ignored',data,flush=True)
                if live:
                    accepted(page,app,size)
                    print(size,'passed visibility, consent, undo, profile, reset and four readings',flush=True)
    return results


def sentences():
    # Use the existing fake upload gateway and a generated video track.
    with tempfile.TemporaryDirectory() as folder, serving(Fake()) as fake, \
            patch.object(agent, 'can_speak',return_value=True):
        fake.delay=0
        app=agent.Agent(('127.0.0.1',0),data_dir=folder,iris_gateway=fake.gateway,iris_public=True)
        app.RequestHandlerClass=Offline
        app.requests=[]
        with session(app) as page:
            for size in SIZES:
                page.open(*size)
                state(page,'local')
                page.click('#whole')
                page.click('#agree')
                for level,name in [(100,'stronger'),(50,'softer')]:
                    state(page,'ready')
                    page.js(f'window.testLevel={level}')
                    page.click('#start-signing')
                    state(page,'recording')
                    time.sleep(.75)
                    page.click('#done-signing')
                    state(page,'result')
                    check(page.js("q('#hint').textContent")==f'Try Happy, {name}?','Stale sentence cue')
                    page.click('#hint')
                    check(page.js("+q('#strength').value")==level,'Wrong sentence strength')
                    page.click('#undo-reading')
                    check(page.js("!trace.length && +q('#strength').value===75"),'Unexpected playback or save')
                    if level==100: page.click('#next-sentence')
                page.layout()
                print(size,'passed two successive sentence cues and Undo',flush=True)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--baseline',type=Path,help='Unmodified app folder for a byte-level request comparison')
    cli.add_argument('--screens',type=Path,help='Write screenshots outside the app')
    args = cli.parse_args()
    if args.screens:
        args.screens = args.screens.resolve()
        if args.screens.is_relative_to(ROOT):
            cli.error('Choose a screenshot folder outside this repository.')
        args.screens.mkdir(parents=True,exist_ok=True)
    old = exercise(args.baseline.resolve(),False) if args.baseline else None
    current = exercise(ROOT,True,args.screens)
    if old:
        check(old==current,'Ignoring a cue changed a speech request')
        print('All four ignored-cue request bodies match the baseline byte for byte.')
    sentences()


if __name__=='__main__':
    main()
