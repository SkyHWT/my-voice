import test from 'node:test'
import assert from 'node:assert/strict'
import {BrowserPhrases, Preferences, matchGesture, savedNote, usesLocalRecord, PREFIX} from '../public/preferences.mjs'

const axis=i=>Array.from({length:128},(_,j)=>Number(i===j))
const id='custom-abcdef012345'
const item={text:'A seat, please.',tone:'gentle'}
const gesture={...item,vector:axis(4)}
const disk=()=>{
  const data=new Map()
  return {
    get length(){return data.size},
    key:i=>Array.from(data.keys())[i],
    getItem:k=>data.get(k)??null,
    setItem:(k,v)=>data.set(k,v),
    removeItem:k=>data.delete(k),
    clear:()=>data.clear()
  }
}
test('per-visitor keys contain only confirmed fields and no time limit',()=>{
  const store=disk(), a=new BrowserPhrases('a',()=>store), b=new BrowserPhrases('b',()=>store)
  assert.equal(a.put(id,{...gesture,frames:[9],face:'never',time:3,expires:5,label:id}),'device')
  assert.equal(b.read().size,0)
  assert.deepEqual(JSON.parse(store.getItem(PREFIX+'a:'+id)),gesture)
  a.put('hello',item)
  assert.deepEqual(JSON.parse(store.getItem(PREFIX+'a:hello')),item)
  assert.equal(a.read().get(id).expires,Infinity)
  b.put('hello',{...item,text:'Another visitor'})
  a.remove('hello')
  assert.equal(a.read().size,1)
  assert.equal(b.read().size,1)
  store.clear()
  assert.equal(a.read().size+b.read().size,0)
})
test('malformed keys, JSON, phrases, tones and patterns are skipped independently',()=>{
  const store=disk(), a=new BrowserPhrases('one',()=>store)
  a.put('hello',item)
  const inject=(k,v)=>store.setItem(a.prefix+k,JSON.stringify(v))
  store.setItem(a.prefix+'water','{broken')
  inject('not a sign',item)
  inject('hungry',{...item,text:' '})
  inject('quiet',{...item,tone:'other'})
  inject('blue',{...item,text:'a'.repeat(241)})
  inject('please',null)
  for(const vector of [undefined,null,[1],axis(-1),[true,...axis(-1).slice(1)],axis(4).map(x=>2*x)]){
    inject(id,{...item,vector})
    assert.deepEqual([...a.read().keys()],['hello'])
    assert.throws(()=>a.put(id,{...item,vector}))
  }
  a.put(id,gesture)
  assert.equal(a.read().size,2)
})
test('denied and full storage fall back to the page without replacing other records',()=>{
  const denied=()=>{throw new Error('blocked')}
  const store=disk()
  const tab=new BrowserPhrases('one',()=>store)
  tab.put('hello',item)
  store.setItem=denied
  for(const local of [tab,new BrowserPhrases('one',denied)]){
    const where=local.put(id,gesture)
    assert.match(savedNote(where),/page only/i)
    assert.equal(local.read().get(id).text,gesture.text)
    assert.equal(local.read().get(id).kept,'page')
    local.remove(id)
    assert.ok(!local.read().has(id))
  }
  assert.deepEqual([...tab.read().keys()],['hello'])
})
test('interleaved per-label updates retain both labels and never resurrect a deletion',()=>{
  const store=disk()
  const a=new BrowserPhrases('same',()=>store), b=new BrowserPhrases('same',()=>store)
  a.put(id,gesture)
  b.put('water',item)
  a.put(id,{...gesture,text:'Different phrase.'})
  assert.equal(b.read().size,2)
  assert.equal(b.read().get(id).text,'Different phrase.')
  b.remove(id)
  a.put('water',{...item,tone:'calm'})
  assert.deepEqual([...b.read().keys()],['water'])
})
test('reteaching uses the same confident custom motion, never similar words alone',()=>{
  const first={...gesture,label:id}, second={...gesture,label:'custom-012345abcdef',vector:axis(5)}
  assert.equal(matchGesture(axis(4),[first,second]),first)
  assert.equal(matchGesture(axis(4),[second]),null)
  assert.equal(matchGesture(axis(4),[{...first,label:'hello'}]),null)
  assert.equal(matchGesture(axis(4),[first,{...second,vector:axis(4)}]),null)
})
test('writing help skips kept wording and private IDs, including alternate matches',()=>{
  const entries=[{...item,label:id,kept:'device'}]
  assert.equal(usesLocalRecord(entries,item.text),true)
  assert.equal(usesLocalRecord(entries,'Tomorrow. '+item.text),true)
  assert.equal(usesLocalRecord(entries,'Rewritten.',[],id),true)
  assert.equal(usesLocalRecord(entries,'hello',[{index:0,choices:[{label:'hello'},{label:id}]}]),true)
  assert.equal(usesLocalRecord(entries,'Unrelated words.'),false)
  assert.equal(usesLocalRecord([{...item,label:'hello'}],item.text),false)
})

function fixture() {
  const store=disk()
  const prefs=Object.create(Preferences.prototype)
  const calls=[]
  const remote=[{...gesture,label:id,expires:2e10}]
  const local=new BrowserPhrases('one',()=>store)
  Object.assign(prefs,{local,remote,change:()=>{},run:job=>job(),request:async(method,data)=>{
    calls.push([method,data])
    if(method==='DELETE')prefs.remote=[]
  }})
  return {store,prefs,local,calls}
}
test('local updates preserve a pattern and never hand the phrase back to server storage',async()=>{
  const {prefs,local,calls}=fixture()
  const change={label:id,text:'New words.',tone:'calm'}
  assert.equal(await prefs.save(change,true),'device')
  assert.deepEqual(calls,[['GET',undefined],['DELETE',{label:id}]])
  assert.deepEqual(local.read().get(id).vector,gesture.vector)
  await assert.rejects(prefs.save(change,false),/Keep on this device/)
  assert.equal(calls.filter(([method])=>method==='POST').length,0)
  await prefs.remove(id)
  assert.equal(local.read().size,0)
  assert.deepEqual(calls.at(-1),['DELETE',{label:id}])
})
test('a failed migration preserves the original and offers a retry',async()=>{
  const {prefs,local,store,calls}=fixture()
  const entry=prefs.remote[0]
  const original=prefs.request
  prefs.request=async method=>{if(method==='DELETE')throw Error('offline')}
  await assert.rejects(prefs.move(entry),/offline/)
  assert.equal(local.read().size,0)
  prefs.request=original
  store.setItem=()=>{throw Error('full')}
  await assert.rejects(prefs.move(entry),/unchanged/)
  assert.equal(local.read().size,0)
  assert.equal(calls.some(([method])=>method==='DELETE'),false)
  assert.deepEqual(prefs.remote,[entry])
})
test('Delete retains a retryable entry if the server did not acknowledge it',async()=>{
  const {prefs,local}=fixture()
  local.put(id,gesture)
  prefs.request=async()=>{throw Error('try again')}
  await assert.rejects(prefs.remove(id),/try again/)
  assert.equal(local.read().size,1)
})
