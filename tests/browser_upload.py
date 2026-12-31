"""Check the default recorded route and the editor against a local fake provider in offline, muted Chrome."""
import base64
from contextlib import contextmanager
import json
from pathlib import Path
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
import agent
import iris
import browser
from browser import Chrome, check
from fake_iris import Fake, serving
browser.PROBE = browser.PROBE.replace('if(options?.body) trace', 'if(typeof options?.body==="string") trace')
browser.PROBE = browser.PROBE.replace('const response=send', '''
  if(options?.body instanceof Blob){
    const blob=options.body
    uploads.push([blob.type,blob.size,Number(options.headers['X-Iris-Seconds'])])
    const url=URL.createObjectURL(blob)
    const reader=document.createElement('video')
    // Check the encoded image itself, independently of track.getSettings().
    reader.onloadeddata=reader.onerror=()=>{
      clipSizes.push([reader.videoWidth,reader.videoHeight])
      URL.revokeObjectURL(url)
    }
    reader.muted=true
    reader.src=url
  }
  const response=send''') + """
globalThis.uploads=[]
globalThis.clipSizes=[]
globalThis.takes=[]
globalThis.state=()=>q('.sentence-panel')?.dataset.state
const realStart=MediaRecorder.prototype.start
MediaRecorder.prototype.start=function(...args){
  const {width,height}=this.stream.getVideoTracks()[0].getSettings()
  takes.push([width,height,this.stream.getAudioTracks().length,this.videoBitsPerSecond])
  if(window.testOversize){
    const emit=this.ondataavailable
    this.ondataavailable=()=>emit.call(this,{data:new Blob([new Uint8Array(8*1024*1024+1)])})
  }
  return realStart.apply(this,args)
}
void 0
"""


class Virtual(agent.Handler):
    def dispatch(self):
        if self.headers.get('Host') != '127.0.0.1:'+str(self.server.server_port):
            return self.reply(403,{})
        self.server.paths.append(self.path)
        if self.path == getattr(self.server,'slow',None):
            time.sleep(.5)
        if self.path == '/camera.mjs':
            return self.reply(200,(ROOT/'tests/virtual-camera.mjs').read_bytes(),'text/javascript')
        return super().dispatch()


@contextmanager
def session(server,screens=None):
    path=shutil.which('google-chrome') or shutil.which('chromium') or '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    with serving(server), tempfile.TemporaryDirectory() as profile:
        origin='http://127.0.0.1:'+str(server.server_port)
        cmd=['/bin/sh','-c','exec 3<&0 4>&1 </dev/null >/dev/null; exec "$@"','chrome',path,
             '--headless','--remote-debugging-pipe','--user-data-dir='+profile,'--no-first-run',
             '--no-default-browser-check','--disable-background-networking','--disable-component-update',
             '--disable-sync','--disable-gpu','--mute-audio','--use-fake-device-for-media-stream',
             '--autoplay-policy=user-gesture-required','--proxy-server=http://127.0.0.1:9',
             '--proxy-bypass-list=127.0.0.1','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','about:blank']
        with subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL) as proc:
            try:
                yield Chrome(proc,origin,screens or Path(profile))
            finally:
                proc.terminate()


def screenshot(page,name):
    page.layout()
    page.js("scrollTo(0,0)")
    time.sleep(.2)
    raw=base64.b64decode(page.call('Page.captureScreenshot', format='png')['data'])
    check(struct.unpack('>II',raw[16:24])==(page.width,page.height),'Wrong PNG dimensions')
    dest=page.screens/f'{page.width}x{page.height}-{name}.png'
    check(not dest.is_symlink(),'Bad screenshot location')
    dest.write_bytes(raw)


def state(page, value, timeout=7):
    try:
        page.wait('state()==='+json.dumps(value),timeout)
    except AssertionError:
        print(page.js("[state(),q('#sentence-status')?.innerText,uploads,takes]"))
        raise


