"""Two real offline Chrome pages, synthetic silent camera, local fake Sign-Speak.

Run from this directory with python -B tests/browser_live.py. This integration
test reuses the bundled fixtures. Use --baseline to compare the default page with
another copy of the app.
No credentials, remote ICE services, camera access or provider calls are needed.
"""
import argparse
import base64
from contextlib import contextmanager, redirect_stderr
import gzip
from http.client import HTTPSConnection
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
from unittest.mock import patch
import uuid

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
import agent
import browser
from browser import Chrome, check
from fake_iris import Fake, serving, local_signalling

SIZES=[(390,844),(1440,900)]
SCREENS=None
PROMPT='Check the words before you speak.'
LOW='Not sure about this one. Check every word.'
SLOW='Taking the slower route. About 30 seconds.'
READ='Reading your signs…'
READY="state()==='ready' && live()==='ready'"
PROBE="""
globalThis.q=s=>document.querySelector(s)
globalThis.value=()=>q('#words')?.value
globalThis.state=()=>q('.sentence-panel')?.dataset.state
globalThis.live=()=>q('.sentence-panel')?.dataset.live
globalThis.statusText=()=>q('#sentence-status')?.textContent
globalThis.telemetry={recorders:0,uploads:0,shownInterim:false,mikes:0,connections:0}
const telemetryRef=globalThis.telemetry
new MutationObserver(()=>{
  if(document.body?.innerText.includes('DO NOT SHOW INTERIM')||value()?.includes('DO NOT SHOW INTERIM'))
    telemetryRef.shownInterim=true
}).observe(document,{childList:true,subtree:true,characterData:true})
const record=MediaRecorder.prototype.start
MediaRecorder.prototype.start=function(...args){
  telemetryRef.recorders++
  telemetryRef.mikes+=this.stream.getAudioTracks().length
  const {width,height}=this.stream.getVideoTracks()[0].getSettings()
  telemetryRef.backup=[width,height,this.videoBitsPerSecond]
  return record.apply(this,args)
}
const applyAnswer=RTCPeerConnection.prototype.setRemoteDescription
RTCPeerConnection.prototype.setRemoteDescription=function(answer){
  if(answer.type==='answer'){
    telemetryRef.connections++
    telemetryRef.bitrate=answer.sdp.split('m=video')[1]?.includes('x-google-start-bitrate=2000')
    globalThis.appPC=this
  }
  return applyAnswer.apply(this,arguments)
}
const send=window.fetch
window.fetch=function(url,opts){
  if(opts?.body instanceof Blob)telemetryRef.uploads++
  return send.apply(this,arguments)
}
void 0
"""


@contextmanager
def chrome(server):
    binary=os.getenv('CHROME') or shutil.which('google-chrome') or shutil.which('chromium') or (
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    with tempfile.TemporaryDirectory() as profile, patch.object(browser,'PROBE',PROBE):
        origin='http://127.0.0.1:'+str(server.server_port)
        cmd=['/bin/sh','-c','exec 3<&0 4>&1 </dev/null >/dev/null; exec "$@"','chrome',binary,
             '--headless','--remote-debugging-pipe','--user-data-dir='+profile,'--no-first-run',
             '--no-default-browser-check','--disable-background-networking','--disable-component-update',
             '--disable-sync','--disable-gpu','--mute-audio','--use-fake-device-for-media-stream',
             '--allow-loopback-in-peer-connection','--disable-features=WebRtcHideLocalIpsWithMdns',
             '--autoplay-policy=user-gesture-required','--proxy-server=http://127.0.0.1:9',
             '--proxy-bypass-list=127.0.0.1','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','about:blank']
        with subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL) as proc:
            try:
                yield Chrome(proc,origin,None)
            finally:
                proc.terminate()


def save(name,data,size):
    SCREENS.mkdir(parents=True,exist_ok=True)
    path=SCREENS/(name+'.png')
    raw=base64.b64decode(data)
    check(struct.unpack('>II',raw[16:24])==size,'Screenshot size mismatch')
    check(not path.is_symlink() and not SCREENS.is_symlink(),'Invalid screenshot target')
    path.write_bytes(raw)


