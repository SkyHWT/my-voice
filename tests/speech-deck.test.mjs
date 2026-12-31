import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Player,SOUND} from '../public/speech.mjs'
import {SpeechDeck} from '../public/speech-deck.mjs'
import {VoiceQuota} from '../public/voice-quota.mjs'

const lines=Array.from({length:25},(_,i)=>({text:'Line '+(i+1)+'.',tone:i%2?'calm':'playful'}))
const wav=data=>({ok:true,headers:new Headers({'Content-Type':'audio/wav'}),arrayBuffer:async()=>data})
const turn=()=>new Promise(resolve=>setImmediate(resolve))
let minute=0

// Each trial has a fresh minute, its own fake browser and no network or audio.
function trial(t) {
  const f={now:++minute*120000,network:{onLine:true},requests:[],sources:[],played:[],device:[],shown:[],reply:wav}
  t.mock.method(Date,'now',()=>f.now)
  function install(name,value) {
    const original=Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis,name,{configurable:true,value})
    t.after(()=>original ? Object.defineProperty(globalThis,name,original) : delete globalThis[name])
  }
  install('navigator',f.network)
  install('indexedDB',undefined)
  install('fetch',async (url,init)=>{
    assert.equal(url,'/api/speak')
    const payload=JSON.parse(init.body)
    f.requests.push(payload)
    return f.reply(payload,init.signal)
  })
  install('AudioContext',class {
    state='suspended'
    async resume(){this.state='running'}
    async decodeAudioData(bytes){return {payload:bytes}}
    createBuffer(){return {silent:true}}
    createBufferSource(){
      const source={
        connect(){},disconnect(){},
        stop(){queueMicrotask(()=>this.onended())},
        start(){
          if(!this.buffer.silent)f.played.push(this.buffer)
          if(this.buffer.silent || !f.hold)queueMicrotask(()=>this.onended())
        }
      }
      f.sources.push(source)
      return source
    }
  })
  install('SpeechSynthesisUtterance',class {constructor(text){this.text=text}})
  install('speechSynthesis',{
    cancel(){},
    getVoices:()=>['en-US','zh-CN'].map(lang=>({lang,localService:true})),
    speak(u){f.device.push([u.text,u.lang]);queueMicrotask(()=>u.onend())}
  })
  const deck=f.deck=new SpeechDeck(new Player())
  f.say=(line,stronger=false)=>deck.say(line,stronger,()=>{},(clips,tone)=>{
    if(tone && clips.length)f.shown.push(clips[0])
  })
  t.after(()=>deck.stop())
  return f
}

test('only the current and next two lines are prepared, silently, with a sliding cache',async t=>{
  const f=trial(t)
  await f.deck.prepare(lines)
  await f.deck.prepare(lines)
  assert.deepEqual(f.requests,lines.slice(0,3))
  assert.deepEqual(f.sources,[])
  assert.deepEqual(f.device,[])
  for(const [i,line] of lines.slice(0,2).entries()){
    assert.ok(await f.say(line))
    assert.equal(f.shown[i].buffer,f.played[i])
    assert.deepEqual(f.played[i].payload,line)
    await f.deck.prepare(lines.slice(i+1))
    assert.deepEqual(f.requests,lines.slice(0,i+4))
    assert.equal(f.played.length,i+1)
  }
  await f.deck.prepare([])
  assert.equal(f.deck.clips.size,0)
})

test('a double tap joins an unfinished preparation once and never queues another line',async t=>{
  const f=trial(t), pending=Promise.withResolvers()
  f.reply=()=>pending.promise
  f.deck.prepare([lines[0]])
  const first=f.say(lines[0])
  assert.equal(await f.say(lines[1]),false)
  pending.resolve(wav(lines[0]))
  assert.ok(await first)
  assert.deepEqual(f.requests,[lines[0]])
  assert.equal(f.played.length,1)
  assert.deepEqual(f.device,[])
})

for(const background of [true,false]){
  test('stop discards a late '+(background?'prefetch':'foreground reply')+' without a fallback',async t=>{
    const f=trial(t), pending=Promise.withResolvers()
    f.reply=()=>pending.promise // Deliberately ignore abort.
    if(background)f.deck.prepare([lines[0]])
    const first=f.say(lines[0])
    await turn()
    assert.equal(f.requests.length,1)
    f.deck.stop()
    pending.resolve(wav(lines[0]))
    assert.equal(await first,false)
    assert.deepEqual([f.played,f.device,f.shown],[[],[],[]])
  })
}

test('stop during audio ends the active line and does not replay it on device',async t=>{
  const f=trial(t)
  f.hold=true
  const first=f.say(lines[0])
  await turn()
  assert.equal(f.played.length,1)
  assert.equal(await f.say(lines[0]),false)
  f.deck.stop()
  assert.equal(await first,false)
  assert.equal(f.played.length,1)
  assert.deepEqual(f.device,[])
})

test('offline playback uses a ready buffer first, then the local voice',async t=>{
  const f=trial(t)
  await f.deck.prepare([lines[0]])
  f.network.onLine=false
  f.deck.prepare(lines)
  assert.ok(await f.say(lines[0]))
  assert.ok(await f.say(lines[1]))
  assert.deepEqual(f.requests,[lines[0]])
  assert.equal(f.played.length,1)
  assert.deepEqual(f.device,[[lines[1].text,'en-US']])
})

test('a failed preparation is asked for once more, then the device voice takes over',async t=>{
  const f=trial(t)
  f.reply=()=>{throw TypeError('offline')}
  await f.deck.prepare([lines[0]])
  assert.deepEqual(f.device,[])
  assert.ok(await f.say(lines[0]))
  f.reply=()=>({ok:false,status:503})
  assert.ok(await f.say(lines[1]))
  assert.deepEqual(f.requests,[lines[0],lines[0],lines[1]])
  assert.deepEqual(f.device,lines.slice(0,2).map(line=>[line.text,'en-US']))
  assert.equal(f.played.length,0)
})

