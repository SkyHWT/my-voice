import {lookup, TONES} from './phrases.mjs'
import {GRAMMAR_HOLD_MS} from './vision/expression.mjs'
export const LIMIT = 240
export const MAX_SIGNS = 8

// Count frames that actually reached inference, not the camera's advertised fps.
export class FrameRate {
  times = []
  add(now) {
    if (!Number.isFinite(now) || this.times.at(-1)>=now) return null
    this.times.push(now)
    while(this.times.length>2 && now-this.times[1]>1000) this.times.shift()
    const span=now-this.times[0]
    if(span<500 || this.times.length<3) return null
    return (this.times.length-1)*1000/span
  }
}

// Offsets are UTF-16 positions, just like textarea.selectionStart/End. Prefer
// beforeinput's selection: equal text can occur on both sides of an insertion.
export function changeRange(old, next, hint) {
  if (old===next) return {start:old.length,end:old.length,inserted:0}
  const delta=next.length-old.length
  const {start:a,end:b,inputType=''}=hint??{}
  const matches=(start,end)=>start>=0 && end<=old.length && end+delta>=start &&
    old.slice(0,start)===next.slice(0,start) && old.slice(end)===next.slice(end+delta)
  if (Number.isInteger(a) && Number.isInteger(b) && a<=b) {
    if (matches(a,b)) return {start:a,end:b,inserted:b-a+delta}
    if (a===b && delta<0) {
      const backward=matches(a+delta,b), forward=matches(a,b-delta)
      if (backward && (!forward || inputType.endsWith('Backward'))) return {start:a+delta,end:b,inserted:0}
      if (forward && (!backward || inputType.endsWith('Forward'))) return {start:a,end:b-delta,inserted:0}
    }
  }
  // IME edits, autocorrect and undo can ignore the selection. If several
  // locations fit, detach all ambiguous blocks rather than move a typed copy.
  const n=Math.min(old.length,next.length)
  let prefix=0,suffix=0
  while (prefix<n && old[prefix]===next[prefix]) prefix++
  while (suffix<n && old.at(-1-suffix)===next.at(-1-suffix)) suffix++
  const start=Math.min(prefix,n-suffix)
  const end=old.length-Math.min(suffix,n-prefix)
  return {start,end,inserted:end-start+delta}
}

export function insertion(value, position, text, max=240, replace=null) {
  // Never replace a highlighted region. Leave existing signs and typed text intact.
  const range = replace || {start:position,end:position}
  const left = value.slice(0,range.start), right = value.slice(range.end)
  const before = left && !/[\s(“]$/.test(left) && !/^[.,?!:;…]/.test(text) ? ' ' : ''
  const after = right && !/^[\s.,?!:;…”)]/.test(right) ? ' ' : ''
  const change = before+text+after
  if (left.length+change.length+right.length>max) return null
  return {value:left+change+right, caret:left.length+change.length, range}
}

// The text is authoritative. Only still-untouched signs have an editable span.
export class Draft {
  text = ''
  tone = 'calm'
  blocks = []
  active = null
  nextId = 1
  spaces = [] // Only separators we inserted may be removed with a sign.

  clone() {
    return Object.assign(new Draft(),structuredClone(this))
  }
  edit(next,hint) {
    if (next.length>LIMIT) return false
    if (next===this.text) return true
    const {start,end} = changeRange(this.text,next,hint)
    const delta = next.length-this.text.length
    this.blocks = this.blocks.filter(block=>{
      if (block.end<=start) return true
      if (block.start<end) return false
      block.start+=delta
      block.end+=delta
      return true
    })
    if (!this.blocks.some(b=>b.id===this.active)) this.active=null
    this.spaces=this.spaces.filter(p=>p<start || p>=end).map(p=>p>=end?p+delta:p)
    this.text=next
    return true
  }
  newGesture(result,saved=[],position=this.text.length) {
    if (this.blocks.length>=MAX_SIGNS || !Number.isInteger(position) ||
        position<0 || position>this.text.length) return false
    const selected=Number.isInteger(result.index)
    if (result.uncertain && !selected) return false
    const choices=(result.choices??[]).slice(0,4).map(({label,score})=>{
      const text=label.startsWith('custom-') ? saved.find(r=>r.label===label)?.text : lookup(label)
      return {label,text,score:Number.isFinite(score)?Math.max(0,Math.min(1,score)):0}
    })
    const index=selected?result.index:0
    if (!choices[index] || choices.some(c=>!c.text)) return false
    const left=this.text.slice(0,position),right=this.text.slice(position)
    const before=left && !/\s$/.test(left)?' ':''
    const after=right && !/^[\s.,?!:;…]/.test(right)?' ':''
    const start=position+before.length, end=start+choices[index].text.length
    const next=left+before+choices[index].text+after+right
    if (!this.edit(next,{start:position,end:position})) return false
    if (before) this.spaces.push(position)
    if (after) this.spaces.push(end)
    const merged=Boolean(result.merged)
    this.active=this.nextId++
    this.blocks.push({id:this.active,start,end,choices,index,merged,
      question:merged || (!selected && !result.confident),
      embedding:result.embedding,source:result.source})
    this.blocks.sort((a,b)=>a.start-b.start)
    return true
  }
  pick(index,id=this.active) {
    const block=this.blocks.find(b=>b.id===id)
    const choice=block?.choices[index]
    if (!Number.isInteger(index) || !choice) return false
    const {start,end}=block
    const next=this.text.slice(0,start)+choice.text+this.text.slice(end)
    if (next!==this.text) {
      if (!this.edit(next,{start,end})) return false
      block.end=start+choice.text.length
      this.blocks.push(block)
      this.blocks.sort((a,b)=>a.start-b.start)
    }
    block.index=index
    block.question=false
    this.active=id
    return true
  }
  remove(id=this.active) {
    const block=this.blocks.find(b=>b.id===id)
    if (!block) return false
    let {start,end}=block
    if (this.spaces.includes(start-1)) start--
    else if (this.spaces.includes(end) && (!start || /\s/.test(this.text[start-1]))) end++
    return this.edit(this.text.slice(0,start)+this.text.slice(end),{start,end})
  }
  detach(id=this.active) {
    const index=this.blocks.findIndex(b=>b.id===id)
    if (index===-1) return false
    this.blocks.splice(index,1)
    if (this.active===id) this.active=null
    return true
  }
  parts() {
    const parts=[]
    let cursor=0
    for (const {start,end,index,choices} of this.blocks) {
      if (cursor<start) parts.push({text:this.text.slice(cursor,start)})
      const ordered=[choices[index],...choices.filter((_,i)=>i!==index)]
      parts.push({choices:ordered.map(({label,score})=>({label,score:Math.round(score*100)/100}))})
      cursor=end
    }
    if (cursor<this.text.length) parts.push({text:this.text.slice(cursor)})
    return parts
  }
}