def shot(page,name):
    page.layout()
    page.js('scrollTo(0,0)')
    time.sleep(.2)
    save(f'{page.width}x{page.height}-{name}',page.call('Page.captureScreenshot',format='png')['data'],
         (page.width,page.height))


def wait_until(test,message,timeout=3):
    end=time.monotonic()+timeout
    while not test():
        if time.monotonic()>=end:
            raise AssertionError(message)
        time.sleep(.05)


class Bridge:
    """Bind only the two upstream methods. Peer SDP crosses the private pipe in memory."""
    def __init__(self,fake):
        self.fake=fake
        self.original=fake.gateway._http
        fake.gateway._http=self.mint_or_upload
        fake.gateway.call=self.call
        self.lock=threading.Lock()
        self.scenario='ok'
        self.marker=uuid.uuid4().hex
        self.leak=False
        self.mints=0
        self.offers=0
        self.hangups=[]
        self.paths=[]
        self.violations=[]

    def mint_or_upload(self,method,path,body,key,timeout):
        if path!='/realtime/client_secrets':
            return self.original(method,path,body,key,timeout)
        check(method=='POST' and json.loads(body)==dict(expires_after_seconds=60,
              session=dict(modalities=['slr'],slr=dict(model='iris.5.view',fps=15))),'Mint configuration')
        self.mints+=1
        return 200,dict(client_secret=dict(value=self.marker),ice_servers=[]),None

    def call(self,method,path,body,secret):
        with self.lock:
            if secret!=self.marker:
                self.violations.append('missing ephemeral authorization')
                raise AssertionError('Wrong authorization')
            if method=='POST':
                check(path=='/v1/realtime/calls','Unexpected call path')
                self.offers+=1
                offer=body.decode('utf-8')
                check(0<offer.index('m=audio')<offer.index('m=video'),'Audio must come first')
                check('a=candidate:' in offer,'No gathered ICE candidate')
                try:
                    result=self.peer.js('answer('+json.dumps(offer)+','+json.dumps(self.scenario)+')')
                except Exception:
                    self.violations.append('peer answer failed')
                    raise AssertionError('Peer could not accept the local offer') from None
                return 201,path+'/local_'+str(self.offers),result.encode()
            check(method=='DELETE' and path.startswith('/v1/realtime/calls/local_'),'Hang-up target')
            self.peer.js('hangup()')
            self.hangups.append(path)
            return 204,None,b''

    def inspect(self,raw):
        if self.marker.encode() in raw or b'client_secret' in raw:
            self.leak=True
            raise AssertionError('Credential material in a browser response')

    def observation(self):
        with self.lock:
            return self.peer.js('observation()')

    def measure(self):
        with self.lock:
            return self.peer.js('measureFrame()')

    def picture(self,index,width):
        with self.lock:
            data=self.peer.js('captureFrame('+str(index)+')')
        if data:
            save(f'{width}-received',data,(1440,412))

    def expect_closed(self):
        wait_until(lambda:len(self.hangups)==self.offers,'Missing DELETE for a negotiated call')
        check(len(set(self.hangups))==len(self.hangups),'Duplicate DELETE')


class Fixtures(agent.Handler):
    def dispatch(self):
        if self.client_address[0]!='127.0.0.1' or self.headers.get_all('Host')!=['127.0.0.1:'+str(self.server.server_port)]:
            return self.reply(403,{})
        self.server.bridge.paths.append(self.path)
        if self.path=='/peer':
            return self.reply(200,b'<video autoplay muted playsinline></video><script type="module" src="/peer.mjs"></script>','text/html')
        if self.path=='/peer.mjs':
            return self.reply(200,Path(__file__).with_name('peer.mjs').read_bytes(),'text/javascript')
        if self.path=='/camera.mjs':
            return self.reply(200,Path(__file__).with_name('virtual-camera.mjs').read_bytes(),'text/javascript')
        return super().dispatch()

    def send_header(self,key,value):
        self.server.bridge.inspect((key+str(value)).encode())
        super().send_header(key,value)

    def reply(self,code,value,kind='application/json',cache=False,vary=False,encoded=False):
        data=value if isinstance(value,bytes) else json.dumps(value).encode()
        self.server.bridge.inspect(gzip.decompress(data) if encoded else data)
        super().reply(code,value,kind,cache,vary,encoded)


