"""Saved lines and voice settings in offline, muted Chrome. Uses the local fake translation service only."""
import argparse
import json
from pathlib import Path
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
sys.path.insert(0,str(ROOT/'tests'))
import agent
from browser import Chrome, check, fixture
from browser_upload import Virtual, session, start_clip, state
from fake_iris import Fake, serving
from unittest.mock import patch

STARTERS = 34
GIFT = 'Happy birthday! I brought you a gift.'
TITLE = "q('#quick p')?.textContent"
LINES = "Array.from(document.querySelectorAll('#quick .saved span'),b=>b.firstChild.textContent)"
COUNT = "q('#lines-list').childElementCount"
SPOKEN = "trace.filter(([path])=>path==='/api/speak').map(([,body])=>body)"


def slide(page, name, value):
    page.js(f"""(el=>{{el.value={json.dumps(value)}
      el.dispatchEvent(new Event('input',{{bubbles:true}}))}})(q('#{name}'))""")


def fresh(page, size):
    page.call('Network.clearBrowserCookies')
    page.open(*size)
    page.js('localStorage.clear()')
    page.open(*size)


def test_list(page, size):
    fresh(page,size)
    check(page.js(f"!{COUNT} && q('#keep-line').disabled && !localStorage.length"),'The page stored something before the visitor did')
    page.click('#write-lines')
    page.wait("q('#library').open && document.activeElement.id==='lines-input'")
    check(page.js(f"{COUNT}==={STARTERS} && q('#lines-add').disabled"),'Missing starter lines')
    rows=['My flight lands at 9 tonight.','','  my flight lands at 9 tonight. ','x'*241,'Can I bring my dog?']
    page.call('Input.insertText',text='\n'.join(rows))
    page.click('#lines-add')
    page.wait("q('#lines-note').textContent")
    check(page.js("q('#lines-note').textContent")=='Added 2 lines. 1 already in the list. 1 over 240 characters.','Unclear result for pasted rows')
    check(page.js("q('#lines-input').value.includes('xxx')"),'Rows that did not fit were thrown away')
    check(page.js("Array.from(q('#lines-list').children,r=>r.firstChild.textContent).slice(0,3)")==
          ['My flight lands at 9 tonight.','Can I bring my dog?','Hello! How are you?'],'Own lines should come first, in order')
    page.image('lines')
    page.click('#dismiss')
    page.type('#words','flight')
    page.wait(TITLE+"==='From your lines'")
    check(page.js(LINES)==['My flight lands at 9 tonight.'],'A typed word should bring up the line')
    page.open(*size)
    page.type('#words','bring dog')
    check(page.js(LINES)[0]=='Can I bring my dog?','Lines were lost after a reload')
    check(page.js("!trace.length"),'Lines must never be sent anywhere')
    page.click('#memory')
    page.wait(f"q('#library').open && {COUNT}==={STARTERS+2}")
    page.click('#lines-list .line:nth-child(2) .lite')
    page.wait("q('#lines-note').textContent==='Deleted.'")
    check(page.js(COUNT)==STARTERS+1 and page.js(LINES)!=['Can I bring my dog?'],'A deleted line is still offered')
    page.click('#lines-clear')
    page.wait("!q('#lines-list').childElementCount")
    page.click('#dismiss')
    page.open(*size)
    page.type('#words','water')
    check(page.js("!q('#quick').childElementCount"),'Deleted lines came back')
    page.click('#memory')
    page.wait("q('#library').open")
    check(page.js(COUNT)==0,'An emptied list should stay empty')
    page.click('#lines-restore')
    page.wait("q('#lines-list').childElementCount")
    check(page.js(COUNT)==STARTERS and page.js("q('#lines-note').textContent")=='Added 34 lines.','Could not bring back the starter lines')
    page.click('#lines-list .line button')
    check(page.js("!q('#library').open && value()==='Hello! How are you?' && !trace.length"),'A tapped line should go to the editor in silence')
    page.click('#clear')