def capture(page, fake, size):
    fake.delay=1.2
    offset=len(fake.calls)
    page.call('Network.clearBrowserCookies')
    page.open(*size)
    camera=[640,480] if size[0]==390 else [1280,720]
    page.js('window.fakeCameraSize='+json.dumps(camera))
    state(page,'local')
    check(page.js("pressed('.sentence-modes').id==='one-sign' && !takes.length"),'Bad default')
    screenshot(page,'01-modes')
    page.type('#words','Good news! at noon.')
    page.js("q('#words').setSelectionRange(11,11)")
    page.click('#whole')
    state(page,'consent')
    check(page.js("!takes.length && !uploads.length && !q('video').srcObject && q('#agreement').querySelectorAll('a').length===2"),'Recorded before consent')
    check(page.js("getComputedStyle(q('#agreement')).display!=='none' && !document.body.innerText.includes('stay on this device')"),'Local privacy claim still visible')
    check(page.js("!/live|network address|test pattern/i.test(q('.sentence-body').innerText+q('#camera-policy').textContent)"),'Real-time wording while it is off')
    screenshot(page,'02-consent')
    page.click('#decline')
    state(page,'local')
    page.click('#whole')
    state(page,'consent')
    page.click('#agree')
    state(page,'ready')
    check(page.js("!takes.length && !uploads.length && !document.body.innerText.includes('stay on this device')"),'Incorrect pre-record state')
    page.wait("q('video').videoWidth==="+str(camera[0]))
    check(page.js("q('#live-status').hidden && q('#live-area').hidden && q('#sentence-status').textContent==='Keep your face and hands in view.' && q('#sentence-tip').textContent==='Up to 20 seconds. Lower your hands to finish.'"),'The whole picture is recorded')
    page.js('window.testWidth=.05')
    page.wait("!q('#distance-hint').hidden")
    page.js('window.testWidth=.18')
    page.wait("q('#distance-hint').hidden")
    page.click('#start-signing')
    start=time.monotonic()
    state(page,'recording')
    time.sleep(1.05)
    screenshot(page,'03-recording')
    time.sleep(max(0,2.92-(time.monotonic()-start)))
    page.click('#done-signing')
    state(page,'waiting')
    check(page.js("q('#sentence-status').textContent==='Reading your signs. About 30 seconds.'"),'Waiting time not shown')
    screenshot(page,'04-waiting')
    state(page,'result')
    screenshot(page,'05-result')
    check(page.js("q('#sentence-status').textContent==='Not sure about this one. Check every word.'"),'Upload confidence not shown')
    check(page.js('takes')==[camera+[0,2500000]],'Unexpected video settings')
    page.wait('clipSizes.length===1')
    check(page.js('clipSizes[0]')==camera,'Native upload resolution changed')
    check(page.js("uploads.length===1 && uploads[0][0]==='video/mp4' && uploads[0][1]>1000 && Math.abs(uploads[0][2]-3)<.35"),'Not a three-second MP4')
    posts=[c for c in fake.calls[offset:] if c['kind']=='post']
    check(len(posts)==1 and posts[0]['mime']=='video/mp4' and posts[0]['size']==page.js('uploads[0][1]'),
          'The validated MP4 did not arrive intact at the fake gateway')
    check(page.js("value()==='Good news! I can meet you at noon.' && !trace.length && pressed('#tones').dataset.tone==='calm' && !q('#hint').hidden"),'Insertion, hint or auto-speech error')
    page.click('#words')
    page.js("q('#words').setSelectionRange(17,18)")
    page.call('Input.insertText',text='g')
    check(page.js("value()==='Good news! I can geet you at noon.'"),'Character edit failed')
    page.click('#sentence-undo')
    check(page.js("value()==='Good news! I can meet you at noon.'"),'Edit undo lost sentence')
    page.click('[data-tone=gentle]')
    check(page.js("!trace.length && pressed('#tones').dataset.tone==='gentle'"),'Unexpected playback')
    page.click('#speak')
    page.wait("trace.some(([kind])=>kind==='play')",15)
    check(page.js("trace.find(([k])=>k==='resume')[1]==='speak' && trace.find(([k])=>k==='/api/speak')[1].tone==='gentle'"),'Playback did not follow Speak')
    print(size,'decoded',camera,page.js('uploads[0]'),'insert, edit, Undo, hint, tone, Speak',flush=True)
    page.click('#sentence-undo')
    check(page.js("value()==='Good news! at noon.'"),'Sentence undo lost original words')
    page.click('#one-sign')
    state(page,'local')
    page.click('#whole')
    state(page,'ready')
    page.click('#one-sign')
    page.layout()