def defaults(module,folder):
    class Trace(module.Handler):
        def dispatch(self):
            self.server.paths.append((self.command,self.path))
            return super().dispatch()
    app=module.Agent(('127.0.0.1',0),data_dir=folder)
    app.RequestHandlerClass=Trace
    snapshots=[]
    with serving(app), chrome(app) as page:
        for size in SIZES:
            app.paths=[]
            page.open(*size)
            page.wait("['/api/health','/api/memory'].every(p=>performance.getEntriesByType('resource').some(r=>r.name.endsWith(p)))")
            page.js("q('#privacy-info').open=true")
            page.layout()
            check(not any('iris' in p for _,p in app.paths),'Unexpected IRIS request when disabled')
            check(page.js("!q('#whole') && !/Sign-Speak|IRIS/.test(document.body.innerText)"),'IRIS shown when disabled')
            geometry=page.js("""['#input','.paper','#poster','#words','#speak','#privacy-info'].map(s=>{
              const {x,y,width,height}=q(s).getBoundingClientRect()
              return [x,y,width,height]
            })""")
            snapshots.append((page.js('document.body.innerText'),geometry,sorted(app.paths)))
        if module is agent:
            check(page.js("fetch('/api/health').then(r=>r.json()).then(r=>r.iris===false)"),'Wrong health flag')
            check(page.js("Promise.all(['/iris-live.mjs','/iris.mjs','/iris.css','/api/iris/live'].map(p=>fetch(p,{method:p.startsWith('/api/')?'POST':'GET'}).then(r=>r.status))).then(s=>s.every(x=>x===404))"),'Dormant route or asset exposed')
    return snapshots


def check_defaults(folder,baseline):
    current=defaults(agent,folder/'off')
    print('No gateway: no sentence mode, wording or requests',[len(s[2]) for s in current],flush=True)
    if not baseline:return
    spec=importlib.util.spec_from_file_location('other_agent',baseline.resolve()/'agent.py')
    other=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(other)
    check(current==defaults(other,folder/'baseline'),'Default text, layout or requests differ from the baseline')
    print('Default text, layout, request paths and counts match the baseline',flush=True)


def enter(page,b,size,scenario,screens=False,camera=(640,480)):
    b.scenario=scenario
    counts=b.mints,b.offers
    page.call('Network.clearBrowserCookies')
    page.open(*size)
    page.wait("state()==='local'")
    page.js('window.measureCamera=true;window.fakeCameraSize='+json.dumps(camera))
    if screens:shot(page,'01-modes')
    page.type('#words','Good news!')
    page.click('#whole')
    page.wait("state()==='consent'")
    check(page.js("!telemetry.recorders && !telemetry.connections && !q('.sentence-panel video').srcObject"),'Camera before consent')
    if screens:shot(page,'02-consent')
    check(counts==(b.mints,b.offers),'Call before consent')
    page.click('#agree')
    page.wait("state()==='ready'")
    wait_until(lambda:b.offers>counts[1] and 'session.waiting' in b.observation().get('sent',[]),
               'No waiting-room event on local channel',6)
    if scenario!='queue':
        page.wait("live()==='warming' || live()==='ready'")
        if screens:
            page.js('window.testWidth=.04')
            page.wait("!q('#distance-hint').hidden && !q('#start-signing').disabled")
            check(page.js("q('#live-area').hidden && statusText()==='Keep your face and hands in view.'"),'A recorded clip keeps the full picture')
            shot(page,'03-warming')
            # Upright, 86 px in the native clip become 65 px once live is ready.
            page.js('window.testWidth=.12')
            page.wait("live()==='warming' && q('#distance-hint').hidden")
        page.wait(READY,9)
        if screens:
            page.wait("q('#distance-hint').hidden==="+json.dumps(camera[0]>camera[1]))
            page.js('window.testWidth=.18')
            page.wait("q('#distance-hint').hidden")
    check((b.mints,b.offers)==(counts[0]+1,counts[1]+1),'Wrong session count')


