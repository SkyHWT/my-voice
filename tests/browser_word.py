"""Single signs with a second opinion from a local fake IRIS. Offline, muted Chrome, the real sign model."""
from pathlib import Path
import sys
import tempfile
import time

import browser_upload as upload
import agent
from browser import check
from fake_iris import Fake, serving

CAMERA = """
import {openCamera as open} from './camera.mjs?mock'
// The recorded motion drives the sign model. This moving picture fills the clip.
export async function openCamera(video,onFrame,onError,signal,options){
  window.opened=[...(window.opened||[]),Boolean(options.wide)]
  const canvas=document.createElement('canvas')
  canvas.width=options.wide ? 960 : 640
  canvas.height=options.wide ? 720 : 480
  const ctx=canvas.getContext('2d'), stream=canvas.captureStream(30)
  const draw=()=>{
    ctx.fillStyle='hsl('+performance.now()/9%360+' 60% 50%)'
    ctx.fillRect(0,0,canvas.width,canvas.height)
    if(!signal.aborted)requestAnimationFrame(draw)
    else stream.getTracks().forEach(track=>track.stop())
  }
  draw()
  video.srcObject=stream
  video.muted=true
  await video.play()
  return open(video,onFrame,onError,signal)
}
"""


class Motion(agent.Handler):
    def dispatch(self):
        if self.headers.get('Host') != '127.0.0.1:'+str(self.server.server_port):
            return self.reply(403, {})
        here = Path(__file__).parent
        if self.path == '/camera.mjs':
            return self.reply(200, CAMERA.encode(), 'text/javascript')
        if self.path == '/camera.mjs?mock':
            return self.reply(200, (here/'mock-camera.mjs').read_bytes(), 'text/javascript')
        if self.path == '/camera.mjs?production':
            return self.reply(200, (here.parent/'public/camera.mjs').read_bytes(), 'text/javascript')
        return super().dispatch()


def sign(page, name, scale=1):
    page.js(f"window.testVariation={{speed:1,scale:{scale}}}; window.testClip=[]")
    if page.js("q('#capture').textContent!=='Done'"):
        if page.js("!q('#capture').offsetParent"):
            page.click('#copy')
        page.click('#capture')
        page.wait("q('#capture').textContent==='Done' && window.feedSign")
    time.sleep(.8)
    page.js(f"feedSign({name!r})")


def turn_on(page):
    page.click('#word-iris')
    page.wait("!q('#word-agreement').hidden")
    check(page.js("q('#word-agreement').querySelectorAll('a').length===2 && !uploads.length"), 'No agreement before the first clip')


