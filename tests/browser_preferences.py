"""Browser-only preferences. Temporary loopback database, muted Chrome, simulated camera and silent WAV."""
import argparse
import base64
from contextlib import closing
import json
import math
from pathlib import Path
import struct
import tempfile
import time
from unittest.mock import patch

from browser import Chrome, LocalOnly, ROOT, agent, check, fixture
from browser_upload import session

PREFIX = 'my-voice-cues-1:'
FIRST = 'I would like to go outside.'
SECOND = 'Could we sit by the window?'
PHRASE = 'hello again at noon.'


class Recorded(LocalOnly):
    def dispatch(self):
        if self.path.startswith('/api/'):
            self.server.calls.append((self.command, self.path))
        super().dispatch()


def kept(page):
    return page.js(f"Object.keys(localStorage).filter(k=>k.startsWith('{PREFIX}'))"
                   ".map(k=>JSON.parse(localStorage.getItem(k)))")


def one_gesture(page, text, tone):
    items = kept(page)
    check(len(items) == 1, 'Duplicate or missing gesture')
    row = items[0]
    check(set(row) == {'text', 'tone', 'vector'} and row['text'] == text and row['tone'] == tone,
          'Unexpected fields, words or tone')
    check(len(row['vector']) == 128 and abs(math.hypot(*row['vector']) - 1) < .001,
          'Expected one 128-number prototype')


def server_count(server):
    with closing(server.memory.connect()) as db:
        return db.execute('SELECT count(*) FROM memory').fetchone()[0]


def shot(page, name, anchor):
    page.js(f"q('{anchor}').scrollIntoView({{block:'center',behavior:'instant'}})")
    time.sleep(.25)  # Let the mobile tap highlight fade before capturing the viewport.
    page.layout()
    check(page.js("!q('#library').open || q('#library').scrollWidth<=q('#library').clientWidth+1"),
          'Horizontal scroll inside My phrases')
    check(page.js(f"""[...q('{anchor}').querySelectorAll('button,input')].every(el=>{{
        const box=el.getBoundingClientRect()
        return !box.width || (box.left>=0 && box.right<=innerWidth &&
          el.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2)))
    }})"""), 'Control covered in ' + name)
    png = base64.b64decode(page.call('Page.captureScreenshot', format='png')['data'])
    check(struct.unpack('>II', png[16:24]) == (page.width, page.height), 'Wrong dimensions')
    target = page.screens / f'{page.width}x{page.height}-{name}.png'
    check(not target.is_symlink(), 'Unsafe screenshot target')
    target.write_bytes(png)


def opt_in(page, kind):
    selector = '#keep-' + kind
    check(page.js(f"q('{selector}').type==='checkbox' && !q('{selector}').checked"),
          'Local storage must be an explicit choice')
    page.click(selector)
    check(page.js(f"q('{selector}').checked"), 'Checkbox not toggled')


def library(page, count):
    page.click('#memory')
    page.wait(f"q('#library').open && q('#records').childElementCount==={count}")
    if not count:
        page.wait("q('#records').textContent.includes('No phrases')")


def teach(page, text, keep, capture=True):
    page.js("window.testClip='blue'")
    page.click('#teach')
    for n, speed in enumerate((1, .94, 1.06), 1):
        page.js(f'window.testVariation={{speed:{speed}}}')
        page.click('#capture')
        page.wait(f"q('#progress').textContent.includes('{n} of 3')")
    page.type('#meaning', text)
    page.click('[data-tone=playful]')
    if keep:
        opt_in(page, 'gesture')
        if capture:
            shot(page, 'teach', '#lesson')
    else:
        check(page.js("!q('#keep-gesture').checked"), 'Unexpected default')
    page.click('#save-gesture')
    page.wait("q('#lesson').hidden && !q('#capture').hidden")