def start_clip(page):
    page.click('#try-again' if page.js("state()!=='ready'") else '#start-signing')
    if page.js("state()!=='recording'"):
        state(page,'ready')
        page.click('#start-signing')
    state(page,'recording')


def edge_cases(page,fake):
    fake.delay=0
    page.call('Network.clearBrowserCookies')
    page.open(390,844)
    state(page,'local')
    page.click('#watch')
    page.wait("value()==='hello' && q('#blocks').children.length===1")
    page.type('#words',' my friend.',append=True)
    page.js("q('#words').setSelectionRange(6,6);window.virtualHands=false")
    page.click('#whole')
    state(page,'consent')
    page.click('#agree')
    state(page,'ready')
    start_clip(page)
    time.sleep(.65)
    page.click('#done-signing')
    state(page,'stopped')
    check(page.js("!uploads.length && value()==='hello my friend.' && q('#sentence-status').textContent==='No hands detected. Nothing was sent.'"),'Handless clip escaped')
    page.js("window.virtualHands=true")
    start_clip(page)
    time.sleep(.35)
    page.js("window.virtualHands=false")
    state(page,'result')
    check(page.js("q('#blocks').childElementCount===1 && value()==='hello I can meet you my friend.' && uploads[0][2]>=1.75 && uploads[0][2]<2.6"),'Automatic stop or mixed block failed')
    page.js("window.virtualHands=true")
    fake.text='let’s catch up'
    start_clip(page)
    time.sleep(.65)
    page.click('#done-signing')
    state(page,'result')
    check(page.js("value()==='hello let’s catch up my friend.' && q('#blocks').childElementCount===1"),'Retake duplicated or removed words')
    page.click('#sentence-undo')
    check(page.js("value()==='hello I can meet you my friend.'"),'Undo failed to restore first translation')
    page.click('#sentence-undo')
    fake.text='I can meet you'
    original=page.js('value()')
    fake.scenario='queue'
    fake.canceled.clear()
    fake.started.clear()
    start_clip(page)
    time.sleep(.6)
    page.click('#done-signing')
    state(page,'waiting')
    check(fake.started.wait(1),'Never queued')
    page.click('#cancel-sentence')
    state(page,'stopped')
    check(fake.canceled.wait(1),'Missing cancel')
    check(page.js('value()')==original,'Cancel changed text')
    print('No hands, 1.5s hands-down, mixed sign block, retake, cancel passed',flush=True)
    # Each group uses a new visitor. No quota bypass in application code.
    for index,mode in enumerate(('failed','401','402','bad_json','empty','long','overload','disconnected','long_queue','429','503')):
        fake.scenario=mode
        if index%4==0:
            page.call('Network.clearBrowserCookies')
            page.open(390,844)
            state(page,'local')
            page.type('#words','Please keep my words.')
            page.click('#whole')
            state(page,'consent')
            page.click('#agree')
            state(page,'ready')
        initial=page.js('value()')
        prior=len(fake.jobs)
        offset=len(fake.calls)
        port=fake.gateway.port
        with socket.socket() as sock:
            if mode=='disconnected':
                sock.bind(('127.0.0.1',0))
                sock.listen(1)
                sock.settimeout(3)
                fake.gateway.port=sock.getsockname()[1]
            start_clip(page)
            time.sleep(.62)
            page.click('#done-signing')
            if mode=='disconnected':
                client,_=sock.accept()
                client.close()
            if mode in ('long_queue','429','503'):
                state(page,'result')
                check(initial in page.js('value()'),'Retry lost words')
                page.click('#sentence-undo')
            else:
                state(page,'error')
                msg={'empty':iris.EMPTY,'long':iris.LONG}.get(mode,iris.UNAVAILABLE)
                check(page.js("q('#sentence-status').textContent")==msg,'Unexpected error text')
            fake.gateway.port=port
        check(page.js('value()')==initial and page.js('!trace.length'),'Error changed draft or played')
        keys={c['key'] for c in fake.calls[offset:] if c['kind']=='post'}
        check(len(fake.jobs)-prior<=1 and len(keys)<=1,'Duplicate submission')
    print('Preserved draft and at most one job for all response scenarios',flush=True)
    page.call('Network.clearBrowserCookies')
    page.open(390,844)
    state(page,'local')
    page.type('#words','Z'*239)
    page.js('window.fakeCameraSize=[1280,720]; window.testMotion=true')
    page.click('#whole')
    page.click('#agree')
    state(page,'ready')
    fake.scenario='ok'
    start_clip(page)
    state(page,'error',28)
    check(page.js("value()==='Z'.repeat(239) && uploads.length===1 && uploads[0][2]===20 && !trace.length"),'20 second stop or full editor failed')
    page.wait('clipSizes.length===1')
    check(page.js('clipSizes[0]')==[1280,720],'20s clip was resized')
    size=page.js('uploads[0][1]')
    check(0<size<=8*1024*1024 and size==[c for c in fake.calls if c['kind']=='post'][-1]['size'],
          '20s clip exceeded 8 MiB or did not arrive intact')
    print('20s 1280x720 MP4',size,'bytes, full draft preserved',flush=True)