def run(page, fake, size):
    note = "q('.iris-note')?.innerText"
    page.call('Network.clearBrowserCookies')
    page.open(*size)
    page.wait("q('.word-check')")
    check(page.js("!q('#word-iris').checked && q('#word-agreement').hidden"), 'The check was on by itself')
    # Off: single signs stay as they were, on this device.
    sign(page, 'smile')
    page.wait("q('#blocks').children.length===1 || q('#pending').children.length===1")
    check(page.js("!uploads.length && !q('.iris-note') && !takes.length && opened.join()==='false'"), 'Recorded or sent without the check')
    page.click('#capture')
    page.click('#clear')
    turn_on(page)
    page.layout()
    upload.screenshot(page, 'word-1-agreement')
    page.click('#word-decline')
    check(page.js("!q('#word-iris').checked && q('#word-agreement').hidden"), 'Not now still turned it on')
    turn_on(page)
    page.click('#word-agree')
    check(page.js("q('#word-iris').checked && q('#one-sign small').textContent==='Your device + IRIS' && q('#camera-policy').textContent.includes('forwards that short clip') && document.body.innerText.includes('Clips of unsure signs go to Sign-Speak.') && !document.body.innerText.includes('Camera images stay')"), 'The page does not say where clips go')

    # Sure: nothing leaves until you ask.
    fake.text, fake.delay, fake.confidence = 'Blue.', .5, .97
    sign(page, 'blue')
    page.wait("value()==='blue'")
    time.sleep(.3)
    check(page.js("!uploads.length && opened.at(-1)===true"), 'A sure sign was sent, or the camera stayed small')
    check(page.js(note).strip() == 'Ask IRIS', 'No way to ask')
    page.click('.iris-note button')
    page.wait(note+"?.startsWith('IRIS is looking')")
    page.layout()
    page.wait(note+"==='IRIS agrees: “Blue”.'")
    page.wait('clipSizes.length===1')
    check(page.js("clipSizes[0].join()==='960,720' && uploads[0][2]>.7 && uploads[0][2]<4.5 && value()==='blue'"), 'Wrong clip, or the words changed')
    page.click('#capture')
    page.click('#clear')

    # Unsure: IRIS is asked by itself, and the words wait for you.
    fake.text = 'Help.'
    sign(page, 'smile')
    page.wait("uploads.length===2")
    before = page.js('value()')
    page.wait(note+"?.includes('read “Help”')")
    check(page.js('value()') == before and page.js("!trace.length"), 'IRIS changed the message or spoke')
    page.layout()
    upload.screenshot(page, 'word-2-new-word')
    page.click('.iris-note button')
    check(page.js("value()==='Help' && !q('#blocks').children.length && !q('#pending').children.length && !q('.iris-note')"), 'The word did not become plain text')
    page.click('#undo')
    check(page.js('value()') == before, 'Undo lost the first reading')
    page.click('#capture')
    page.click('#clear')

    fake.confidence = .5
    # IRIS names another of our choices. One tap, and the model learns nothing.
    sign(page, 'smile')
    page.wait("uploads.length===3")
    other = page.js("(q('#pending .bar')||q('#options')).querySelectorAll('button')[1].textContent")
    page.js("window.before=uploads.length")
    page.wait("q('.iris-note')?.innerText.includes('isn’t sure, but read “Help”')")
    page.click('#capture')
    page.click('#clear')
    fake.text = other+'.'
    sign(page, 'smile')
    page.wait("q('.iris-match')")
    check(page.js("q('.iris-match').textContent") == other, 'The wrong choice was marked')
    upload.screenshot(page, 'word-3-same-choice')
    page.click('.iris-match')
    check(other in page.js('value()') or page.js("q('#blocks').children.length===1"), 'The marked choice did nothing')
    page.click('#capture')
    page.click('#clear')

    # Trouble keeps the words and offers another try.
    for mode, text, said in (('ok', 'I am not going to the store.', 'read a phrase: “I am not going to the store.”'), ('ok', '', 'can’t|no words|No words'), ('402', 'x', 'can’t answer')):
        fake.scenario, fake.text, fake.delay = mode, text, 0
        page.call('Network.clearBrowserCookies')
        page.js("window.keep=uploads.length")
        page.open(*size)
        page.wait("q('.word-check')")
        turn_on(page)
        page.click('#word-agree')
        sign(page, 'smile')
        page.wait("q('.iris-note p') && !q('.iris-note p').textContent.includes('looking')", 9)
        check(any(s in page.js(note) for s in said.split('|')), 'Unexpected answer: '+page.js(note))
        check(page.js("q('#blocks').children.length+q('#pending').children.length===1"), 'The first reading was lost')
        if 'phrase' in said:
            page.layout()
            upload.screenshot(page, 'word-4-phrase')
            before = page.js('value()')
            page.click('.iris-note button')
            check(page.js("value()==='I am not going to the store.' && !q('.iris-note') && !trace.length"), 'The phrase did not enter the message')
            check(page.js("!q('#facts').hidden && q('#facts').innerText.includes('not')"), 'The "not" is not marked to check')
            page.click('#undo')
            check(page.js('value()') == before and page.js("!!q('.iris-note')"), 'Undo did not bring the first reading back')
    fake.scenario, fake.text = 'ok', 'Help.'

    # Turning it off, whole sentences and starting over all stop a waiting clip.
    fake.delay = 1.5
    for press in ('#word-iris', '#whole', '#clear'):
        page.call('Network.clearBrowserCookies')
        page.open(*size)
        page.wait("q('.word-check')")
        turn_on(page)
        page.click('#word-agree')
        sign(page, 'smile')
        page.wait("uploads.length===1")
        page.click(press)
        time.sleep(1.9)
        check(page.js("!document.body.innerText.includes('read “Help”') && !trace.length"), press+' did not stop the answer')
    print(size, 'off by default, agreement, sure sign on request, unsure sign by itself, new word, marked choice, errors, stop', flush=True)


if __name__ == '__main__':
    screens = Path(sys.argv[2]).resolve() if sys.argv[1:2] == ['--screens'] else None
    sizes = [(390, 844), (1440, 900)]
    with tempfile.TemporaryDirectory() as folder, serving(Fake()) as fake:
        app = agent.Agent(('127.0.0.1', 0), data_dir=folder, iris_gateway=fake.gateway, iris_public=True)
        app.RequestHandlerClass = Motion
        with upload.session(app, screens) as page:
            for size in sizes:
                run(page, fake, size)