def gesture(page, server, size):
    teach(page, FIRST, False)
    check(not kept(page) and server_count(server) == 1, 'Default gesture storage changed')
    with closing(server.memory.connect()) as db, db:
        expiry = db.execute('SELECT expires FROM memory').fetchone()[0]
        check(abs(expiry-time.time()-agent.DAY) < 10, 'Expected 24-hour expiry')
        db.execute('CREATE TABLE backup AS SELECT * FROM memory')
    library(page, 1)
    shot(page, 'temporary', '#records')
    page.click('#records .keep')
    page.wait("!q('#records .keep') && q('#records .delete')")
    one_gesture(page, FIRST, 'playful')
    check(not server_count(server), 'Moving to this device left a server copy')
    page.click('#dismiss')
    page.open(*size)
    teach(page, SECOND, True)
    one_gesture(page, SECOND, 'playful')
    check(not server_count(server), 'Re-teaching sent data to the server')

    # Advance the page clock for a reload without waiting a full day.
    clock = page.call('Page.addScriptToEvaluateOnNewDocument',
                      source='window.realNow=Date.now;Date.now=()=>realNow()+2*86400000')
    page.open(*size)
    page.call('Page.removeScriptToEvaluateOnNewDocument', **clock)
    page.js("window.testClip='blue'")
    page.click('#copy')
    page.click('#capture')
    page.wait('value()===' + json.dumps(SECOND))
    check(page.js("pressed('#options').dataset.label.startsWith('custom-')"), 'No local match')
    page.js('Date.now=window.realNow;void 0')
    # Simulate an old server copy reappearing before Delete.
    with closing(server.memory.connect()) as db, db:
        db.execute('INSERT INTO memory SELECT * FROM backup')
        db.execute('DROP TABLE backup')
    library(page, 1)
    check(FIRST not in page.js("q('#records').textContent"), 'Stale copy won')
    shot(page, 'kept', '#records')
    page.click('#records .delete')
    page.wait("!q('#records').childElementCount")
    check(not kept(page) and not server_count(server), 'Delete did not clear both stores')
    page.open(*size)
    library(page, 0)
    page.click('#dismiss')


def phrase(page, server, size):
    page.click('#watch')
    page.wait("value()==='hello'")
    page.type('#words', PHRASE[5:], append=True)
    page.click('[data-tone=happy]')
    page.click('#speak')
    page.wait("!q('#confirm').hidden")
    check(not kept(page) and not server_count(server), 'Saved before consent')
    opt_in(page, 'phrase')
    shot(page, 'remember', '#confirm')
    page.click('#remember')
    page.wait("q('#confirm').hidden")
    check(kept(page) == [dict(text=PHRASE, tone='happy')], 'Unexpected phrase fields')
    # Damaged data for another sign must not mask the intact phrase.
    broken = page.js(f"""(()=>{{
      const key=Object.keys(localStorage).find(k=>k.startsWith('{PREFIX}')).replace(/hello$/, 'police')
      if (!key.endsWith('police')) throw Error('Unexpected test key')
      localStorage.setItem(key, '{{')
      return key
    }})()""")
    page.open(*size)
    page.click('#watch')
    page.wait("q('#quick button')?.textContent===" + json.dumps(PHRASE))
    check(page.js("value()==='hello'"), 'Saved phrase applied by itself')
    library(page, 1)
    page.js(f'localStorage.removeItem({json.dumps(broken)})')
    page.click('#records .line>button:first-child')
    check(page.js("value()") == PHRASE and page.js("pressed('#tones').dataset.tone==='happy'"),
          'Using the saved phrase failed')
    library(page, 1)
    other = Chrome(page.process, page.origin, None)
    other.open(*size)
    target = other.call('Target.getTargetInfo')['targetInfo']['targetId']
    try:
        library(other, 1)
        other.click('#records .delete')
        for tab in (other, page):
            tab.wait("!q('#records').childElementCount")
            check(not kept(tab), 'Second tab retained a deleted phrase')
        concurrent_tabs(page, other)
    finally:
        page.call('Target.closeTarget', targetId=target)
    page.open(*size)


