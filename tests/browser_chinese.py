"""Local Chrome only. Fake the device voice list and record each utterance."""
import argparse
import base64
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from browser_upload import ROOT, agent, session, check
from browser import LocalOnly

VOICES = """
window.said=[]
window.localChinese=true
window.SpeechSynthesisUtterance=class {constructor(text){this.text=text}}
const voices=new EventTarget()
Object.assign(voices,{
  cancel(){},
  getVoices:()=>[{lang:'zh-CN',localService:false},{lang:'en-US',localService:true},
    ...(localChinese ? [{lang:'zh-TW',localService:true},{lang:'zh-CN',localService:true}] : [])],
  speak(u){said.push([u.text,u.lang,u.voice.localService,u.rate,u.pitch]);setTimeout(()=>u.onend(),35)}
})
Object.defineProperty(window,'speechSynthesis',{value:voices})
"""

def capture(page,name):
    page.layout()
    page.js("q('.paper').scrollIntoView({block:'start',behavior:'instant'})")
    page.js("new Promise(requestAnimationFrame)")
    check(page.js("""['#words','#chinese-note','#chinese-missing','#speak','#give-speech'].every(s=>{
      const el=q(s),r=el.getBoundingClientRect()
      return el.hidden || (r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight &&
        el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)))
    })"""),'Hidden or obstructed Chinese controls')
    raw=page.call('Page.captureScreenshot',format='png')['data']
    (page.screens/f'{page.width}x{page.height}-{name}.png').write_bytes(base64.b64decode(raw))

def run(page,size):
    page.open(*size)
    page.wait('window.voiceReady')
    page.click('#write-lines')
    page.type('#lines-input','你可真行！\n谢谢你。')
    page.click('#lines-add')
    page.wait("q('#lines-note').textContent")
    page.click('#dismiss')
    page.type('#words','真')
    page.wait("q('#quick .saved')?.innerText==='你可真行！'")
    page.type('#words','真行')
    page.wait("q('#quick .saved')?.innerText==='你可真行！'")
    capture(page,'chinese-search')
    page.click('#quick .saved')
    check(page.js("""value()==='你可真行！' && !said.length && !trace.length &&
      q('#preview').hidden && q('#stress-toggle').hidden && !q('#chinese-note').hidden &&
      q('#chinese-note').textContent==="Chinese uses your device's voice. Tones change only its speed and pitch." """),
          'Selecting a line should stay silent and explain the local voice')
    page.click('#tones [data-tone=gentle]')
    page.click('#speak')
    page.wait("said.length===1 && q('#output').textContent.includes('Finished')")
    page.click('#compare')
    page.wait("said.length===4 && q('#output').textContent.includes('Same words')")
    check(page.js("""said.every(([text,lang,local])=>text===value() && lang==='zh-CN' && local) &&
      new Set(said.map(u=>u.slice(3).join())).size===4 && !trace.length &&
      pressed('#tones').dataset.tone==='gentle'"""),'Wrong voice, changed words or comparison')
    capture(page,'chinese')
    page.type('#words','你！可——真……行。')
    page.click('#speak')
    page.wait("said.length===8 && q('#output').textContent.includes('Finished')")
    check(page.js("said.slice(4).map(u=>u[0]).join('|')")== '你！|可——|真……|行。','Broken punctuation')
    page.type('#words','等一下……再说。')
    page.click('#speak')
    page.wait("said.length===9")
    page.click('#speak')
    page.js('new Promise(r=>setTimeout(r,560))')
    check(page.js("said.length===9 && !trace.length"),'Spoke after Stop')
    page.type('#words','你可真行！')
    page.js("localChinese=false; speechSynthesis.dispatchEvent(new Event('voiceschanged'))")
    check(page.js("""!q('#chinese-missing').hidden && q('#speak').disabled && q('#compare').disabled &&
      parseFloat(getComputedStyle(q('#words')).fontSize)>=32 && said.length===9 && !trace.length"""),
          'Missing local voice needs large text, never a remote voice')
    capture(page,'chinese-missing')
    page.js("localChinese=true; speechSynthesis.dispatchEvent(new Event('voiceschanged'))")
    page.wait("q('#chinese-missing').hidden && !q('#speak').disabled")
    page.type('#words','English again.')
    check(page.js("q('#chinese-note').hidden && !q('#preview').hidden && !q('#stress-toggle').hidden"),
          'English controls did not return')
    page.layout()
    print(f'{size[0]}x{size[1]} passed Han search, local voice, comparison, punctuation, Stop, missing voice and English return')

if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--screens',type=Path)
    args=cli.parse_args()
    if args.screens:
        if args.screens.resolve().is_relative_to(ROOT):
            cli.error('Save screenshots outside the app.')
        args.screens.mkdir(parents=True,exist_ok=True)
    with TemporaryDirectory() as folder, patch.object(agent,'can_speak',return_value=True), patch.object(
            agent.voice,'synthesize',side_effect=AssertionError('Unexpected voice request')):
        server=agent.Agent(('127.0.0.1',0),data_dir=folder)
        server.RequestHandlerClass=LocalOnly
        with session(server,args.screens) as page:
            page.call('Page.addScriptToEvaluateOnNewDocument',source=VOICES)
            for size in [(390,844),(1440,900)]:
                run(page,size)