def assert_frame(b,expected):
    obs=b.observation()
    runs=obs['frames']
    check((obs['width'],obs['height'])==(960,720),'Unexpected peer resolution')
    if 'camera' in expected:
        check(obs['sizes']==['960x720'],f"Decoded camera sizes {obs['sizes']}")
    check([r['kind'] for r in runs]==expected and min(r['count'] for r in runs)>=4,
          f'Decoded remote frame runs differ: {runs}')
    return obs


def check_distance(page,active_width):
    # The camera reports face width as a fraction of its whole image.
    page.js(f'window.testWidth=74/{active_width}')
    page.wait("!q('#distance-hint').hidden && q('#distance-hint').textContent==='Move a little closer.'")
    page.js(f'window.testWidth=78/{active_width}')
    time.sleep(.15)
    check(page.js("!q('#distance-hint').hidden"),'The hint blinks at its limit')
    page.js(f'window.testWidth=81/{active_width}')
    page.wait("q('#distance-hint').hidden")


def shown_area(page):
    """The bright part of the mirrored preview, in camera pixels."""
    return page.js("""(()=>{
      const v=q('.sentence-panel video'), a=q('#live-area'), w=v.videoWidth, h=v.videoHeight
      if(a.hidden)return [0,0,w,h]
      const [left,top,width,height]=['left','top','width','height'].map(k=>parseFloat(a.style[k])/100)
      return [(1-left-width)*w,top*h,width*w,height*h]
    })()""")


def check_preview(page,camera,area):
    # The preview shows the whole camera picture and marks what is sent.
    page.wait('q(".sentence-panel video").videoWidth==='+str(camera[0]))
    page.wait("statusText()==='Keep your face and hands in "+("the bright area" if area[2:]!=camera else 'view')+".'")
    got=shown_area(page)
    check(all(abs(a-b)<=1 for a,b in zip(got,area)),f'{camera} bright area {got}, expected {area}')
    box=page.js("(()=>{const r=q('.sentence-panel video').getBoundingClientRect();return [r.width,r.height]})()")
    check(abs(box[0]/box[1]-camera[0]/camera[1])<.01,f'Preview cuts the camera picture: {box}')
    check(page.js("q('#start-signing').getBoundingClientRect().bottom<=innerHeight"),'Start signing is below the first screen')


def check_geometry(b,camera,area,content):
    frame=b.measure()
    scale=content[2]/area[2]
    diameter=min(camera)/8*scale
    disc=[content[0]+(.25*camera[0]-area[0])*scale,content[1]+(.25*camera[1]-area[1])*scale,diameter,diameter]
    # Allow a couple of pixels for odd-sized padding and chroma subsampling.
    for key,expected in [('content',content),('disc',disc)]:
        check(all(abs(a-e)<=3 for a,e in zip(frame[key],expected)),
              f'{camera} decoded {key}: {frame[key]}, expected {expected}')
    print(camera,'decoded at 960x720, content',frame['content'],'round marker',frame['disc'],flush=True)


