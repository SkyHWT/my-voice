import {SIGNS, TONES} from './phrases.mjs'
import {confidentMatch, personalMatches} from './recognition.mjs'

export const PREFIX='my-voice-cues-1:'
const known=new Set(SIGNS.map(s=>s.label))
const custom=label=>/^custom-[a-f0-9]{12}$/.test(label)
const validVector=v=>Array.isArray(v) && v.length===128 &&
  v.every(x=>Number.isFinite(x) && Math.abs(x)<=1) && Math.abs(Math.hypot(...v)-1)<.001

// Only the key identifies the sign. Never spread a camera result, server
// response or arbitrary stored JSON into a new saved value.
function fields(label, item) {
  const {text,tone,vector}=item??{}
  if(!known.has(label) && !custom(label) || typeof text!=='string' || !text.trim() ||
      text.length>240 || !TONES.includes(tone) || /[\x00-\x08\x0b-\x1f\x7f]/.test(text)) return null
  if((custom(label) || vector!==undefined) && !validVector(vector))return null
  return vector ? {text,tone,vector} : {text,tone}
}

// One key per label keeps unrelated changes independent even without Web Locks.
// "page" copies are intentionally volatile when storage is blocked or full.
export class BrowserPhrases {
  page=new Map()
  constructor(scope, storage=()=>globalThis.localStorage) {
    this.prefix=PREFIX+scope+':'
    this.storage=storage
  }
  read() {
    const entries=new Map()
    try {
      const store=this.storage()
      for(let i=0;i<store.length;i++){
        const key=store.key(i)
        if(!key?.startsWith(this.prefix))continue
        const label=key.slice(this.prefix.length)
        try {
          const value=fields(label,JSON.parse(store.getItem(key)))
          if(value)entries.set(label,{label,...value,kept:'device',expires:Infinity})
        } catch {/* Invalid JSON affects just this sign. */}
      }
    } catch {/* Storage access can change during the visit. */}
    for(const [label,item] of this.page)entries.set(label,{label,...item,kept:'page',expires:Infinity})
    return entries
  }
  put(label, item) {
    const value=fields(label,item)
    if(!value)throw Error('Check the phrase or record the gesture again.')
    try {
      this.storage().setItem(this.prefix+label,JSON.stringify(value))
      this.page.delete(label)
      return 'device'
    } catch {
      this.page.set(label,value)
      return 'page'
    }
  }
  remove(label) {
    try { this.storage().removeItem(this.prefix+label) }
    catch {
      if(!this.page.has(label))throw Error('Allow browser storage and try Delete again.')
    }
    this.page.delete(label)
  }
}

export function matchGesture(vector,items){
  const hits=personalMatches(vector,items.filter(row=>custom(row.label)))
  return confidentMatch(hits) ? items.find(row=>row.label===hits[0].label) : null
}

// Keep stored wording and private custom IDs out of writing requests,
// including recent speech from before a phrase was moved to this device.
export function usesLocalRecord(items,text,blocks=[],origin=''){
  return items.some(item=>item.kept && (item.label===origin || text===item.text ||
    (item.text.includes(' ') && text.includes(item.text)) ||
    blocks.some(b=>b.choices.some((c,i)=>c.label===item.label && (b.index===i || custom(c.label))))))
}

const offline='Memory unavailable. Please try again.'
const switched='Visitor changed. Please try again.'
export const savedNote=where=>where==='page' ? 'This page only. Browser storage is unavailable.' :
  where==='device' ? 'Kept in this browser. Delete it in My phrases.' : 'Saved in My phrases for 24 hours.'

