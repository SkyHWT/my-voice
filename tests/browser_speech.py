"""Muted Chrome, synthetic landmarks, loopback-only fake speech and device voices."""
import argparse
import base64
import io
import math
from pathlib import Path
import struct
import tempfile
import time
from unittest.mock import patch
import wave

from browser_upload import ROOT, agent, session, check
from browser import Chrome, LocalOnly

CAMERA = b"""
import {createFrameReader} from './camera.mjs?production'
export async function openCamera(video,frame,fail,signal,options) {
  if(!options?.speech)throw Error('Not a speech camera')
  const read=createFrameReader(options)
  const points=(n,y)=>Array.from({length:n},()=>({x:.5,y,z:0,visibility:1}))
  const pose=points(33,.6)
  pose[11].x=.4
  pose[12].x=.6
  let t=0
  window.feed=(count,y,smile=0)=>{
    const result={poseLandmarks:[pose],leftHandLandmarks:y==null ? [] : [points(21,y)],
      faceLandmarks:[points(478,.3)],faceBlendshapes:[{categories:[
        {categoryName:'mouthSmileLeft',score:smile},{categoryName:'mouthSmileRight',score:smile}
      ]}]}
    for(let i=0;i<count && !signal.aborted;i++,t+=50)frame(read(result,t,4/3))
  }
  const stop=()=>{window.feed=null}
  signal.addEventListener('abort',stop,{once:true})
  return {stop}
}
"""

PROBE = """
window.spoken=[]
window.SpeechSynthesisUtterance=class {constructor(text){this.text=text}}
Object.defineProperty(window,'speechSynthesis',{value:{
  getVoices:()=>[{lang:'en-US',localService:true}],cancel(){},
  speak(u){spoken.push(u.text);setTimeout(()=>u.onend(),80)}
}})
window.requests=()=>trace.filter(([path])=>path==='/api/speak').map(([,body])=>body)
window.plays=()=>trace.filter(([path])=>path==='play').length
window.line=()=>q('#speech-position').textContent
window.audioCount=()=>plays()+spoken.length
window.statusLine=()=>q('#speech-status').textContent
"""

class Handler(LocalOnly):
    def dispatch(self):
        if self.path=='/camera.mjs':
            return self.reply(200,CAMERA,'text/javascript')
        return super().dispatch()

def signal():
    # A rising test signal, just long enough to interrupt playback.
    output=io.BytesIO()
    with wave.open(output,'wb') as f:
        f.setparams((1,2,16000,0,'NONE',''))
        for i in range(9600):
            t=i/16000
            f.writeframesraw(struct.pack('<h',int(2800*math.sin(2*math.pi*(140*t+75*t*t)))))
    return output.getvalue()

def key(page,name):
    for kind in ('keyDown','keyUp'):
        page.call('Input.dispatchKeyEvent',type=kind,key=name,code='Space' if name==' ' else name)

def capture(page,name):
    page.layout()
    page.js("q('#speech').scrollTop=0")
    page.js("new Promise(requestAnimationFrame)")
    if page.touch:
        time.sleep(.22)  # Let Chrome remove the tap highlight on the previous view.
    check(page.js("""q('#speech').scrollWidth<=q('#speech').clientWidth &&
      [...q('#speech').querySelectorAll('button,select,textarea')].every(el=>{
        const r=el.getBoundingClientRect()
        if(!r.width || r.top<0 || r.bottom>innerHeight)return true
        const list=el.closest('#speech-list')?.getBoundingClientRect()
        if(list && (r.top<list.top || r.bottom>list.bottom))return true
        return r.left>=0 && r.right<=innerWidth &&
          el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))
      })"""),'Obstructed speech controls or horizontal overflow')
    raw=page.call('Page.captureScreenshot',format='png')['data']
    (page.screens/f'{page.width}x{page.height}-{name}.png').write_bytes(base64.b64decode(raw))

def new(page,text,n):
    page.type('#speech-text',text)
    page.click('#speech-split')
    check(page.js("q('#speech-list').childElementCount")==n,'Incorrect line count')
    check(page.js("[...q('#speech-list').children].every(row=>row.querySelector('select').value==='calm')"),'Tone default')

def clear(page):
    page.click('#speech-edit')
    page.click('#speech-delete')
    page.click('#speech-erase')
    check(page.js("!q('#speech-text').value && !q('#speech-list').children.length && !localStorage.getItem('my-voice-speech-1')"),
          'Delete kept draft text')

