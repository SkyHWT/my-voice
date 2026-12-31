import {hasChinese,chineseVoice,chinesePhrases,NO_CHINESE} from './chinese.mjs'
import {reserveVoice,busyMinute} from './voice-quota.mjs'

export const COMPARISON = Object.freeze(['happy','playful','sad'])
export const DEMO = 'Thank you so much.'
const tuning = {calm:[.96,1], happy:[1.07,1.12], gentle:[.92,1.03], playful:[1.02,1.17], sad:[.83,.86], angry:[1.09,.92]}
export const label = t=>t[0].toUpperCase()+t.slice(1)
// The listener's choices on top of a tone. Only changed ones leave this page,
// and the volume never does.
export const SOUND = Object.freeze({voice:'high',strength:75,speed:1,pitch:0,volume:1})
const RANGES = {strength:[0,100],speed:[.8,1.2],pitch:[-3,3],volume:[.1,1]}
export function soundFrom(saved) {
  const sound={...SOUND}
  if (['high','middle','low'].includes(saved?.voice)) sound.voice=saved.voice
  for (const [name,[low,high]] of Object.entries(RANGES)) {
    const value=saved?.[name]
    if (typeof value==='number' && value>=low && value<=high) sound[name]=name==='strength' ? Math.round(value) : value
  }
  return sound
}
// Pasted text can hold marks that nobody sees, even inside a word.
export const visible = text=>text.replace(/\p{Cf}/gu,'')
export const UNCLEAR = 'This voice can’t read part of this. Write dates, fractions and signs in words.'
const pause = ms=>new Promise(resolve=>setTimeout(resolve,ms))
const synth = ()=>globalThis.speechSynthesis
// An iPhone's silent switch also mutes Web Audio, unless the page asks for a
// playback session. Ask only once someone chooses to speak.
let listening=false
export const setListening = on=>{listening=on}
function aloud() {
  // Playback alone would end a microphone that is open for a conversation.
  try { if(globalThis.navigator?.audioSession)navigator.audioSession.type=listening?'play-and-record':'playback' }
  catch { /* Keep the browser's own choice. */ }
}
function deviceVoice() {
  return synth()?.getVoices().find(v=>v.localService && /^en[-_]/i.test(v.lang))
}
// Anything that listens must stop before we make a sound, and may go on afterward.
let sounding=0
function sound(change) {
  sounding+=change
  globalThis.dispatchEvent?.(new CustomEvent('my-voice-playback',{detail:sounding>0}))
}
export class Player {
  source = null
  ctx = null
  current = null
  expressive = true
  sound = SOUND
  gain = null

  stop() {
    this.current?.abort()
    this.current = null
    this.source?.stop()
    this.source = null
    synth()?.cancel()
  }

  // Call synchronously in a trusted button event. WebKit needs a running context
  // before the first fetch. Use the same context for the entire comparison.
  unlock() {
    const Audio = globalThis.AudioContext || globalThis.webkitAudioContext
    if (!Audio) throw Error('device')
    aloud()
    this.ctx ??= new Audio()
    const promise = this.ctx.resume()
    const silent = this.ctx.createBufferSource()
    silent.buffer = this.ctx.createBuffer(1,1,this.ctx.sampleRate)
    silent.connect(this.ctx.destination)
    silent.onended = ()=>silent.disconnect()
    silent.start()
    return promise
  }

  setVolume(volume) {
    this.sound={...this.sound,volume}
    if (this.gain) this.gain.gain.value=volume
  }