def test_choose(page, size):
    fresh(page,size)
    page.type('#words','birthday gift')
    check(page.js(LINES)==[GIFT] and page.js('value()')=='birthday gift','A line replaced the words without a tap')
    check(page.js("q('#more').hidden && q('#sharing').hidden && !q('#stress-toggle').hidden"),'A writing button without a writing service')
    page.image('line-offer')
    page.click('#quick .saved')
    check(page.js('value()')==GIFT and page.js("!q('#quick').childElementCount && !trace.length"),'Wrong line, or it was spoken')
    page.click('#undo')
    check(page.js('value()')=='birthday gift' and page.js(LINES)==[GIFT],'Undo should return the words and the offer')
    page.type('#words','the moon is very far away')
    check(page.js("!q('#quick').childElementCount"),'Ordinary typing should not be interrupted')
    page.click('#clear')
    # A signed word offers its line, and typed text around it survives.
    page.click('#watch')
    page.wait("pressed('#options')?.textContent==='hello'")
    page.type('#words',' See you at 3:30.',append=True)
    check(page.js(LINES)==['Hello! How are you?'],'One sign should offer its line once')
    page.click('#quick .saved')
    check(page.js('value()')=='Hello! How are you? See you at 3:30.','A line damaged the words next to it')
    page.click('#undo')
    check(page.js("value()==='hello See you at 3:30.' && q('#blocks').childElementCount===1"),'Undo lost the sign')
    # A typed word next to a sign narrows the search and is not left behind.
    page.type('#words','hello')
    page.click('#clear')
    page.click('#watch')
    page.wait("pressed('#options')?.textContent==='hello'")
    page.type('#words',' jacket',append=True)
    check(page.js(LINES)==['Hello! How are you?','I really like your jacket.'],'A typed word next to a sign should join the search')
    # The scene's own sentence comes first and is not a saved line.
    page.click('#quick .saved:nth-of-type(3)')
    check(page.js('value()')=='I really like your jacket.','The search word was left behind')
    page.click('#undo')
    page.click('#clear')
    # Keep a new line with its tone. The tone is only a suggestion later.
    page.type('#words','Save me a seat, please.')
    page.click('[data-tone=playful]')
    page.click('#keep-line')
    page.wait("q('#keep-line').disabled")
    check(page.js("q('#keep-line').disabled && q('#keep-line').innerText.trim()==='Kept' && !trace.length"),'Keeping a line failed or sent it')
    page.open(*size)
    page.type('#words','seat')
    page.click('#quick .saved')
    check(page.js("value()==='Save me a seat, please.' && pressed('#tones').dataset.tone==='calm' && q('#hint').textContent==='Try Playful?'"),
          'A kept tone must be offered, not applied')
    page.click('#hint')
    check(page.js("pressed('#tones').dataset.tone==='playful' && !trace.length"),'The suggested tone did not apply')
    page.click('#clear')
    # A browser that refuses storage still works for this visit.
    page.js("Storage.prototype.setItem=()=>{throw Error('blocked')}; void 0")
    page.type('#words','Only for today.')
    page.click('#keep-line')
    page.wait("q('#keep-line').disabled")
    page.click('#memory')
    page.wait("q('#library').open")
    check(page.js("q('#lines-place').textContent.includes('gone when you close') && q('#lines-list').innerText.includes('Only for today.')"),
          'Blocked storage must be explained')
    page.click('#dismiss')


def two_signs(page, between):
    page.click('#clear')
    page.click('#watch')
    page.wait("pressed('#options')?.textContent==='hello'")
    page.type('#words',' '+between,append=True)
    page.click('[data-clip=quiet]')
    page.wait("pressed('#options')?.textContent==='quiet'")
    before=f'hello {between} quiet'
    check(page.js('value()')==before and page.js("q('#blocks').childElementCount===2"),'Signs and typed text got mixed up')
    return before