def one(page,size):
    page.open(*size)
    page.wait('window.voiceReady')
    page.click('#give-speech')
    capture(page,'speech-write')
    new(page,'To my sister and her new family!',1)
    check(page.js("!trace.length && !spoken.length"),'Sent the draft before Get ready')
    page.click('#speech-start')
    page.wait("q('#speech-graph svg path')")
    check(page.js("!window.feed && !audioCount() && requests().length===1 && q('#speech-next').hidden"),'Not a silent preparation')
    page.click('#speech-say')
    page.wait("statusLine().includes('Speech complete')")
    time.sleep(.38)
    check(page.js('plays()===1 && !spoken.length && requests().length===1'),'Did not reuse prepared audio')
    clear(page)
    page.click('#speech-close')

def twelve(page,size):
    lines=['Welcome, everyone!','My little sister always had a plan.','I was usually the last to hear it.',
           'Today we are all in on the secret.','Look at this room!','It is full of people who love you.',
           'We have watched you grow together.','You have made space for each other.',
           'You still make each other laugh.','Keep doing that.','Please raise a glass.','To the two of you!']
    page.click('#give-speech')
    new(page,' '.join(lines),12)
    page.type('#speech-list textarea','Thank you all for coming tonight.')
    page.js("""const tone=q('#speech-list select'); tone.value='playful';tone.dispatchEvent(new Event('change'))""")
    page.click('#speech-add')
    page.type('#speech-list .speech-row:last-child textarea','Removed.')
    page.click('#speech-list .speech-row:last-child button')
    page.open(*size)
    page.wait('window.voiceReady')
    page.click('#give-speech')
    capture(page,'speech-lines')
    check(page.js("""q('#speech-list').children.length===12 &&
      q('#speech-list textarea').value==='Thank you all for coming tonight.' &&
      q('#speech-list select').value==='playful' && !trace.length"""),'Edited draft did not survive reload')
    page.click('#speech-start')
    page.wait("requests().length===3 && q('#speech-graph svg path')")
    capture(page,'speech-ready')
    check(page.js("""!audioCount() && q('#speech-hands').getAttribute('aria-checked')==='false' &&
      q('#speech-next span').textContent==='My little sister always had a plan.'"""),'Unexpected speech or camera')
    page.click('#speech-say')
    page.js("q('#speech-say').click()")
    page.wait('plays()===1')
    key(page,'ArrowRight')
    page.wait("line()==='Line 2 of 12'")
    time.sleep(.32)
    check(page.js("plays()===1 && requests().length===4"),'Second tap queued or refetched speech')
    key(page,' ')
    page.wait('plays()===2')
    key(page,'Escape')
    page.wait("statusLine()==='Stopped.'")
    time.sleep(.7)
    check(page.js("line()==='Line 2 of 12' && plays()===2 && !spoken.length && q('#speech').open"),'Esc moved on or retried')
    key(page,'ArrowLeft')
    page.wait("line()==='Line 1 of 12' && q('#speech-graph svg path')")
    check(page.js('plays()===2'),'Going back spoke')
    page.call('Input.dispatchKeyEvent',type='keyDown',key='Enter',code='Enter',autoRepeat=True)
    check(page.js("!q('#speech-say').disabled"),'Held Enter triggered a line')
    page.click('#speech-hands')
    page.wait('window.feed')
    page.js("""feed(25,null,.95); for(let i=0;i<8;i++){feed(5,.45);feed(3,.87)}; feed(14,.87)""")
    check(page.js('plays()===2 && !spoken.length'),'Missing hands or jitter triggered speech')
    page.js('feed(9,.45,.95)')
    page.wait("plays()===3 && !q('#speech-strong').hidden")
    capture(page,'speech-hands')
    check(page.js("requests().some(r=>r.strength===100 && r.tone==='playful' && r.text===q('#speech-current').textContent)"),
          'Expression changed the chosen tone or missed the strength')
    page.wait("line()==='Line 2 of 12'")
    page.wait("q('#speech-strong').hidden && q('#speech-graph strong')?.textContent==='Line 2 · Calm'")
    page.js("feed(35,.45);feed(9,.87);feed(20,.45)") # 450 ms until the hand is up again
    time.sleep(.35)
    check(page.js("plays()===3 && line()==='Line 2 of 12'"),'A held hand or short release repeated')
    page.js("feed(14,.87);feed(9,.45)")
    page.wait("plays()===4 && q('#speech-strong').hidden")
    page.wait("line()==='Line 3 of 12'")
    page.click('#speech-hands')
    check(page.js("!window.feed && requests().filter(r=>r.strength).length===1"),'Camera stayed on or boost persisted')
    time.sleep(.2)
    # Lose the network after two lines. Consume cached audio before device fallback.
    def network(offline):
        page.call('Network.emulateNetworkConditions',offline=offline,latency=0,downloadThroughput=-1,uploadThroughput=-1)
    network(True)
    try:
        count=page.js('requests().length')
        for i in (3,4,5,6):
            key(page,'ArrowRight')
            page.wait(f"line()==='Line {i+1} of 12'")
            if i<5:
                page.wait("q('#speech-graph svg path')")
        check(page.js("spoken.length===1 && spoken[0]==='It is full of people who love you.' && plays()===7 && requests().length")==count,
              'Offline playback skipped the cache, retried, or missed device fallback')
        capture(page,'speech-offline')
    finally:
        network(False)
    for i in range(7,13):
        time.sleep(.32)
        key(page,' ')
        page.wait(f"line()==='Line {i+1} of 12'" if i<12 else "statusLine().includes('Speech complete')")
    check(page.js("audioCount()===14 && requests().length<=24 && !window.feed"),'Not exactly 12 lines plus two attempts')
    clear(page)
    page.click('#speech-close')
    print(f'{size[0]}x{size[1]} passed 1 and 12 lines, editing, reloading, deletion, silent preview, curves, double tap, arrows, Space, Esc, hands and mid-speech disconnect',flush=True)