  prepared = new Map()
  key = null
  clear(){
    this.prepared.clear()
    this.key=null
  }
  clipKey(text,keyword){
    const {voice,strength,speed,pitch}=this.sound
    return JSON.stringify([text,keyword,voice,strength,speed,pitch])
  }
  async fetchClip(text,tone,keyword,task,background=false){
    if(hasChinese(text))throw Error('device')
    const id=this.clipKey(text,keyword)
    if(this.key!==id){this.clear();this.key=id}
    if(this.prepared.has(tone))return this.prepared.get(tone)
    const {volume,...settings}=this.sound
    const changed=Object.fromEntries(Object.entries(settings).filter(([name,value])=>value!==SOUND[name]))
    const shown=visible(text), payload={text:shown,tone,...changed}
    if(Number.isInteger(keyword))payload.keyword=keyword
    const allowed=await reserveVoice(background,task.signal)
    if(task.signal.aborted)return
    if(!allowed)throw Error('Try again in a minute.')
    const r=await fetch('/api/speak',{method:'POST',signal:task.signal,
      headers:{'Content-Type':'application/json','X-My-Voice':'1'},body:JSON.stringify(payload)})
    if(r.status===429){busyMinute();throw Error((await r.json()).error)}
    if(r.status===422)throw Error(UNCLEAR)
    if(!r.ok||!r.headers.get('Content-Type')?.startsWith('audio/wav'))throw Error('device')
    const timing=JSON.parse(r.headers.get('X-Word-Times')||'null')
    const bytes=await r.arrayBuffer()
    if(task.signal.aborted)return
    const buffer=await this.ctx.decodeAudioData(bytes)
    if(task.signal.aborted || this.key!==id || this.clipKey(text,keyword)!==id)return
    const clip={buffer,tone,timing,text:shown}
    this.prepared.set(tone,clip)
    return clip
  }
  // A preview decodes audio without unlocking or connecting a source.
  // The next Speak action reuses the exact AudioBuffer objects.
  async play(text,tones,notify,local=false,keyword=null,preview=false,show=()=>{}) {
    this.stop()
    const task=this.current=new AbortController()
    const done=()=>task.signal.aborted
    const Audio=globalThis.AudioContext||globalThis.webkitAudioContext
    const chinese=hasChinese(text)
    const device=chinese||local||!this.expressive||!Audio
    let deadline
    if(!preview)sound(1)
    try{
      let clips=[]
      if(device&&preview)throw Error('no curve')
      if(device)aloud()
      if(!device){
        if(preview)this.ctx??=new Audio()
        else {
          const ready=this.unlock()
          await Promise.race([ready,pause(1800)])
          if(this.ctx.state!=='running')throw Error('device')
        }
        if(done())return false
        notify(preview?'Preparing a silent preview…':'Preparing speech…')
        deadline=setTimeout(()=>task.abort('timeout'),12000)
        clips=await Promise.all(tones.map(tone=>this.fetchClip(text,tone,keyword,task)))
        clearTimeout(deadline)
        if(done()&&task.signal.reason==='timeout')throw Error('timeout')
        if(done() || clips.some(c=>!c) || this.key!==this.clipKey(text,keyword))return false
        // The editor clears an unspoken selection (e.g. "000" in "$1,000").
        // Keep exactly the previewed buffers under that same cleared selection.
        if(keyword!==null && clips.some(c=>c.timing && c.timing.focus!==keyword)){
          this.clear()
          this.key=this.clipKey(text,null)
          for(const clip of clips)this.prepared.set(clip.tone,clip)
        }
        show(clips,null)
        if(preview)return true
      }
      for(let i=0;i<tones.length;i++){
        if(done())return false
        const tone=tones[i]
        const title=(tones.length===1?'':(i+1)+' of '+tones.length+' · ')+label(tone)
        show(clips,tone)
        if(device){
          notify(title+' · Device voice · No pitch curve available.')
          await this.sayLocal(text,tone,task.signal)
        }else{
          notify(title+' · Expressive')
          await new Promise(resolve=>{
            const node=this.source=this.ctx.createBufferSource()
            node.buffer=clips[i].buffer
            const gain=this.gain=this.ctx.createGain?.() ?? null
            if(gain){
              gain.gain.value=this.sound.volume
              gain.connect(this.ctx.destination)
            }
            node.connect(gain ?? this.ctx.destination)
            node.onended=()=>{
              node.disconnect()
              gain?.disconnect()
              if(this.source===node)this.source=this.gain=null
              resolve()
            }
            node.start()
          })
        }
        if(i<tones.length-1&&!done())await pause(360)
      }
      return !done()
    }catch(error){
      if(done()&&task.signal.reason!=='timeout')return false
      task.abort()
      if(chinese && !preview)throw Error(error?.message===NO_CHINESE ? NO_CHINESE : 'The Chinese voice could not play this line.')
      if(device)throw Error(preview?'Device voice has no pitch curve.':'No local English voice is available. Show your message instead.')
      if(error.message===UNCLEAR)throw Error(UNCLEAR+(preview?'':' Or tap Device voice.'))
      const message=error.message?.includes('minute')?error.message:'Expressive voice unavailable.'
      throw Error(message+(preview?' Preview unavailable.':' Tap Device voice to continue.'))
    }finally{
      clearTimeout(deadline)
      if(this.current===task)this.current=null
      if(!preview)sound(-1)
    }
  }

  async sayLocal(text,tone,signal) {
    const chinese=hasChinese(text), voice=chinese ? chineseVoice() : deviceVoice()
    if(!voice)throw Error(chinese ? NO_CHINESE : 'No local voice')
    const phrases=chinese ? chinesePhrases(text) : [{text}]
    for(const part of phrases){
      if(signal.aborted)return
      await new Promise((resolve,reject)=>{
        const utterance = new SpeechSynthesisUtterance(part.text)
        utterance.voice = voice
        utterance.lang = voice.lang
        const [rate,pitch]=tuning[tone], {speed,pitch:semitones,volume}=this.sound
        utterance.rate=rate*speed
        utterance.pitch=Math.min(2,pitch*2**(semitones/12))
        utterance.volume=volume
        let timer
        const finish=()=>{
          clearTimeout(timer)
          signal.removeEventListener('abort',finish)
          resolve()
        }
        utterance.onend=()=>{
          if(part.pause && !signal.aborted)timer=setTimeout(finish,part.pause)
          else finish()
        }
        utterance.onerror=reject
        signal.addEventListener('abort',finish,{once:true})
        synth().speak(utterance)
      })
    }
  }
}