def test_between(page, size):
    """Text typed between two signs is never replaced by a line that says something else."""
    fresh(page,size)
    opposite,same,after='Hello, I can stay. Please be quiet.','Hello, I need two hours of quiet.','Please be quiet in here.'
    page.click('#write-lines')
    page.wait("q('#library').open")
    page.call('Input.insertText',text='\n'.join((opposite,same,after)))
    page.click('#lines-add')
    page.wait("q('#lines-note').textContent")
    page.click('#dismiss')
    two_signs(page,"I can't stay. Please be")
    check(page.js(LINES)==[],'A line that drops typed words was offered')
    page.image('between-kept')
    # The same words in another spelling are fine, and Undo brings both signs back.
    before=two_signs(page,'I need 2 hours of')
    check(page.js(LINES)==[same],'A line that holds the typed words should be offered')
    page.click('#quick .saved')
    check(page.js('value()')==same,'The line should stand for the whole message')
    page.click('#undo')
    check(page.js('value()')==before and page.js("q('#blocks').childElementCount===2"),'Undo lost a sign or typed text')
    # After a complete typed sentence, a line can still stand for the last sign.
    two_signs(page,"I can't stay.")
    check(after in page.js(LINES),'The last sign should still bring up its lines')
    page.js(f"Array.from(document.querySelectorAll('#quick .saved')).find(b=>b.innerText.startsWith({json.dumps(after)})).click()")
    check(page.js('value()')=="hello I can't stay. "+after,'A line for the last sign replaced typed text')
    check(page.js("q('#blocks').childElementCount===1 && q('#blocks').textContent.includes('hello')"),
          'Replacing the last sign detached a different sign')
    page.click('#clear')
    page.type('#words','gift Tom')
    check(page.js(LINES)==[GIFT] and page.js("q('#quick .saved small').textContent")=='This line leaves out “Tom”.','A typed word would vanish without a note')
    page.click('#clear')


def test_storage_tabs(page, size):
    fresh(page,size)
    key="'my-voice-lines-1'"
    # Queue two real tabs with the same origin and stale in-memory lists.
    other=Chrome(page.process,page.origin,None)
    other.open(*size)
    target=other.call('Target.getTargetInfo')['targetInfo']['targetId']
    try:
        page.js("""navigator.locks.request('my-voice-lines-1',()=>new Promise(r=>window.unlock=r));void 0""")
        page.wait('window.unlock')
        for tab,word in [(page,'First tab.'),(other,'Second tab.')]:
            tab.js(f"""q('#words').value='{word}'; q('#words').dispatchEvent(new Event('input'));
              q('#keep-line').click();void 0""")
        page.js('unlock();void 0')
        for tab in [page,other]:
            tab.wait(f"JSON.parse(localStorage.getItem({key})||'[]').length==={STARTERS+2}")
            tab.wait("q('#keep-line').disabled && q('#lines-list').textContent.includes('First tab.') && q('#lines-list').textContent.includes('Second tab.')")
        # A tab unable to persist must not lose its sole copy on a storage event.
        page.js("""Storage.prototype.setItem=()=>{throw new DOMException('Full','QuotaExceededError')}
          q('#words').value='Only in this tab.';q('#words').dispatchEvent(new Event('input'))
          q('#keep-line').click();void 0""")
        page.wait("q('#output').textContent.includes('this page only')")
        other.js("q('#lines-clear').click();void 0")
        page.wait(f"localStorage.getItem({key})==='[]'")
        check(page.js("q('#lines-list').textContent.includes('Only in this tab.') && value()==='Only in this tab.'"),
              'A concurrent storage change erased the unsaved list')
    finally:
        page.call('Target.closeTarget',targetId=target)
    page.open(*size)
    page.js("""Object.defineProperty(window,'localStorage',{get(){throw new DOMException('Denied','SecurityError')}})
      window.testStorage=import('./lines.mjs').then(({Shelf})=>{
        const list=new Shelf()
        list.add(['On this page.'])
        return !list.kept && list.find('On this page.')?.text==='On this page.'
      });void 0""")
    check(page.js('testStorage'),'Blocked storage disabled local lines')
    page.layout()