def concurrent_tabs(first, second):
    # Both pages start with an empty list. Hold the same origin lock until both
    # saves are queued, then verify both libraries, including a conflicting edit.
    for tab in (first, second):
        tab.js("""import('/preferences.mjs').then(async ({Preferences})=>{
          window.book=new Preferences(()=>{},()=>{})
          await book.refresh()
        })""")
    def together(one, two):
        first.js(f"""window.releaseSaves=null
          navigator.locks.request('{PREFIX}',()=>new Promise(r=>window.releaseSaves=r));void 0""")
        first.wait('window.releaseSaves')
        for tab, action in [(first,one),(second,two)]:
            tab.js(f"window.doneSaving=book.{action};void 0")
            tab.js("navigator.locks.query()")
        first.js('releaseSaves();void 0')
        for tab in (first,second):
            tab.js('doneSaving')
    together("save({label:'water',text:'Cold water.',tone:'happy'},true)",
             "save({label:'hello',text:'Hi there.',tone:'calm'},true)")
    for tab in (first,second):
        tab.wait("q('#records').childElementCount===2")
        check(sorted(item['text'] for item in kept(tab))==['Cold water.','Hi there.'], 'Lost a concurrent update')
    together("save({label:'hello',text:'First.',tone:'happy'},true)",
             "save({label:'hello',text:'Last.',tone:'calm'},true)")
    for tab in (first,second):
        tab.wait("q('#records').childElementCount===2 && q('#records').textContent.includes('Last.')")
    together("remove('hello')", "save({label:'water',text:'Warm water.',tone:'gentle'},true)")
    for tab in (first,second):
        tab.wait("q('#records').childElementCount===1 && q('#records').textContent.includes('Warm water.')")
        check(kept(tab)==[dict(text='Warm water.',tone='gentle')], 'Deleted item reappeared')
    second.click('#records .delete')
    for tab in (first,second):
        tab.wait("!q('#records').childElementCount")
        tab.layout()


def corrections(page, size):
    for n in (1, 2, 3):
        page.click('#watch' if n == 1 else '#samples [data-clip=hello]')
        page.wait(f"q('#blocks').childElementCount==={n} && pressed('#options')?.dataset.label==='hello'")
        page.click('#options [data-label=loud]')
    opt_in(page, 'pattern')
    shot(page, 'learn', '#learn')
    page.click('#approve-learning')
    page.wait("q('#learn').hidden")
    one_gesture(page, 'loud', 'calm')
    page.open(*size)
    page.click('#watch')
    page.wait("pressed('#options')?.dataset.label==='loud'")
    # Keep the same origin and localStorage, change only the test visitor.
    page.call('Network.clearBrowserCookies')
    page.open(*size)
    library(page, 0)
    page.click('#dismiss')
    page.click('#watch')
    page.wait("pressed('#options')?.dataset.label==='hello'")
    page.layout()


def storage_faults(page, size):
    # No cookies or storage from the user's actual browser are involved.
    page.call('Storage.clearDataForOrigin', origin=page.origin, storageTypes='cookies,local_storage')
    page.wait("!value() && !q('#blocks').childElementCount")
    page.layout()
    for source in (
        "Storage.prototype.setItem=()=>{throw new DOMException('Full','QuotaExceededError')}",
        "Object.defineProperty(window,'localStorage',{get(){throw new DOMException('Denied','SecurityError')}})"
    ):
        fault = page.call('Page.addScriptToEvaluateOnNewDocument', source=source)
        page.open(*size)
        page.call('Page.removeScriptToEvaluateOnNewDocument', **fault)
        teach(page, SECOND, True, capture=False)
        library(page, 1)
        check(SECOND in page.js("q('#records').textContent"), 'Lost in-page fallback')
        page.click('#records .line>button:first-child')
        check(page.js('value()') == SECOND, 'Storage failure blocked the editor')
        page.layout()
        page.open(*size)
        library(page, 0)
        page.click('#dismiss')


def run(page, server, size):
    page.open(*size)
    gesture(page, server, size)
    phrase(page, server, size)
    corrections(page, size)
    storage_faults(page, size)
    check(not server_count(server), 'Unexpected server record')
    posts = [path for method, path in server.calls if method == 'POST']
    check(posts == ['/api/memory', '/api/speak'], 'Unexpected POST or speech ' + str(posts))
    print(size, 'passed 24h default, migrate, replace, reload after +48h, delete both, '
          'Remember, two tabs, Learn, separate visitor, blocked/full/corrupt storage, controls and layout', flush=True)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--screens', type=Path, help='PNG directory outside the app')
    args = cli.parse_args()
    if args.screens:
        args.screens = args.screens.resolve()
        if args.screens.is_relative_to(ROOT):
            cli.error('Choose a screenshot directory outside the app.')
        args.screens.mkdir(parents=True, exist_ok=True)
    for size in ((390, 844), (1440, 900)):
        with tempfile.TemporaryDirectory() as folder, patch.object(agent, 'can_speak', return_value=True), \
             patch.object(agent.voice, 'synthesize', lambda text, tone, **kw: fixture(text, tone)):
            server = agent.Agent(('127.0.0.1', 0), data_dir=folder)
            server.RequestHandlerClass = Recorded
            server.calls = []
            with session(server, args.screens) as page:
                run(page, server, size)


if __name__ == '__main__':
    main()
