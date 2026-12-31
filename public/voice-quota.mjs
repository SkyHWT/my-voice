// A rolling minute is conservative against the server's fixed minute.
// A speculative clip can never spend the last six requests.
export class VoiceQuota {
  constructor(times=[]) {
    this.times=times
  }
  take(background=false,now=Date.now()) {
    this.times=this.times.filter(t=>t>now-60000)
    if(this.times.length >= (background ? 18 : 24))return false
    this.times.push(now)
    return true
  }
}

// A read/write transaction serializes the count across tabs and reloads.
// Only timestamps go here. No text, settings, audio or visitor identifier.
let database, memory=new VoiceQuota(), blockedUntil=0
function openQuota() {
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('my-voice-rate',1)
    req.onupgradeneeded=()=>req.result.createObjectStore('minute')
    req.onsuccess=()=>resolve(req.result)
    req.onerror=req.onblocked=()=>reject(Error('Storage unavailable'))
  })
}
// Clearing cookies starts a different visitor on the server. Let that new
// visitor start fresh even when the browser retained the timestamps. This
// short-lived marker has no identifier or speech data.
function sameVisit(){
  try{
    const marker='mv_recent_voice=1'
    const present=()=>document.cookie.split('; ').includes(marker)
    const known=present()
    document.cookie=marker+'; Max-Age=65; Path=/; SameSite=Strict'
    return known || !present() // Keep counting when cookies are blocked.
  }catch{return true}
}
export function busyMinute() {
  blockedUntil=Date.now()+60000
}
export async function reserveVoice(background,signal) {
  if(signal.aborted || Date.now()<blockedUntil)return false
  try{
    if(!globalThis.indexedDB)return memory.take(background)
    const db=await (database??=openQuota())
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('minute','readwrite')
      const store=tx.objectStore('minute'), req=store.get('requests')
      let ok=false, quota
      req.onsuccess=()=>{
        if(signal.aborted || Date.now()<blockedUntil)return
        quota=new VoiceQuota(sameVisit() && Array.isArray(req.result) ? req.result : [])
        ok=quota.take(background)
        if(ok)store.put(quota.times,'requests')
      }
      tx.oncomplete=()=>{
        if(quota)memory=quota
        resolve(ok)
      }
      tx.onabort=()=>reject(tx.error)
    })
  }catch{
    // Private browsing can deny storage. The page still keeps its own count.
    return !signal.aborted && memory.take(background)
  }
}