def test_amounts(page, size):
    fresh(page,size)
    changed='Hello, I paid $2.5. Please be quiet.'
    safe='Hello, I paid $2.05. Please be quiet.'
    attributed='Hello, she said I need 3 hours of quiet.'
    unsure='Hello, I doubt I can keep the room quiet.'
    page.click('#write-lines')
    page.wait("q('#library').open")
    page.call('Input.insertText',text='\n'.join([changed,safe,attributed,unsure]))
    page.click('#lines-add')
    page.wait("q('#lines-note').textContent")
    page.click('#dismiss')
    before=two_signs(page,'I paid $2.05. Please be')
    check(page.js(LINES)==[safe] and page.js('value()')==before,'A saved line changed the amount')
    page.click('#quick .saved')
    check(page.js('value()')==safe,'Correct cents lost')
    page.click('#undo')
    check(page.js('value()')==before and page.js("q('#blocks').childElementCount===2"),'Undo lost the amount')
    for middle,extra in [('I need 3 hours of','she said'),('I can keep the room','I doubt')]:
        before=two_signs(page,middle)
        check(extra in page.js("q('#quick .saved small')?.textContent || ''") and page.js('value()')==before,
              'A changed speaker or uncertainty was not explained')
    page.click('#clear')
    page.type('#words','$2.05')
    check(changed not in page.js(LINES) and page.js("value()==='$2.05' && !trace.length"),'Short amount changed')


def test_sound(page, size):
    text='You did that all by yourself.'
    fresh(page,size)
    page.js("""window.levels=[]; const make=AudioContext.prototype.createGain
      AudioContext.prototype.createGain=function(){const node=make.call(this); levels.push(node.gain); return node}; void 0""")
    page.type('#words',text)
    page.click('#speak')
    page.wait("q('#output').textContent==='Finished speaking.'",20)
    check(page.js(SPOKEN)==[dict(text=text,tone='calm')],'Default speech must send only text and tone')
    page.click('#adjust-toggle')
    page.click('#voices [data-voice=low]')
    for name,value in dict(strength=40,speed=.9,pitch=2).items():
        slide(page,name,value)
    check(page.js("q('#adjust-toggle').innerText.trim()==='Adjusted' && q('#speed').getAttribute('aria-valuetext')==='0.9 times' "
                  "&& q('#pitch').getAttribute('aria-valuetext')==='2 semitones higher' && trace.filter(([p])=>p==='/api/speak').length===1"),
          'Moving a slider spoke, sent a request, or has no readable value')
    page.image('adjust')
    chosen=dict(voice='low',strength=40,speed=.9,pitch=2)
    page.click('#preview')
    page.wait("q('#output').textContent.includes('Silent preview')",20)
    check(page.js(SPOKEN)[1:]==[dict(text=text,tone='calm',**chosen)],'Settings did not reach the preview')
    slide(page,'volume',.3)
    page.click('#speak')
    page.wait("q('#output').textContent==='Finished speaking.'",20)
    check(page.js(f"{SPOKEN}.length===2 && Math.abs(levels.at(-1).value-.3)<1e-6"),'Speak must reuse the preview at the chosen volume')
    check(len(set(page.js('Promise.all(decoded)')))==2 or not page.real,'The settings did not change the sound')
    # A visible curve follows a slider once it rests.
    before=page.js(SPOKEN+'.length')
    for value in (.95,1,1.05,1.1):
        slide(page,'speed',value)
    page.wait(f"{SPOKEN}.length==={before+1} && q('#output').textContent.includes('Silent preview')",20)
    time.sleep(.5)
    check(page.js(SPOKEN)[before:]==[dict(text=text,tone='calm',**{**chosen,'speed':1.1})],'The curve was redrawn more than once')
    # Speaking right after a change must not be cut off by that redraw.
    slide(page,'speed',.9)
    page.click('#speak')
    page.wait("q('#output').textContent==='Finished speaking.'",20)
    page.click('#compare')
    page.wait("q('#output').textContent.includes('Same words')",35)
    check(page.js(SPOKEN)[-3:]==[dict(text=text,tone=t,**chosen) for t in ('happy','playful','sad')],'The comparison ignored the settings')
    page.open(*size)
    page.click('#adjust-toggle')
    check(page.js("pressed('#voices').dataset.voice==='low' && ['strength','speed','pitch','volume'].map(id=>Number(q('#'+id).value))")==[40,.9,2,.3],
          'Settings were lost after a reload')
    page.type('#words',text)
    page.click('#adjust-reset')
    page.click('#speak')
    page.wait("q('#output').textContent==='Finished speaking.'",20)
    check(page.js(SPOKEN)==[dict(text=text,tone='calm')] and page.js("!localStorage.length && q('#adjust-reset').disabled"),'Reset left a setting behind')
    if page.real:
        # A number can be stressed. A part of one that has no word of its own cannot.
        page.type('#words','It costs $1,000.')
        page.click('#stress-toggle')
        page.click('#stress-words button:nth-child(3)')
        page.click('#preview')
        page.wait("q('#output').textContent==='Silent preview. Tap Speak to hear it.'",20)
        check(page.js("q('#stress-toggle').textContent==='Emphasis ✓' && q('#curves .focus-label').textContent.startsWith('“1”')"),'A stressed number is not marked')
        page.image('stress-number')
        page.click('#stress-words button:nth-child(4)')
        page.wait("q('#output').textContent==='“000” can’t be stressed by itself. Tap the word next to it.'",20)
        check(page.js("q('#stress-toggle').textContent==='Emphasis' && !pressed('#stress-words')"),'A stress that was not applied still shows as chosen')
        page.image('stress-missing')
    page.click('#clear')