test('a short fault while preparing does not change the voice of that line',async t=>{
  const f=trial(t)
  f.reply=()=>({ok:false,status:503})
  await f.deck.prepare([lines[0]])
  f.reply=wav
  assert.ok(await f.say(lines[0]))
  assert.deepEqual(f.requests,[lines[0],lines[0]])
  assert.deepEqual(f.played.map(buffer=>buffer.payload),[lines[0]])
  assert.deepEqual(f.device,[])
})

test('a line this voice cannot read is reported early and not asked for again',async t=>{
  const f=trial(t), line={text:'Add 1/2 cup.',tone:'calm'}
  f.reply=()=>({ok:false,status:422})
  await f.deck.prepare([line,lines[0]])
  assert.equal(f.deck.unclear(line),true)
  f.reply=wav
  assert.ok(await f.say(line))
  assert.equal(f.requests.length,2)
  assert.deepEqual(f.device,[[line.text,'en-US']])
})

test('a preparation that timed out goes straight to the device voice',async t=>{
  const f=trial(t)
  t.mock.timers.enable({apis:['setTimeout']})
  f.reply=(payload,signal)=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))
  const ready=f.deck.prepare([lines[0]])
  await turn()
  t.mock.timers.tick(8000)
  await ready
  t.mock.timers.reset()
  assert.ok(await f.say(lines[0]))
  assert.deepEqual(f.requests,[lines[0]])
  assert.deepEqual(f.device,[[lines[0].text,'en-US']])
})

test('Chinese skips the English service during preparation and playback',async t=>{
  const f=trial(t), line={text:'Hello 你好',tone:'happy'}
  await f.deck.prepare([line])
  assert.deepEqual(f.device,[])
  assert.ok(await f.say(line))
  assert.deepEqual(f.device,[[line.text,'zh-CN']])
  assert.deepEqual(f.requests,[])
})

test('a stronger gesture keeps the chosen tone and leaves normal cached audio intact',async t=>{
  const f=trial(t), first=lines[0]
  await f.deck.prepare(lines.slice(0,2))
  assert.ok(await f.say(first,true))
  assert.ok(await f.say(first))
  assert.ok(await f.say(lines[1]))
  const strong={...first,strength:100}
  assert.deepEqual(f.requests,[first,lines[1],strong])
  assert.deepEqual(f.played.map(buffer=>buffer.payload),[strong,first,lines[1]])
  assert.deepEqual(f.deck.composer.sound,SOUND)
})

test('quota rolls at exactly 60 seconds per request and reserves six places for taps',()=>{
  const q=new VoiceQuota()
  for(let i=0;i<18;i++)assert.ok(q.take(true,i*1000))
  assert.equal(q.take(true,18000),false)
  for(let i=18;i<24;i++)assert.ok(q.take(false,i*1000))
  assert.equal(q.take(false,59999),false)
  assert.ok(q.take(false,60000))
  assert.equal(q.take(false,60000),false)
  assert.equal(q.take(true,66999),false)
  assert.ok(q.take(true,67000))
})

test('18 background downloads leave six real taps before automatic device fallback',async t=>{
  const f=trial(t)
  for(let i=0;i<=18;i+=3)await f.deck.prepare(lines.slice(i))
  assert.deepEqual(f.requests,lines.slice(0,18))
  assert.deepEqual(f.sources,[])
  for(const line of lines.slice(18))assert.ok(await f.say(line))
  assert.deepEqual(f.requests,lines.slice(0,24))
  assert.deepEqual(f.device,[[lines[24].text,'en-US']])
  f.now+=60000
  await f.deck.prepare([lines[24]])
  assert.deepEqual(f.requests,lines)
})

test('a server 429 suppresses further requests for a minute, even on a tap',async t=>{
  const f=trial(t)
  f.reply=()=>({status:429,json:async()=>({error:'Try again in a minute.'})})
  assert.ok(await f.say(lines[0]))
  f.reply=wav
  f.now+=59999
  assert.ok(await f.say(lines[1]))
  assert.deepEqual(f.requests,[lines[0]])
  assert.equal(f.device.length,2)
  f.now++
  assert.ok(await f.say(lines[2]))
  assert.deepEqual(f.requests,[lines[0],lines[2]])
})

test('a failed boost still plays the prepared line without a false strength label',async t=>{
  const f=trial(t), boosts=[]
  await f.deck.prepare([lines[0]])
  f.reply=()=>({ok:false,status:503})
  const report=(clips,tone,boosted)=>{if(tone)boosts.push(boosted)}
  assert.ok(await f.deck.say(lines[0],true,()=>{},report))
  f.network.onLine=false
  assert.ok(await f.deck.prepare([lines[0]]))
  assert.ok(await f.deck.say(lines[0],true,()=>{},report))
  assert.equal(f.requests.length,2)
  assert.equal(f.played.length,2)
  assert.deepEqual(f.device,[])
  assert.deepEqual(boosts,[false,false])
})

test('after a failed preparation and missing device voice, the same line can be retried',async t=>{
  const f=trial(t)
  f.reply=()=>({ok:false,status:503})
  globalThis.speechSynthesis.getVoices=()=>[]
  await f.deck.prepare(lines)
  await assert.rejects(f.say(lines[0]),/No local English/)
  f.reply=wav
  assert.ok(await f.say(lines[0]))
  assert.equal(f.played.length,1)
  // Three prepared, one more when the line was due, one for the second press.
  assert.equal(f.requests.length,5)
})