def sentences(page,b,size):
    start=b.mints,b.offers,b.fake.count('post')
    # Exercise a change of camera dimensions on a single negotiated call.
    # Camera, the part of it that is sent, and where that part lands.
    wide=([1280,720],[160,0,960,720],[0,0,960,720])
    sources=([([720,1280],[0,160,720,960],[210,0,540,720]),wide] if size[0]<600 else
             [wide,([640,480],[0,0,640,480],[0,0,960,720])])
    enter(page,b,size,'ok',True,sources[0][0])
    shot(page,'04-ready')
    check(page.js("""(()=>{
      const senders=appPC.getSenders()
      const video=senders.find(s=>s.track?.kind==='video')
      const p=video.getParameters()
      return telemetry.bitrate && video.track.contentHint==='motion' &&
        p.encodings[0].maxBitrate===3500000 && p.degradationPreference==='maintain-resolution' &&
        !senders.some(s=>s.track?.kind==='audio')
    })()"""),'Video bitrate, resolution or audio settings')
    check(not page.js('telemetry.recorders'),'Recorded during warmup')
    sequence=['pattern']
    assert_frame(b,sequence)
    b.picture(0,page.width)
    expected='Good news!'
    for i,sentence in enumerate(('I can meet you at noon.','Let’s take the train.')):
        camera,area,content=sources[i]
        if i:
            page.js('window.fakeCameraSize='+json.dumps(camera))
            page.click('#next-sentence')
            page.wait(READY)
        check_preview(page,camera,area)
        check_distance(page,camera[0]*content[2]/area[2])
        moves=camera[0]>area[2]
        if moves:
            # Small movements are ignored. Then the area follows the face.
            page.js('window.testFace=[.53,.35]')
            time.sleep(.2)
            check_preview(page,camera,area)
            page.js('window.testFace=[.55,.35]')
            area=[224,*area[1:]]
            page.wait("parseFloat(q('#live-area').style.left)<8")
            check_preview(page,camera,area)
        page.click('#start-signing')
        page.wait("state()==='recording'")
        # Read painted geometry, not just the intended CSS values. A pending
        # pre-start transition must no longer move the bright area.
        painted=page.js("""(()=>{
          const v=q('.sentence-panel video'), a=q('#live-area')
          const frame=v.getBoundingClientRect(), box=a.getBoundingClientRect()
          const sx=v.videoWidth/frame.width, sy=v.videoHeight/frame.height
          return a.hidden ? [0,0,v.videoWidth,v.videoHeight] :
            [(frame.right-box.right)*sx,(box.top-frame.top)*sy,box.width*sx,box.height*sy]
        })()""")
        check(all(abs(x-y)<=1 for x,y in zip(painted,area)),f'Preview still moving at Start: {painted}')
        if moves:page.js('window.testFace=[.2,.35]')
        time.sleep(1.2)
        sequence.append('camera')
        obs=assert_frame(b,sequence)
        check_geometry(b,camera,area,content)
        check(all(abs(x-y)<=1 for x,y in zip(shown_area(page),area)),'The picture moved during a sentence')
        page.js('window.testFace=[.5,.35]')
        check(page.js('telemetry.backup')==[*camera,2500000],'Backup dimensions or bitrate changed')
        check(obs['sent'][-1]=='slr.transcript.delta','No intermediate transcript')
        check(page.js('statusText()')==READ and page.js('value()')==expected,'Displayed partial transcript')
        if not i:
            b.picture(1,page.width)
            shot(page,'05-signing')
        page.click('#done-signing')
        page.wait("state()==='waiting'")
        check(page.js('statusText()')==READ,'Unexpected waiting text')
        if not i:shot(page,'06-reading')
        page.wait("state()==='result'")
        sequence.append('pattern')
        obs=assert_frame(b,sequence)
        if not i:b.picture(2,page.width)
        expected+=' '+sentence
        check(page.js('value()')==expected,'Incorrect insertion or second sentence')
        check(page.js('statusText()')==(LOW if i else PROMPT),'Confidence warning mismatch')
        shot(page,'08-low' if i else '07-result')
    turn=['slr.started','slr.transcript.delta','slr.stopped','slr.transcript.done','usage.update']
    check(obs['sent']==['session.created','session.waiting','session.admitted']+turn*2,'Missing peer events')
    check(obs['label']=='sign-speak-events' and not obs['invalid'] and
          obs['received']==['slr.start','slr.stop']*2,'Invalid control events')
    check(page.js("""!telemetry.shownInterim && telemetry.recorders===2 && telemetry.connections===1
                    && !telemetry.mikes && !telemetry.uploads"""),'Leaked interim result, microphone, upload or reconnect')
    check((b.mints,b.offers,b.fake.count('post'))==(start[0]+1,start[1]+1,start[2]),'Duplicate call or upload')
    page.click('#one-sign')
    b.expect_closed()
    print(size,'two sentences, one call, zero uploads, remote frame runs',obs['frames'],flush=True)