// A short tracking dropout can resemble a second gesture. Signal the ambiguity
// without splitting the sample or changing the classifier's lead-in and tail.
function possiblyMerged(frames,start,last) {
  if (last-start>2200) return true
  let previous=null, gap=null
  for (const {hands,time} of frames) {
    if (!hands) {
      gap??=time
      continue
    }
    if (gap!==null && previous!==null && time-gap>=300-1e-6 &&
        previous-start>=200-1e-6 && last-time>=200-1e-6) return true
    previous=time
    gap=null
  }
  return false
}

// One capture per sign. The caller replaces it immediately after completion.
// Which hands took no part, and whether the rest was only an arm on its way: never
// above the waist, or from a place in the air straight down to rest within 0.7 s.
// A hand that first shows up in the air may have been too fast to see. Keep it.
function travel(frames,carried) {
  const paths = {left:[],right:[]}
  for (const {moving = {},time} of frames) for (const side of Object.keys(moving)) paths[side].push({...moving[side],time})
  const signing = Object.values(paths).filter(path=>path.length)
  if (!signing.length) return {}
  const passing = signing.every(path=>{
    if (path.every(({height})=>height<0)) return true
    if (!carried && !path[0].air || !path.at(-1).low || path.find(p=>p.low).time-path[0].time>700) return false
    let lowest = Infinity, climb = 0
    for (const {height} of path) {
      lowest = Math.min(lowest,height)
      climb = Math.max(climb,height-lowest)
    }
    return climb<.15
  })
  return {idle:Object.keys(paths).filter(side=>!paths[side].length), passing}
}

export class Capture {
  frames = []
  start = null
  last = null
  carried = false
  push(frame) {
    const {hands,time,ended} = frame
    if (!Number.isFinite(time) || time <= this.frames.at(-1)?.time) return
    this.frames.push(frame)
    if (hands) {
      // The last recording was full and the hands are still up.
      if (this.frames.length===1) this.carried = true
      this.start ??= time
      this.last = time
    } else if (this.start !== null && ended<this.last) {
      // The hands were already lying still for a moment before this was clear.
      this.last = Math.max(this.start,ended)
    }
    if (this.start === null) {
      this.frames = this.frames.filter(f=>time-f.time<115)
    } else if (time-this.last >= 600 || time-this.start >= 4000) return this.finish()
  }
  finish() {
    const frames = this.frames.filter(f => f.time <= this.last+90)
    const active = frames.filter(f=>f.hands)
    if (active.length < 3 || this.last-this.start < 165) {
      this.frames = []
      this.start = this.last = null
      this.carried = false
      return null
    }
    // Expression voting can see the pause. The sign model cannot.
    const after = this.frames.filter(f=>!f.hands && f.time-this.last>GRAMMAR_HOLD_MS)
    const vote = (group, min) => {
      const votes = group.map(f=>f.tone).filter(t=>TONES.includes(t))
      return votes.find(t=>votes.filter(x=>x===t).length>=min)
    }
    const cast = after.filter(f=>TONES.includes(f.tone)).length
    const held = vote(after, Math.max(3,Math.floor(cast/2)+1))
    const tone = held ?? vote(active,Math.max(3,active.length/2))
    // Match the tone's winning window. A tied median falls back to normal.
    let strength = 75
    if(tone==='happy' || tone==='gentle'){
      const levels = (held ? after : active).filter(f=>f.tone===tone)
        .map(f=>[50,100].includes(f.strength) ? f.strength : 75).sort((a,b)=>a-b)
      const mid = Math.floor(levels.length/2)
      if(levels[mid]===levels[Math.floor((levels.length-1)/2)])strength=levels[mid]
    }
    return {frames:frames.map(f=>f.points), ...travel(frames,this.carried), fps:(frames.length-1)*1000/(frames.at(-1).time-frames[0].time),
      tone, ...(tone ? {strength} : {}), merged:possiblyMerged(frames,this.start,this.last)}
  }
}
