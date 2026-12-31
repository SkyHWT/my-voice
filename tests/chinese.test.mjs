import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Player,COMPARISON,SOUND} from '../public/speech.mjs'
import {chinesePhrases,chineseVoice,hasChinese,NO_CHINESE} from '../public/chinese.mjs'

const en={lang:'en-US',localService:true}
const remote={lang:'zh-CN',localService:false}
const zh={lang:'zh-Hans-CN',localService:true}
function device(voices=[en,remote,zh]){
  const said=[], network=[]
  globalThis.fetch=url=>{network.push(url); throw Error('No network')}
  globalThis.AudioContext=class{ constructor(){throw Error('No audio context needed')} }
  globalThis.SpeechSynthesisUtterance=class{ constructor(text){this.text=text} }
  globalThis.speechSynthesis={
    getVoices:()=>voices,cancel(){},
    speak(u){said.push(u); u.onend()}
  }
  return {said,network}
}

test('Han anywhere selects Chinese, including supplementary characters',()=>{
  assert.ok(hasChinese('Hi, 你！'))
  assert.ok(hasChinese('𠮷'))
  assert.equal(hasChinese('Well… really?! — yes.'),false)
})

test('a local zh voice is required, even with a remote Chinese or local English voice',async()=>{
  const voices=[en,remote,{lang:'zh-TW'}], {said,network}=device(voices)
  const p=new Player()
  assert.equal(chineseVoice(),undefined)
  for(const local of [true,false]){
    await assert.rejects(p.play('你可真行！',['happy'],()=>{},local),{message:NO_CHINESE})
  }
  assert.deepEqual(said,[])
  assert.deepEqual(network,[])
  const tw={lang:'zh-TW',localService:true}
  voices.push(tw)
  assert.equal(chineseVoice(),tw)
  assert.deepEqual(said,[])  // A newly available voice must never retry on its own.
  assert.ok(await p.play('你可真行！',['calm'],()=>{}))
  assert.equal(said[0].voice,tw)
  globalThis.speechSynthesis.getVoices=()=>{throw Error('Not allowed')}
  assert.equal(chineseVoice(),undefined)
  delete globalThis.speechSynthesis
  assert.equal(chineseVoice(),undefined)
  await assert.rejects(p.play('你',['calm'],()=>{}),{message:NO_CHINESE})
})

test('six distinct deliveries start synchronously on a local voice, with no English request',async()=>{
  const {said,network}=device(), p=new Player(), text='Hi 你可真行！'
  p.sound={...SOUND,volume:.4}
  for(const tone of ['calm','happy','gentle','playful','sad','angry']){
    const count=said.length, playing=p.play(text,[tone],()=>{})
    assert.equal(said.length,count+1)
    assert.ok(await playing)
  }
  assert.ok(said.every(u=>u.text===text && u.voice===zh && u.lang===zh.lang && u.volume===.4))
  assert.equal(new Set(said.map(u=>u.rate)).size,6)
  assert.equal(new Set(said.map(u=>u.pitch)).size,6)
  await assert.rejects(p.play(text,['calm'],()=>{},false,null,true),/pitch curve/)
  assert.equal(said.length,6)
  assert.deepEqual(network,[])
})

test('one comparison gives three renditions of the same Chinese text',async()=>{
  const {said,network}=device(), p=new Player(), text='我喜欢你。', shown=[]
  p.expressive=false
  assert.ok(await p.play(text,COMPARISON,()=>{},false,null,false,(clips,tone)=>shown.push(tone)))
  assert.deepEqual(shown,COMPARISON)
  assert.deepEqual(said.map(u=>u.text),[text,text,text])
  assert.equal(new Set(said.map(u=>u.rate)).size,3)
  assert.equal(new Set(said.map(u=>u.pitch)).size,3)
  assert.deepEqual(network,[])
})

test('exclamations, dashes and ellipses give progressively longer gaps',async t=>{
  const text='你！可——真……行！'
  const phrases=chinesePhrases(text)
  assert.deepEqual(phrases.map(part=>part.text),['你！','可——','真……','行！'])
  const [short,medium,long,last]=phrases.map(part=>part.pause)
  assert.ok(short>0 && short<medium && medium<long && last===0)
  for(const line of ['我……其实，一直很喜欢你。','…你好！……','“谢谢！” 再见。','Hi! 你...真--行!']){
    assert.equal(chinesePhrases(line).map(part=>part.text).join(''),line)
  }
  const {said}=device(), p=new Player()
  t.mock.timers.enable({apis:['setTimeout']})
  const result=p.play(text,['angry'],()=>{})
  for(const [i,gap] of [short,medium,long].entries()){
    t.mock.timers.tick(gap-1)
    await Promise.resolve()
    assert.equal(said.length,i+1)
    t.mock.timers.tick(1)
    await Promise.resolve()
    assert.equal(said.length,i+2)
  }
  assert.ok(await result)
  assert.equal(said.map(u=>u.text).join(''),text)
})

test('Stop during a pause or a pending utterance cancels every remaining phrase and tone',async t=>{
  const {said}=device(), p=new Player()
  t.mock.timers.enable({apis:['setTimeout']})
  for(const pending of [false,true]){
    if(pending)globalThis.speechSynthesis.speak=u=>said.push(u)
    const result=p.play('你可——真行！',COMPARISON,()=>{})
    p.stop()
    if(pending)said.at(-1).onend()
    assert.equal(await result,false)
    t.mock.timers.tick(3000)
    await Promise.resolve()
  }
  assert.deepEqual(said.map(u=>u.text),['你可——','你可——'])
})