def portrait_and_oversize(page,fake):
    page.call('Network.clearBrowserCookies')
    page.open(390,844)
    state(page,'local')
    page.type('#words','Keep this.')
    page.js('window.fakeCameraSize=[720,1280];window.testOversize=true')
    page.click('#whole')
    page.click('#agree')
    state(page,'ready')
    before=fake.count('post')
    start_clip(page)
    time.sleep(.85)
    page.click('#done-signing')
    state(page,'error')
    check(page.js("q('#sentence-status').textContent.includes('8 MiB') && !uploads.length && value()==='Keep this.'")
          and fake.count('post')==before,'Oversize clip was sent, lost text or lacked explanation')
    page.js('window.testOversize=false')
    start_clip(page)
    time.sleep(.85)
    page.click('#done-signing')
    state(page,'result')
    page.wait('clipSizes.length===1')
    check(page.js('clipSizes[0]')==[720,1280],'Portrait clip was cropped or resized')
    check(page.js("value().startsWith('Keep this.') && !trace.length"),'Portrait retry changed draft')
    print('8 MiB + 1 byte blocked before sending. Portrait MP4 decoded at 720x1280.',flush=True)


def private_link(fake,screens=None):
    """Closed for everyone, opened by the link, still open after a reload."""
    fake.scenario='ok'
    with tempfile.TemporaryDirectory() as folder:
        app=agent.Agent(('127.0.0.1',0),data_dir=folder,iris_gateway=fake.gateway)
        app.paths=[]
        app.RequestHandlerClass=Virtual
        code=app.invite.code
        def visit(link):
            page.js('window.oldDocument=true')
            page.call('Page.navigate',url='about:blank')
            page.call('Page.navigate',url=page.origin+'/'+link)
            page.wait("!window.oldDocument && document.readyState==='complete' && q('#tones').children.length===6")
        with session(app,screens) as page:
            page.open(390,844)
            time.sleep(.4)
            check(page.js("!q('.sentence-panel')") and '/api/health' in app.paths and '/iris.mjs' not in app.paths,
                  'Whole sentences were offered without the link')
            visit('#invite=bad')
            page.wait("!q('#link-note').hidden")
            check(page.js("location.hash==='' && !q('.sentence-panel')"),'Malformed code stayed visible')
            visit('#invite='+'x'*32)
            page.wait("!q('#link-note').hidden")
            check(page.js("location.hash==='' && !q('.sentence-panel')"),'A wrong link opened something')
            page.image('link-expired')
            page.layout()
            app.slow='/iris.css'
            visit('#invite='+code)
            page.wait("q('.sentence-panel')")
            check(page.js("getComputedStyle(q('.sentence-modes')).display")=='grid','Whole sentences appeared before their styles')
            app.slow=None
            state(page,'consent')
            check(page.js("location.href===location.origin+'/' && q('#link-note').hidden"),'The code stayed in the address bar')
            page.image('link-open')
            page.click('#agree')
            state(page,'ready')
            start_clip(page)
            time.sleep(.65)
            page.click('#done-signing')
            state(page,'result')
            page.open(390,844)
            state(page,'local')
            # Pasting the link into the open page works as well.
            page.call('Network.clearBrowserCookies')
            page.open(390,844)
            time.sleep(.3)
            check(page.js("!q('.sentence-panel')"),'Whole sentences stayed on without the cookie')
            page.js("window.oldDocument=true;location.hash='#invite="+code+"';void 0")
            page.wait("!window.oldDocument && state()==='consent'")
            slots=app.iris.jobs
            page.click('#agree')
            state(page,'ready')
            slots.update({n:(0,iris.Job()) for n in range(iris.UPLOADS)})
            start_clip(page)
            time.sleep(.65)
            page.click('#done-signing')
            state(page,'error')
            check(page.js("q('#sentence-status').textContent")==iris.BUSY,'A full house gave no reason')
            slots.clear()
        check(not any(code in path for path in app.paths),'The code reached a request address')
        print('Private link opens whole sentences, survives a reload and stays out of addresses',flush=True)