def fallback(page,b,mode,size):
    enter(page,b,size,mode)
    count=b.fake.count('post')
    page.click('#start-signing')
    page.wait("state()==='recording'")
    time.sleep(1)
    if mode in ('disconnect','fatal'):
        check(page.js("live()==='unavailable'"),'Peer was not interrupted during recording')
    page.click('#done-signing')
    stopped=time.monotonic()
    page.wait('statusText()==='+json.dumps(SLOW),13)
    elapsed=time.monotonic()-stopped
    if mode=='timeout':check(9.8<elapsed<12,'Final wait was not ten seconds')
    if mode=='queue':shot(page,'09-fallback')
    page.wait("state()==='result'")
    check(page.js('statusText()')==LOW,'Backup confidence ignored')
    check(page.js('value()')=='Good news! '+b.fake.text,'Slow route lost or duplicated words')
    check(page.js('telemetry.recorders===1 && telemetry.uploads===1 && !telemetry.shownInterim'),
          'Unexpected re-recording, repeated upload or visible interim transcript')
    check(b.fake.count('post')==count+1,'Wrong backup submission count')
    b.expect_closed()
    runs=b.observation()['frames']
    check(all(r['kind'] in ('pattern','camera') for r in runs),f'Unidentified frame during {mode}: {runs}')
    if mode=='queue':
        check(all(r['kind']=='pattern' for r in runs),'Camera escaped the waiting room')
    print(mode,'one backup, preserved words, slow notice after',round(elapsed,2),'s',flush=True)


def run(app,b,quick):
    with serving(app),chrome(app) as peer:
        b.peer=peer
        peer.call('Page.navigate',url=peer.origin+'/peer')
        peer.wait('window.answer')
        with chrome(app) as page:
            for size in SIZES:
                sentences(page,b,size)
            if quick:return
            for size in SIZES:
                fallback(page,b,'queue',size)
            for mode in ('disconnect','empty','fatal','timeout'):
                fallback(page,b,mode,SIZES[0])
            enter(page,b,SIZES[0],'queue')
            page.call('Page.close')
            b.expect_closed()
            print('Tab close sent DELETE',flush=True)
        with chrome(app) as page:
            enter(page,b,SIZES[1],'queue')
            app.shutdown()
            app.server_close()
            b.expect_closed()
            print('Server shutdown sent DELETE with the tab open',flush=True)


def main():
    global SCREENS
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--quick',action='store_true',help='Run both two-sentence scenarios only')
    cli.add_argument('--screens',type=Path,help='Keep screenshots in this directory outside the project')
    cli.add_argument('--baseline',type=Path,help='Another copy of the app to compare the default page with')
    args=cli.parse_args()
    if args.screens and args.screens.resolve().is_relative_to(ROOT):
        cli.error('Choose a screenshot directory outside the project')
    with tempfile.TemporaryDirectory() as tmp, patch.object(HTTPSConnection,'connect',
            side_effect=AssertionError('Blocked external TLS')) as blocked, serving(Fake()) as fake:
        folder=Path(tmp)
        SCREENS=args.screens or folder/'screens'
        if not args.quick:check_defaults(folder,args.baseline)
        fake.delay=.9
        bridge=Bridge(fake)
        app=agent.Agent(('127.0.0.1',0),data_dir=folder/'enabled',iris_gateway=fake.gateway,iris_live=True,iris_public=True)
        app.bridge=bridge
        app.RequestHandlerClass=Fixtures
        logs=io.StringIO()
        with local_signalling(fake), redirect_stderr(logs):
            run(app,bridge,args.quick)
        blocked.assert_not_called()
        bridge.inspect(logs.getvalue().encode())
        check(not bridge.violations and not bridge.leak,'Signalling privacy violation')
        check('a=ice-' not in logs.getvalue(),'SDP in logs')
        print('All responses and headers clean. No TLS attempts. DELETE count',len(bridge.hangups))


if __name__=='__main__':
    main()