export class Preferences {
  remote=[]
  queue=Promise.resolve()
  constructor(change, reset) {
    this.change=change
    this.reset=reset
    try {
      this.channel=new BroadcastChannel(PREFIX)
      this.channel.onmessage=()=>this.refresh().catch(()=>{})
    } catch {/* Storage events still synchronize local entries. */}
    window.addEventListener('storage',e=>{
      if(!this.local)return
      if(e.key===null) {
        this.local.page.clear()
        this.publish()
        this.refresh().catch(()=>{})
      } else if(e.key.startsWith(this.local.prefix))this.publish()
    })
    window.addEventListener('pageshow',e=>{if(e.persisted)this.refresh().catch(()=>{})})
  }
  get loaded(){return !!this.local}
  publish(){
    const local=this.local.read()
    const items=[...local.values(),...this.remote.filter(v=>!local.has(v.label)&&v.expires>Date.now()/1000)]
    this.change(items)
    return items
  }
  // Serialize the entire read/replace/delete transaction across tabs. The
  // fallback queue also prevents a late GET overwriting a newer local change.
  run(task) {
    const locked=async()=>{
      let entered=false
      try {
        if(navigator.locks)return await navigator.locks.request(PREFIX,()=>{entered=true;return task()})
      } catch(error){if(entered)throw error}
      return task()
    }
    const result=this.queue.then(locked)
    this.queue=result.catch(()=>{})
    return result
  }
  async request(method='GET', body, keep=false) {
    const headers={'Content-Type':'application/json','X-My-Voice':'1'}
    if(this.scope)headers['X-My-Voice-Scope']=this.scope
    if(keep || this.local?.read().size)headers['X-My-Voice-Keep']='1'
    const abort=new AbortController()
    const timeout=setTimeout(()=>abort.abort(),5000)
    try {
      const response=await fetch('/api/memory',{method,headers,body:JSON.stringify(body),signal:abort.signal})
      const scope=response.headers.get('X-My-Voice-Scope')
      if(this.scope && scope && this.scope!==scope) {
        this.local=null
        this.scope=null
        this.remote=[]
        this.change([])
        this.reset()
        throw Error(switched)
      }
      const result=await response.json()
      if(!response.ok || !Array.isArray(result.items))throw Error(result.error || offline)
      if(!/^[0-9a-f]{64}$/.test(scope))throw Error(offline)
      this.scope=scope
      this.renewed=headers['X-My-Voice-Keep']==='1'
      this.local??=new BrowserPhrases(scope)
      this.remote=result.items
    } catch(error) {
      throw Error(error.name==='Error' ? error.message : offline)
    } finally {clearTimeout(timeout)}
  }
  refresh(){
    return this.run(async()=>{
      await this.request()
      if(!this.renewed && this.local.read().size)await this.request()
      this.publish()
    })
  }
  changed(){
    this.publish()
    this.channel?.postMessage('changed')
  }
  async keepHere(label,value) {
    const previous=this.local.read().get(label)
    const remote=this.remote.some(v=>v.label===label)
    const where=this.local.put(label,value)
    if(remote){
      if(where==='page'){
        this.local.page.delete(label)
        throw Error('No browser storage. Your 24-hour copy is unchanged.')
      }
      try {await this.request('DELETE',{label},true)}
      catch(error){
        // Never report a successful move while a remote copy remains.
        if(this.local){
          if(previous)this.local.put(label,previous)
          else this.local.remove(label)
        }
        throw error
      }
    }
    return where
  }
  move(entry) {
    return this.run(async()=>{
      await this.request('GET',undefined,true)
      const fresh=this.publish().find(v=>v.label===entry.label)
      if(!fresh || fresh.kept || fresh.expires!==entry.expires || fresh.text!==entry.text || fresh.tone!==entry.tone)
        throw Error('This entry changed. Check My phrases again.')
      const where=await this.keepHere(fresh.label,fresh)
      this.changed()
      return where
    })
  }
  save(record, keep){
    return this.run(async()=>{
      // GET carries no sign, phrase or pattern. Recheck cookie and read the
      // latest server state under the lock before migrating an existing item.
      await this.request('GET',undefined,keep)
      const items=this.publish()
      const match=!record.label && matchGesture(record.vector,items)
      const label=record.label || match?.label || 'custom-'+Array.from(crypto.getRandomValues(new Uint8Array(6)),
        v=>v.toString(16).padStart(2,'0')).join('')
      const prior=items.find(v=>v.label===label)
      const value=fields(label,{...record,vector:record.vector??prior?.vector})
      if(!value)throw Error('Check the phrase or record the gesture again.')
      let where='server'
      if(keep){
        where=await this.keepHere(label,value)
      } else {
        // A stale tab must never upload a previously local prototype.
        if(prior?.kept)throw Error('Choose Keep on this device or delete the saved entry first.')
        await this.request('POST',{label,text:value.text,tone:value.tone,
          ...(record.vector ? {vector:value.vector}:{}),confirmed:true})
      }
      this.changed()
      return where
    })
  }
  remove(label){
    return this.run(async()=>{
      // Idempotent even if the other tab already removed the remote copy.
      // On a server error leave the row usable for a retry.
      await this.request('DELETE',{label})
      this.local.remove(label)
      this.changed()
    })
  }
}