def main():
    # Optional: --screens DIR keeps the pictures of the private link.
    screens=Path(sys.argv[2]) if sys.argv[1:2]==['--screens'] else None
    if screens:
        screens=screens.resolve()
        check(not screens.is_relative_to(Path(__file__).resolve().parents[1]),'Choose a screenshot folder outside this repository.')
        screens.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory() as folder, serving(Fake()) as fake:
        def offline(method,path,body,secret):
            raise AssertionError('Signalling was not enabled')
        fake.gateway.call=offline
        original=fake.gateway._http
        def upload_only(method,path,body,key,timeout):
            check(path!='/realtime/client_secrets','A real-time session was requested')
            return original(method,path,body,key,timeout)
        fake.gateway._http=upload_only
        # Without iris_live the page has no real-time code, wording or requests.
        app=agent.Agent(('127.0.0.1',0),data_dir=folder,iris_gateway=fake.gateway,iris_public=True)
        app.paths=[]
        app.RequestHandlerClass=Virtual
        with session(app) as page:
            for size in [(390,844),(1440,900)]:
                capture(page,fake,size)
            portrait_and_oversize(page,fake)
            edge_cases(page,fake)
            page.call('Network.clearBrowserCookies')
            page.open(390,844)
            state(page,'local')
            page.click('#whole')
            page.click('#agree')
            state(page,'ready')
            start_clip(page)
            time.sleep(.65)
            page.click('#done-signing')
            state(page,'result')
            check(page.js("uploads[0][0]==='video/mp4'"),'Recorder cannot use MP4')
            page.js("window.supportsFormat=MediaRecorder.isTypeSupported.bind(MediaRecorder); MediaRecorder.isTypeSupported=m=>m!=='video/mp4' && supportsFormat(m); void 0")
            start_clip(page)
            time.sleep(.7)
            page.click('#done-signing')
            state(page,'result')
            check(page.js("uploads[1][0]==='video/webm'"),'Missing WebM fallback')
            check([c for c in fake.calls if c['kind']=='post'][-1]['mime']=='video/webm','WebM rejected by gateway')
            print('MP4 and WebM fallback passed',flush=True)
        check(not any('iris-live' in path or path.startswith('/api/iris/live') for path in app.paths),'Real-time code or requests while it is off')
        private_link(fake,screens)


if __name__=='__main__':
    main()
