import {test} from 'node:test'
import assert from 'node:assert/strict'
import {splitSpeech,SpeechDraft} from '../public/speech-draft.mjs'

const calm = text=>({text,tone:'calm'})
const key = 'my-voice-speech-1'
function memory() {
  const items = new Map()
  return {
    getItem:k=>items.get(k) ?? null,
    setItem:(k,v)=>items.set(k,v),
    removeItem:k=>items.delete(k)
  }
}

test('one line, twelve sentences, blank rows and closing quotes',()=>{
  assert.deepEqual(splitSpeech('  One line  '),[calm('One line')])
  assert.deepEqual(splitSpeech(' \r\n  \t \n'),[])
  const lines = Array.from({length:12},(_,i)=>calm('This is line '+(i+1)+'.'))
  assert.deepEqual(splitSpeech(lines.map(l=>l.text).join(' ')),lines)
  assert.deepEqual(splitSpeech('  “Ready?!”  She said, "Yes." \r\n\nCheers\r谢谢。再见！'),
    ['“Ready?!”','She said, "Yes."','Cheers','谢谢。','再见！'].map(calm))
})

test('titles, initials, internal punctuation and fractional amounts survive',()=>{
  const first = 'Dr. J. Smith and Mr. Lee paid $3.50 at example.com.'
  const next = "It's a once-in-a-lifetime… moment!"
  assert.deepEqual(splitSpeech(first+' '+next),[calm(first),calm(next)])
})

test('an abbreviation cuts a line only where the sentence can end',()=>{
  for(const whole of ['We open at 7 p.m. and close at ten.','Bring pens, paper, etc. and a smile.',
    'It is No. 1 on the list.','On Jan. 5 we met.','It was 20 vs. 30 people.','Thanks to Acme Inc. for the help.'])
    assert.deepEqual(splitSpeech(whole+' Next.'),[calm(whole),calm('Next.')])
  for(const [first,next] of [['The show starts at 7 p.m.','Please be early.'],['Bring pens, paper, etc.','We start soon.'],
    ['No.','5 of us will come.'],['i woke up late.','then i ran.'],['My phone broke.','iPads are fine.'],['We met in Jan.','It was cold.']])
    assert.deepEqual(splitSpeech(first+' '+next),[calm(first),calm(next)])
})

test('split on words first, enforce 240 per line and 3,000 per draft',()=>{
  const text = 'love '.repeat(600)
  const lines = splitSpeech(text)
  assert.equal(lines.length,13)
  assert.ok(lines.every(l=>l.text.length <= 240 && l.text.trim() && l.tone === 'calm'))
  assert.equal(lines.map(l=>l.text).join(' '),text.trim())
  assert.throws(()=>splitSpeech(text+'!'),RangeError)
  const word = 'x'.repeat(239)+'💐'+'y'.repeat(240)
  assert.deepEqual(splitSpeech(word),['x'.repeat(239),'💐'+'y'.repeat(238),'yy'].map(calm))
})

test('only unsplit text and editable lines persist, and deletion clears the key',()=>{
  const storage = memory(), draft = new SpeechDraft(storage)
  assert.equal(draft.kept,true)
  draft.text = 'The next sentence'
  draft.lines = [{text:'Dear friends.',tone:'happy',stronger:true},calm('')]
  draft.save()
  const saved = new SpeechDraft(storage)
  assert.equal(saved.text,draft.text)
  assert.deepEqual(saved.lines,[{text:'Dear friends.',tone:'happy'},calm('')])
  assert.deepEqual(JSON.parse(storage.getItem(key)),{text:saved.text,lines:saved.lines})
  saved.lines = []
  saved.text = ''
  saved.save()
  assert.equal(storage.getItem(key),null)
})

test('damaged drafts cannot supply oversized or incomplete lines, unknown tones reset',()=>{
  const storage = memory()
  for (const bad of ['{','null',...[
    {text:'',lines:[calm('First.'),null]}, {text:'',lines:[calm('a'.repeat(241))]},
    {text:'',lines:Array(13).fill(calm('a'.repeat(240)))}, {text:'a'.repeat(3001),lines:[]}
  ].map(data=>JSON.stringify(data))]) {
    storage.setItem(key,bad)
    const draft = new SpeechDraft(storage)
    assert.equal(draft.text,'')
    assert.deepEqual(draft.lines,[])
    assert.equal(draft.kept,true)
  }
  storage.setItem(key,JSON.stringify({text:'',lines:[{text:'OK',tone:'other'}]}))
  assert.deepEqual(new SpeechDraft(storage).lines,[calm('OK')])
})

test('blocked or full storage leaves a usable draft and deletion still retries',()=>{
  const denied = ()=>{throw Error('Blocked')}
  const full = memory()
  full.setItem(key,JSON.stringify({text:'Earlier draft',lines:[]}))
  full.setItem = denied
  for (const storage of [null,{getItem:denied,setItem:denied},full]) {
    const draft = new SpeechDraft(storage)
    draft.text = ''
    draft.lines = splitSpeech('Thank you.')
    draft.save()
    assert.equal(draft.kept,false)
    assert.deepEqual(draft.lines,[calm('Thank you.')])
    draft.lines = []
    draft.save()
  }
  assert.equal(full.getItem(key),null)
})
