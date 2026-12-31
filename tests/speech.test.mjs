import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Player,COMPARISON,SOUND,UNCLEAR,soundFrom} from '../public/speech.mjs'

const events=[]
const words='You did that all by yourself.'
class Audio {
  state='suspended'
  resume() {events.push('resume'); this.state='running'; return Promise.resolve()}
  createBuffer() { return 'silent' }
  createBufferSource() {
    return {connect(){},disconnect(){},stop(){},start(){events.push(this.buffer);queueMicrotask(()=>this.onended())}}
  }
  async decodeAudioData(bytes) {return bytes}
}
globalThis.AudioContext=Audio
test('one user action unlocks playback before I/O, same text for every delivery',async()=>{
  const calls=[]
  globalThis.fetch = async (url,init)=>{
    assert.equal(url,'/api/speak')
    events.push('fetch')
    const data=JSON.parse(init.body)
    calls.push(data)
    return {ok:true, headers:new Headers({'Content-Type':'audio/wav'}),arrayBuffer:async()=>data.tone}
  }
  const play=new Player().play(words,COMPARISON,()=>{})
  assert.deepEqual(events,['resume','silent'])
  assert.ok(await play)
  assert.deepEqual(events.slice(2),['fetch','fetch','fetch','happy','playful','sad'])
  assert.deepEqual(calls,['happy','playful','sad'].map(tone=>({tone,text:words})))
})
test('stop discards an in-flight reply',async()=>{
  const p = new Player()
  globalThis.fetch = async ()=>{p.stop(); return {ok:true,headers:new Headers({'Content-Type':'audio/wav'}),arrayBuffer:async()=>'stale'}}
  assert.equal(await p.play(words,['happy'],()=>{}),false)
  assert.equal(events.includes('stale'),false)
})
test('word focus is an offset and never inserted into the spoken text',async()=>{
  const calls=[]
  globalThis.fetch=async(url,options)=>{
    calls.push(JSON.parse(options.body))
    return {ok:true,headers:new Headers({'Content-Type':'audio/wav'}),arrayBuffer:async()=>'voice'}
  }
  const text='Thank you so much.'
  assert.ok(await new Player().play(text,COMPARISON,()=>{},false,2))
  assert.deepEqual(calls,COMPARISON.map(tone=>({text,tone,keyword:2})))
})
test('device-only playback starts within the trusted action without a fetch',async()=>{
  const p=new Player(), played=[]
  p.expressive=false
  globalThis.SpeechSynthesisUtterance=class {constructor(text){this.text=text}}
  globalThis.speechSynthesis={cancel(){},getVoices:()=>[{lang:'en-US',localService:true}],speak(u){played.push(u.text);u.onend()}}
  const result=p.play(words,['calm'],()=>{})
  assert.deepEqual(played,[words])
  assert.ok(await result)
})
test('silent preview plays no source and Speak reuses its exact decoded buffer',async()=>{
  events.length=0
  const p=new Player(), buffers=[]
  globalThis.fetch=async()=>{
    const data={index:buffers.length}
    buffers.push(data)
    return {ok:true, headers:new Headers({'Content-Type':'audio/wav','X-Word-Times':'{"words":[[0,150]],"focus":0}'}),arrayBuffer:async()=>data}
  }
  let preview
  await p.play('Hello',['calm'],()=>{},false,0,true,c=>{preview=c[0]})
  assert.deepEqual(events,[])
  assert.deepEqual(preview.timing.words,[[0,150]])
  await p.play('Hello',['calm'],()=>{},false,0)
  assert.equal(events.at(-1),preview.buffer)
  assert.equal(buffers.length,1)
  await p.play('Hello',['calm'],()=>{},false,null,true)
  assert.equal(buffers.length,2)
})
test('clearing an unspoken emphasis keeps the exact preview for Speak',async()=>{
  const p=new Player(), text='I paid $1,000.'
  let preview, calls=0
  globalThis.fetch=async()=>({
    ok:true, headers:new Headers({'Content-Type':'audio/wav','X-Word-Times':'{"focus":null}'}),
    arrayBuffer:async()=>({id:++calls})
  })
  await p.play(text,['happy'],()=>{},false,3,true,clips=>{preview=clips[0]})
  assert.equal(preview.timing.focus,null)
  await p.play(text,['happy'],()=>{},false,null)
  assert.equal(events.at(-1),preview.buffer)
  assert.equal(calls,1)
})
test('marks nobody sees in pasted text neither reach the voice nor shift its words',async()=>{
  const calls=[]
  globalThis.fetch=async(url,options)=>{
    calls.push(JSON.parse(options.body).text)
    return {ok:true,headers:new Headers({'Content-Type':'audio/wav'}),arrayBuffer:async()=>'voice'}
  }
  let shown
  await new Player().play('\uFEFFSee you to\u00ADmorrow\u200B.',['calm'],()=>{},false,2,false,clips=>{shown=clips[0].text})
  assert.deepEqual([...calls,shown],['See you tomorrow.','See you tomorrow.'])
})
test('text the voice cannot read is not called an outage',async()=>{
  globalThis.fetch=async()=>({ok:false,status:422})
  await assert.rejects(new Player().play('Add 1/2 cup.',['calm'],()=>{}),{message:UNCLEAR+' Or tap Device voice.'})
  await assert.rejects(new Player().play('Add 1/2 cup.',['calm'],()=>{},false,null,true),{message:UNCLEAR})
  globalThis.fetch=async()=>({ok:false,status:503})
  await assert.rejects(new Player().play('Add a cup.',['calm'],()=>{}),/^Error: Expressive voice unavailable[.] Tap Device voice/)
})
test('a late decode after a slider change cannot replace or play the new preview',async()=>{
  const p=new Player(), stale={}, fresh={}
  let started, release, shown
  const decoding=new Promise(resolve=>{started=resolve})
  p.ctx=new Audio()
  p.ctx.decodeAudioData=async bytes=>{
    if(bytes===fresh)return fresh
    started()
    return new Promise(resolve=>{release=resolve})
  }
  globalThis.fetch=async(url,init)=>({
    ok:true, headers:new Headers({'Content-Type':'audio/wav'}),
    arrayBuffer:async()=>JSON.parse(init.body).speed===1.2 ? fresh : stale
  })
  const old=p.play(words,['calm'],()=>{})
  await decoding
  p.stop()
  p.sound={...SOUND,speed:1.2}
  await p.play(words,['calm'],()=>{},false,null,true,clips=>{shown=clips[0].buffer})
  release(stale)
  assert.equal(await old,false)
  await p.play(words,['calm'],()=>{})
  assert.equal(events.includes(stale),false)
  assert.equal(shown,fresh)
  assert.equal(events.at(-1),shown)
})
test('only changed voice settings are sent, and each change makes new audio',async()=>{
  const p=new Player(), calls=[]
  globalThis.fetch=async(url,options)=>{
    calls.push(JSON.parse(options.body))
    return {ok:true,headers:new Headers({'Content-Type':'audio/wav'}),arrayBuffer:async()=>'voice'}
  }
  const say=()=>p.play('Hello',['calm'],()=>{})
  await say()
  p.sound={...SOUND,voice:'low',speed:.9}
  await say()
  await say()
  p.setVolume(.4)
  await say()
  p.sound=soundFrom({strength:0,volume:.4})
  await say()
  p.sound=SOUND
  await say()
  assert.deepEqual(calls,[{},{voice:'low',speed:.9},{strength:0},{}].map(extra=>({text:'Hello',tone:'calm',...extra})))
})
test('a chosen volume is applied to playback and follows the slider',async()=>{
  const levels=[], p=new Player()
  Audio.prototype.createGain=()=>{const node={gain:{value:1},connect(){},disconnect(){}};levels.push(node.gain);return node}
  globalThis.fetch=async()=>({ok:true,headers:new Headers({'Content-Type':'audio/wav'}),arrayBuffer:async()=>'voice'})
  p.setVolume(.25)
  await p.play('Hello',['calm','sad'],()=>{})
  assert.deepEqual(levels.map(level=>level.value),[.25,.25])
  assert.equal(p.gain,null)
  delete Audio.prototype.createGain
})
test('damaged or out-of-range saved settings fall back one by one',()=>{
  assert.deepEqual(soundFrom(null),SOUND)
  assert.deepEqual(soundFrom({voice:'EN_M1',strength:140,speed:'1',pitch:NaN,volume:0}),SOUND)
  assert.deepEqual(soundFrom({voice:'middle',strength:49.6,speed:1.2,pitch:-3,volume:.1,extra:1}),{voice:'middle',strength:50,speed:1.2,pitch:-3,volume:.1})
})
test('the device voice follows speed, pitch and volume',async()=>{
  const p=new Player(), said=[]
  p.expressive=false
  p.sound={...SOUND,speed:.8,pitch:-3,volume:.5}
  globalThis.SpeechSynthesisUtterance=class {constructor(text){this.text=text}}
  globalThis.speechSynthesis={cancel(){},getVoices:()=>[{lang:'en-US',localService:true}],speak(u){said.push([u.rate,u.pitch,u.volume].map(v=>Math.round(v*100)/100));u.onend()}}
  assert.ok(await p.play('Hello',['calm'],()=>{}))
  assert.deepEqual(said,[[.77,.84,.5]])
})
test('an iPhone on silent: Speak asks for a playback session within the tap, a preview does not',async()=>{
  const old=Object.getOwnPropertyDescriptor(globalThis,'navigator'), session={type:'auto'}
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{audioSession:session}})
  try{
    globalThis.fetch=async()=>({ok:true,headers:new Headers({'Content-Type':'audio/wav'}),arrayBuffer:async()=>'voice'})
    const p=new Player()
    assert.ok(await p.play(words,['calm'],()=>{},false,null,true))
    assert.equal(session.type,'auto')
    const spoken=p.play(words,['calm'],()=>{})
    assert.equal(session.type,'playback')
    assert.ok(await spoken)
    session.type='auto'
    const device=new Player()
    device.expressive=false
    globalThis.SpeechSynthesisUtterance=class {constructor(text){this.text=text}}
    globalThis.speechSynthesis={cancel(){},getVoices:()=>[{lang:'en-US',localService:true}],speak(u){u.onend()}}
    assert.ok(await device.play(words,['calm'],()=>{}))
    assert.equal(session.type,'playback')
  }finally{
    if(old)Object.defineProperty(globalThis,'navigator',old)
    else delete globalThis.navigator
  }
})
