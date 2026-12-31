import {Player,UNCLEAR} from './speech.mjs'
import {hasChinese} from './chinese.mjs'

const key=line=>JSON.stringify([line.text,line.tone])
const offline=()=>globalThis.navigator?.onLine===false

// Keep a single context, with a separate prepared buffer per line. The
// composer's player lends its settings but never receives the speech text.
export class SpeechDeck {
  clips=new Map()
  active=null

  constructor(composer) {
    this.composer=composer
    this.sound={...composer.sound}
  }
  player(stronger=false) {
    const p=new Player()
    p.sound=stronger ? {...this.sound,strength:Math.min(100,this.sound.strength+25)} : this.sound
    p.expressive=this.composer.expressive
    p.ctx=this.composer.ctx
    return p
  }
  prepare(lines) {
    const ahead=new Map(lines.slice(0,3).map(line=>[key(line),line]))
    for(const [id,entry] of this.clips) {
      if(ahead.has(id))continue
      entry.task.abort()
      this.clips.delete(id)
    }
    const Audio=globalThis.AudioContext || globalThis.webkitAudioContext
    if(!lines.length || !Audio || !this.composer.expressive)return
    if(offline())return this.clips.get(key(lines[0]))?.ready
    for(const [id,{text,tone}] of ahead) {
      if(this.clips.has(id) || hasChinese(text))continue
      try { this.composer.ctx??=new Audio() } catch { return }
      const player=this.player(), task=new AbortController()
      const entry={player,task}
      this.clips.set(id,entry)
      const timer=setTimeout(()=>task.abort(),8000)
      // No source is connected or started by fetchClip. If playback catches
      // up with a pending download, it waits for this same request.
      entry.ready=player.fetchClip(text,tone,null,task,true).then(clip=>{
        entry.clip=clip
        return clip
      }).catch(error=>{
        entry.unclear=error.message===UNCLEAR
        // Ask once more when the line is due, so that a short network fault
        // doesn't change the voice mid-speech. A tap may also use the reserved
        // requests. After a timeout, don't make the audience wait again.
        entry.again=!entry.unclear && !task.signal.aborted
      }).finally(()=>clearTimeout(timer))
    }
    return this.clips.get(key(lines[0]))?.ready
  }
  unclear(line) {
    return !!this.clips.get(key(line))?.unclear
  }
  unlockHands() {
    if(!this.composer.expressive)return
    try { this.composer.unlock().catch(()=>{}) } catch { /* Device-only browser. */ }
  }
  stop() {
    const active=this.active
    this.active=null
    active?.stop()
    for(const entry of this.clips.values())entry.task.abort()
    this.clips.clear()
  }
  async say(line,stronger,notify,show) {
    if(this.active)return false
    const id=key(line), entry=this.clips.get(id)
    const expressive=!hasChinese(line.text) && this.composer.expressive &&
      !offline() && (globalThis.AudioContext || globalThis.webkitAudioContext)
    const boost=stronger && this.sound.strength<100 && !!expressive
    let p=this.active=boost ? this.player(true) : entry?.player ?? this.player()
    const play=(local,boosted=false)=>p.play(line.text,[line.tone],notify,local,null,false,
      (clips,tone)=>show(clips,tone,boosted && !!clips.length))
    try{
      if(boost){
        try { return await play(false,true) }
        catch {
          if(this.active!==p || p.source)return false
          // A failed boost must not waste a usable standard recording.
          p=this.active=entry?.player ?? this.player()
        }
      }
      if(entry && !entry.clip){
        // Resume inside the trusted click, before waiting on preparation.
        if(p.ctx.state!=='running')p.ctx.resume().catch(()=>{})
        await entry.ready
        if(this.active!==p)return false
        if(!entry.clip)this.clips.delete(id)
      }
      if(entry?.clip || (expressive && !boost && (!entry || entry.again))) {
        try { return await play(false) }
        catch {
          if(this.active!==p || p.source)return false
        }
      }
      return await play(true)
    }finally{
      if(this.active===p)this.active=null
    }
  }
}