def longest(page,size,available):
    available.return_value=False
    page.call('Page.addScriptToEvaluateOnNewDocument',source="""
      Object.defineProperty(window,'localStorage',{get(){throw new DOMException('Blocked','SecurityError')}})
    """)
    page.open(*size)
    page.wait('window.voiceReady===false')
    page.click('#give-speech')
    new(page,'love '*600,13)
    check(page.js("""q('#speech-place').textContent.includes('This page only') &&
      Array.from(q('#speech-list').querySelectorAll('textarea'),el=>el.value).join(' ')==='love '.repeat(600).trim()
      && [...q('#speech-list').querySelectorAll('textarea')].every(el=>el.value.length<=240)"""),'Lost text at the maximum length')
    page.click('#speech-start')
    capture(page,'speech-long')
    page.click('#speech-say')
    page.wait("line()==='Line 2 of 13'")
    check(page.js("spoken.length===1 && !requests().length && !plays()"),'Device-only fallback')
    for i in range(2,14):
        time.sleep(.32)
        key(page,'ArrowRight')
        page.wait(f"line()==='Line {i+1} of 13'" if i<13 else "statusLine().includes('Speech complete')")
    check(page.js("spoken.join(' ')==='love '.repeat(600).trim() && !requests().length"),'Device lost part of the speech')
    page.click('#speech-close')
    page.click('#give-speech')
    check(page.js("q('#speech-list').children.length===13"),'Closing lost the in-memory draft')
    print(f'{size[0]}x{size[1]} passed 3,000 characters with storage blocked and voice service unavailable',flush=True)

def quota(page,size):
    # Two independent pages on the same origin, no network or sound in this check.
    page.call('Network.clearBrowserCookies')
    other=Chrome(page.process,page.origin,None)
    other.open(*size)
    for tab in (page,other):
        tab.js("""window.budget=import('./voice-quota.mjs').then(m=>m.reserveVoice)
          window.tryBatch=async (n,bg)=>{const reserve=await budget, signal=new AbortController().signal
          return (await Promise.all(Array.from({length:n},()=>reserve(bg,signal)))).filter(Boolean).length}
          void 0""")
    page.js('window.first=tryBatch(24,true);void 0')
    other.js('window.second=tryBatch(24,true);void 0')
    warm=page.js('first')+other.js('second')
    taps=page.js('tryBatch(12,false)')+other.js('tryBatch(12,false)')
    check(warm==18 and taps==6,'Tabs did not share the six reserved slots')
    print('Two tabs shared the reserve and neither could exceed the rolling limit.',flush=True)

if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--screens',type=Path)
    args=cli.parse_args()
    if args.screens:
        if args.screens.resolve().is_relative_to(ROOT):
            cli.error('Save screenshots outside the app.')
        args.screens.mkdir(parents=True,exist_ok=True)
    wav=signal()
    for size in [(390,844),(1440,900)]:
        with tempfile.TemporaryDirectory() as folder, patch.object(agent,'can_speak',return_value=True) as available, patch.object(
                agent.voice,'synthesize',return_value=wav):
            server=agent.Agent(('127.0.0.1',0),data_dir=folder)
            server.RequestHandlerClass=Handler
            with session(server,args.screens) as p:
                p.call('Page.addScriptToEvaluateOnNewDocument',source=PROBE)
                one(p,size)
                twelve(p,size)
                longest(p,size,available)
                quota(p,size)