def test_device(page, size):
    with patch.object(agent,'can_speak',return_value=False):
        fresh(page,size)
        page.wait('window.voiceReady===false')
        page.js("""window.said=[]
          globalThis.SpeechSynthesisUtterance=class {constructor(text){this.text=text}}
          Object.defineProperty(window,'speechSynthesis',{value:{cancel(){},getVoices:()=>[{lang:'en-US',localService:true}],
            speak(u){said.push([u.rate,u.pitch,u.volume].map(v=>Math.round(v*100)/100)); setTimeout(()=>u.onend(),15)}}}); void 0""")
        page.click('#adjust-toggle')
        check(page.js("q('#voices').hidden && q('#strength-row').hidden"),'The device voice offers settings it cannot follow')
        page.type('#words','See you soon.')
        slide(page,'speed',.8)
        slide(page,'volume',.5)
        page.click('#speak')
        page.wait('said.length===1')
        check(page.js('said[0]')==[.77,1,.5] and page.js('!trace.length'),'The device voice ignored the settings')


FACTS="q('#facts').hidden ? [] : Array.from(q('#facts').querySelectorAll('button'),b=>b.textContent)"
PICKED="value().slice(q('#words').selectionStart,q('#words').selectionEnd)"


def test_sentences(page, fake, size, budget):
    fresh(page,size)
    state(page,'local')
    page.click('#whole')
    state(page,'consent')
    page.click('#sentence-lines')
    page.wait("q('#library').open")
    page.call('Input.insertText',text='We never close before 9.\nThe bus leaves at 8:25.')
    page.click('#lines-add')
    page.wait("q('#lines-note').textContent")
    page.click('#dismiss')
    page.type('#words','Good news! Thanks.')
    page.js("q('#words').setSelectionRange(10,10)")
    page.click('#agree')
    state(page,'ready')
    check(page.js("q('#sentence-lines').hidden"),'Do not open a window over a running camera')
    fake.text='It is your birthday and I have a present for you, a gift.'
    start_clip(page)
    time.sleep(.65)
    page.click('#done-signing')
    state(page,'result')
    said='Good news! '+fake.text+' Thanks.'
    check(page.js('value()')==said and page.js(LINES)[0]==GIFT and page.js(TITLE)=='Did you mean one of your lines?',
          'A translated sentence should offer the closest line and change nothing')
    check(page.js("q('#sentence-tip').textContent.includes('One of your lines looks close')"),'The offer is easy to miss on a phone')
    check(page.js("q('#words').scrollHeight<=q('#words').clientHeight+1"),'Part of the translation is hidden')
    page.image('sentence-line')
    page.click('#quick .saved')
    check(page.js('value()')=='Good news! '+GIFT+' Thanks.' and page.js('!trace.length'),'The line replaced more than the signed sentence')
    page.click('#sentence-undo')
    check(page.js('value()')==said and page.js(LINES)[0]==GIFT,'Undo should return the translation')
    # A typed message right after the sentence is not part of it.
    more=' I hope you like it.'
    end=len(said)-len(' Thanks.')
    page.js(f"q('#words').focus(); q('#words').setSelectionRange({end},{end})")
    page.call('Input.insertText',text=more)
    check(page.js('value()')==said[:end]+more+' Thanks.' and page.js(LINES)[0]==GIFT,'Typing after the sentence lost the offer')
    page.click('#quick .saved')
    check(page.js('value()')=='Good news! '+GIFT+more+' Thanks.','The line replaced a typed message')
    page.click('#sentence-undo')
    page.js(f"q('#words').focus(); q('#words').setSelectionRange({end},{end+len(more)})")
    page.call('Input.insertText',text='')
    check(page.js('value()')==said and page.js(LINES)[0]==GIFT,'Removing the typed message should return to the translation')
    # Another take stands in for the line that stood in for the sentence.
    page.click('#quick .saved')
    fake.text='We always close before 8 o’clock.'
    start_clip(page)
    time.sleep(.65)
    page.click('#done-signing')
    state(page,'result')
    check(page.js('value()')=='Good news! '+fake.text+' Thanks.','A retake should replace the chosen line')
    # The closest line says the opposite, and another number. Say so.
    check(page.js(LINES)[0]=='We never close before 9.' and page.js("q('#quick .saved small').textContent")
          =="This line says “never” and 9. This line leaves out 8 o'clock.",'A line with the opposite meaning needs a warning')
    page.image('sentence-opposite')
    # Typing one more word refines the search. The typed words stay on Undo.
    fake.text='Something about a chair for me.'
    start_clip(page)
    time.sleep(.65)
    page.click('#done-signing')
    state(page,'result')
    check(page.js(LINES)==[] and page.js(TITLE)=='Looking for one of your lines? Type a word from it.'
          and page.js("q('#sentence-tip').textContent==='Your sentence is in the editor.'"),'An unrelated sentence should offer nothing')
    page.js("q('#words').focus(); q('#words').setSelectionRange(10,10)")
    page.call('Input.insertText',text=' allergic')
    check(page.js(LINES)==["I'm allergic to nuts."],'One typed word should find the line')
    page.image('sentence-word')
    page.click('#quick .saved')
    check(page.js('value()')=="Good news! I'm allergic to nuts. Thanks.",'The line left the search word behind')
    page.click('#sentence-undo')
    page.click('#sentence-undo')
    check(page.js('value()')=='Good news! Something about a chair for me. Thanks.','Undo lost the sentence')
    # So does a number. It goes with the line that has it, and stays next to one that does not.
    for number,left in ((' 8:25',''),(' 8:52',' 8:52')):
        page.js("q('#words').focus(); q('#words').setSelectionRange(10,10)")
        page.call('Input.insertText',text=number)
        check((page.js(LINES)[:1]==['The bus leaves at 8:25.'])==(not left),'A typed number found the wrong line')
        if not left:
            page.click('#quick .saved')
            check(page.js('value()')=='Good news! The bus leaves at 8:25. Thanks.','The line left the typed number behind')
            page.click('#sentence-undo')
        page.click('#sentence-undo')
        check(page.js('value()')=='Good news! Something about a chair for me. Thanks.','Undo lost the sentence')
    # Numbers, "not" and names are listed. A tap selects one, so typing corrects it.
    check(page.js("q('#facts').hidden"),'An ordinary sentence needs no list')
    fake.text='We told Tom Lee that we cannot come at 8:15 on Monday.'
    start_clip(page)
    time.sleep(.65)
    page.click('#done-signing')
    state(page,'result')
    check(page.js(FACTS)==['Tom Lee','cannot','8:15','Monday'],'The facts to check are missing')
    page.image('sentence-facts')
    page.click('#facts button:nth-of-type(3)')
    check(page.js(PICKED)=='8:15' and page.js("document.activeElement.id==='words'"),'A tap did not select the number')
    page.call('Input.insertText',text='8:50')
    check(page.js('value()')=='Good news! We told Tom Lee that we cannot come at 8:50 on Monday. Thanks.'
          and page.js(FACTS)==['Tom Lee','cannot','8:50','Monday'],'The list did not follow the correction')
    page.click('#facts button:nth-of-type(2)')
    fake.text='See you on Friday.'
    budget.recent.clear() # Four sentences a minute is the limit for one visitor.
    page.click('#next-sentence')
    state(page,'ready')
    start_clip(page)
    time.sleep(.65)
    page.click('#done-signing')
    state(page,'result')
    check(page.js('value()')=='Good news! We told Tom Lee that we cannot come at 8:50 on Monday. See you on Friday. Thanks.'
          and page.js(FACTS)==['Friday'] and page.js('!trace.length'),'The next sentence belongs after the one being checked')
    page.click('#one-sign')
    state(page,'local')
    page.layout()


