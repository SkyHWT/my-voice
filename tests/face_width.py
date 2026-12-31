"""Offline Chrome + Holistic framing check on one verified MP4 or the four comparison clips."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import statistics
import subprocess
import tempfile
import threading

from browser import Chrome, agent, check

OLD_SHA = 'a19f764d45661e31d0068df1029c27b46dcab77c1bc284f141ff2180a40e4a57'
# Verified 1280x720 sources at 60 fps. Measure only local camera geometry.
CLIPS = [
    (363,681,'7bafb23324a6ba06e1619eba03f284254d9fdf714fe9d5f64946b3d6af0a56ea'),
    (161,519,'623dd718f5caf3f211a8775366c5738353032f8172ecf9dfb294ff9f9cc48157'),
    (393,564,'c51abc666c218238e860d5a289bdfe94b0cfdb4e66c95bf5f5d980920df430cb'),
    (576,522,'38fd877165dec90876dcc81f597228f2950d294a83ee0bbe9f039515fe2632bb'),
]


class Offline(agent.Handler):
    def dispatch(self):
        if (self.client_address[0] != '127.0.0.1' or self.command != 'GET'
                or self.headers.get_all('Host',[]) != ['127.0.0.1:'+str(self.server.server_port)]):
            return self.reply(403,{})
        if self.path=='/':
            return self.reply(200,b'<!doctype html><title>Framing check</title>','text/html')
        if self.path in ('/iris.mjs','/iris-live.mjs'):
            return self.reply(200,(agent.STATIC/self.path[1:]).read_bytes(),'text/javascript')
        return super().dispatch()


PROBE = """
(async()=>{
  const {createFrameReader,createDetector}=await import('/camera.mjs')
  const {tooFar}=await import('/iris.mjs')
  for(const width of [640,960,1280]) {
    if(!tooFar(74.9/width,width)||tooFar(75.1/width,width)||tooFar(null,width))
      throw Error('Incorrect 75 px face width boundary')
  }
  const video=document.createElement('video')
  video.muted=true
  const once=event=>new Promise((ok,no)=>{
    video.addEventListener(event,ok,{once:true})
    video.onerror=()=>no(Error('Could not decode the local sample'))
  })
  const ready=once('loadeddata')
  const bytes=Uint8Array.from(atob('DATA'),c=>c.charCodeAt(0))
  const url=URL.createObjectURL(new Blob([bytes],{type:'video/mp4'}))
  video.src=url
  await ready
  if(video.videoWidth!==1280||video.videoHeight!==720)throw Error('Wrong source dimensions')
  const canvas=document.createElement('canvas')
  canvas.width=640
  canvas.height=480
  const ctx=canvas.getContext('2d',{alpha:false})
  const read=createFrameReader()
  const detector=await createDetector()
  window.readWidths=async times=>{
    const group=[]
    for(const ms of times){
      const sought=once('seeked')
      video.currentTime=ms/1000
      await sought
      ctx.fillRect(0,0,640,480)
      if(FIT)ctx.drawImage(video,0,60,640,360)
      else ctx.drawImage(video,160,0,960,720,0,0,640,480) // Center 4:3 crop.
      const detection=detector.detectForVideo(canvas,ms)
      const frame=read(detection,ms,4/3)
      const xs=detection.faceLandmarks?.[0]?.slice(0,468).map(p=>p.x)
      const mesh=xs?Math.max(...xs)-Math.min(...xs):null
      // Existing framing estimate adds 10% of mesh width on either side.
      const estimate=frame.face?.width ?? null
      if(mesh===null?estimate!==null:Math.abs(estimate-1.2*mesh)>1e-6)
        throw Error('Unexpected face box calibration')
      group.push([estimate,tooFar(estimate,canvas.width),mesh])
    }
    return group
  }
  window.finishWidths=()=>{
    detector.close()
    URL.revokeObjectURL(url)
    delete window.readWidths
    delete window.finishWidths
  }
})()
"""


def sample(page,clip,digest,times,fit=False):
    data=clip.read_bytes()
    check(hashlib.sha256(data).hexdigest()==digest,'Expected verified sample '+clip.name)
    page.js(PROBE.replace('FIT',json.dumps(fit)).replace('DATA',base64.b64encode(data).decode()))
    group=[]
    try:
        # Keep individual Chrome calls short while retaining the same tracker.
        for i in range(0,len(times),24):
            group.extend(page.js('readWidths('+json.dumps(times[i:i+24])+')'))
    finally:
        page.js('finishWidths()')
    check(len(group)==len(times),'Missing sampled frames')
    check(all(hint==(width is not None and 0<width*640<75) for width,hint,_ in group),
          'Framing hint diverges from 75 px or treats a missing face as too small')
    return group


def summarize(label,group):
    widths=[w*640 for w,_,_ in group if w is not None]
    spans=[span*640 for _,_,span in group if span is not None]
    n=sum(hint for _,hint,_ in group)
    check(len(widths)>=25,'Too few valid detections')
    median=statistics.median(widths)
    print(f'{label}: {len(widths)}/{len(group)} detected, mesh median {statistics.median(spans):.2f} px, '
          f'box median {median:.2f} px, range {min(widths):.2f}–{max(widths):.2f} px, '
          f'{n} closer prompts',flush=True)
    return median


def compare(page,folder):
    for number,count,digest in CLIPS:
        clip=folder/f'devtest_{number}_0.mp4'
        # Every other input frame (30 fps), seeking slightly inside each frame.
        times=[(i+.25)*1000/60 for i in range(0,count,2)]
        group=sample(page,clip,digest,times)
        median=summarize(clip.stem,group)
        early=[width*640 for width,_,_ in group[:30] if width is not None]
        if early:
            print(f'  first second: {len(early)}/30 detected, box median {statistics.median(early):.2f} px',flush=True)
        if number in (363,161):
            check(median<75,'A small face should trigger the framing hint')
        if number==576:
            check(median>=80,'The larger reference face should clear the hint')


def verify_original(page,clip):
    times=list(range(100,7200,250))
    rows=[sample(page,clip,OLD_SHA,times,fit) for fit in (True,False)]
    for size,group in zip(('fit','fill'),rows):
        summarize(size,group)
    pairs=[(small,large) for small,large in zip(*rows) if small[0] is not None and large[0] is not None]
    check(len(pairs)>=25 and all(small[1] for small,_ in pairs),'The smaller scale of the original sample gets no hint')
    check(all(abs(b[0]/a[0]-4/3)<.12 for a,b in pairs),'Cutting the sides should enlarge the face by a third')
    print(f'{len(pairs)} matched timestamps: the face is a third wider without black bars')


def verify(clip):
    chrome = os.getenv('CHROME') or shutil.which('google-chrome') or shutil.which('chromium') or (
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    with tempfile.TemporaryDirectory() as temp, agent.Agent(('127.0.0.1',0),data_dir=temp) as server:
        server.RequestHandlerClass=Offline
        thread=threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        origin='http://127.0.0.1:'+str(server.server_port)
        cmd=['/bin/sh','-c','exec 3<&0 4>&1 </dev/null >/dev/null; exec "$@"','chrome',chrome,
             '--headless','--remote-debugging-pipe','--user-data-dir='+str(Path(temp)/'chrome'),
             '--no-first-run','--no-default-browser-check','--disable-background-networking',
             '--disable-component-update','--disable-sync','--mute-audio','--disable-gpu',
             '--use-angle=swiftshader','--enable-unsafe-swiftshader','--use-fake-device-for-media-stream',
             '--proxy-server=http://127.0.0.1:9','--proxy-bypass-list=127.0.0.1',
             '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','about:blank']
        try:
            with subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL) as proc:
                try:
                    page=Chrome(proc,origin,None)
                    page.call('Page.navigate',url=origin+'/')
                    page.wait("document.title==='Framing check' && document.readyState==='complete'")
                    if clip.is_dir():
                        compare(page,clip)
                    else:
                        verify_original(page,clip)
                finally:
                    proc.terminate()
        finally:
            server.shutdown()
            thread.join()


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('clip',type=Path,help='Local eval100/data directory or devtest_394_0.mp4')
    verify(parser.parse_args().clip)