def main():
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--screens',type=Path,help='Write PNGs to a folder outside the project')
    cli.add_argument('--width',type=int,choices=(390,1440),help='Check one screen size only, so two runs can share the work')
    args=cli.parse_args()
    if args.screens:
        args.screens=args.screens.resolve()
        if args.screens.is_relative_to(ROOT):
            cli.error('Choose a screenshot folder outside this repository.')
        args.screens.mkdir(parents=True,exist_ok=True)
    real=agent.can_speak()
    print('Speech check uses','local Parlando' if real else 'a test WAV (Parlando unavailable)')
    with tempfile.TemporaryDirectory() as folder, serving(Fake()) as fake:
        def offline(method,path,body,secret):
            raise AssertionError('Signalling was not enabled')
        fake.gateway.call=offline
        original=fake.gateway._http
        fake.gateway._http=lambda method,path,*rest:(503,{},None) if path=='/realtime/client_secrets' else original(method,path,*rest)
        fake.delay=0
        app=agent.Agent(('127.0.0.1',0),data_dir=folder,iris_gateway=fake.gateway,iris_public=True)
        app.paths=[]
        app.RequestHandlerClass=Virtual
        with patch.dict(agent.LIMITS,speak=(200,400)), patch.object(agent,'can_speak',return_value=True), patch.object(
                agent.voice,'synthesize',agent.voice.synthesize if real else lambda text,tone,keyword=None,**_:fixture(text,tone)), session(app) as page:
            page.screens,page.real=args.screens,real
            for size in [size for size in [(390,844),(1440,900)] if args.width in (None,size[0])]:
                test_list(page,size)
                test_storage_tabs(page,size)
                test_choose(page,size)
                test_between(page,size)
                test_amounts(page,size)
                test_sound(page,size)
                test_device(page,size)
                test_sentences(page,fake,size,app.iris.budget)
                print(f'{size[0]}x{size[1]} passed lines, choosing, typed text, keeping, voice settings, device voice and signed sentences',flush=True)


if __name__=='__main__':
    main()
