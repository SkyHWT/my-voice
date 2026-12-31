// One local WASM session per page. See asl/NOTICE.txt for credits and licenses.
import { SIGNS } from './phrases.mjs'
import { decodeReplay } from './asl/vendor/gesturesign/clips.js'
import { FRAME_LENGTH, LEFT_HAND_START, RIGHT_HAND_START, N_HAND, POSE_START, POSE_LEFT_SHOULDER, POSE_RIGHT_SHOULDER } from './asl/vendor/gesturesign/landmarks.js'
import { computeAnchor, modelInput, FEATURE_VERSION } from './asl/vendor/gesturesign/features.js'
import { decide } from './asl/vendor/gesturesign/decision.js'
export { assembleFrame } from './asl/vendor/gesturesign/assemble.js'

const asset = file => new URL('./asl/' + file, import.meta.url)
const model = file => 'vendor/gesturesign/' + file
const vocabulary = new Set(SIGNS.map(sign=>sign.label))

async function read(file, binary = false) {
  const url = asset(file)
  if (url.protocol === 'file:' && globalThis.process?.versions?.node) {
    const { readFile } = await import('node:fs/promises')
    return binary ? new Uint8Array(await readFile(url)) : JSON.parse(await readFile(url, 'utf8'))
  }
  const response = await fetch(url)
  if (!response.ok) throw new Error('Could not load local sign data. Please try again.')
  return binary ? new Uint8Array(await response.arrayBuffer()) : response.json()
}

export async function getClips() {
  const { clips } = decodeReplay(await read(model('clips.json')))
  return clips.map(({ sign, fps, frames, credit }) => ({
    label: sign, fps, credit,
    frames: frames.map((points, i) => ({ points, time: 1000 * i / fps }))
  }))
}

async function load() {
  const [ort, weights, meta, words] = await Promise.all([
    import('./asl/vendor/ort/ort.wasm.min.mjs'), read(model('model.onnx'), true),
    read(model('model-meta.json')), read('words.json')
  ])
  const all = words.map(() => true)
  if (meta.featureVersion !== FEATURE_VERSION || meta.classes !== 250 ||
      words.length !== meta.classes || vocabulary.size !== words.length ||
      words.some((word,i)=>word!==SIGNS[i].label) || meta.embeddingDim !== 128) {
    throw new Error('Sign model and vocabulary do not match.')
  }
  ort.env.wasm.numThreads = 1
  ort.env.wasm.wasmPaths = asset('vendor/ort/').href
  ort.env.logLevel = 'error'
  const session = await ort.InferenceSession.create(weights, { executionProviders: ['wasm'] })
  return { ort, session, meta, words, all }
}

function visible(frame, index) {
  return Number.isFinite(frame[index * 3]) && Number.isFinite(frame[index * 3 + 1])
}

function validate(frames, fps) {
  if (!Array.isArray(frames) || frames.length < 3 || frames.length > 1000 ||
      !Number.isFinite(fps) || fps < 1 || fps > 240 || (frames.length - 1) / fps > 15) {
    throw new Error('Try one short gesture at a steady pace.')
  }
  if (!frames.every(frame => frame instanceof Float32Array && frame.length === FRAME_LENGTH)) {
    throw new Error('Could not read this gesture. Try again.')
  }
  if (!handsSeen(frames)) throw new Error('Keep your hands in view and try again.')
}

function handsSeen(frames) {
  return frames.filter(f => visible(f, LEFT_HAND_START) || visible(f, RIGHT_HAND_START)).length >= 3
}

export const BUILTIN = Object.freeze({ minTop:0.5, minLead:0.2, minInsert:0.29 })
const aliases = new Map([['shh','quiet'],['wake','awake'],['nap','sleep'],['kitty','cat']])
const original = new Map(Array.from(aliases,([alt,main])=>[main,alt]))
const partner = new Map([
  ['snack','lamp'],['wait','finger'],['cheek','cry'],['lips','mouth'],
  ['boy','brother'],['duck','goose'],['bed','grass'],['ear','hear'],
  ['please','mine / my'],['chin','say'],['rain','alligator'],['alligator','cloud'],
  ['pen','pencil'],['pencil','pen'],['stay','that'],['that','stay']
])
const DIM = 128
// A built-in score is this many times a cosine of the same 128 numbers, so a
// taught gesture and a word can be compared directly.
const SCALE = 16
// Limits for taught gestures, all cosines. See "Teaching a new gesture" in RESULTS.md.
export const TAUGHT = Object.freeze({
  offer:0.4,               // listed as a choice
  first:0.5, overWord:0.1, // placed before the words
  sure:0.65, lead:0.2,     // not marked for review
  same:0.7                 // replaces an older gesture, or counts as a very small movement
})

// A fourth correction option never displaces a top-three item or affects confidence.
function addCorrection(choices,full) {
  const first = choices[0]?.label
  const extra = partner.get(first) ?? original.get(first)
  if (extra && !choices.some(c=>c.label===extra)) {
    // Alternate spelling keeps its own individual score for review. It is
    // already included in its group's total, not a new independent class.
    const score = full.find(c=>c.label===extra)?.score ?? 0
    choices.push({label:extra,score})
  }
}

// Rank the 250-way distribution after summing each alias pair.
export function decideBuiltin(full) {
  const merged = new Map()
  for (const {label,score} of full) {
    const main = aliases.get(label) ?? label
    merged.set(main,(merged.get(main) ?? 0)+score)
  }
  const choices = Array.from(merged,([label,score])=>({label,score}))
    .sort((a,b)=>b.score-a.score).slice(0,3)
  const [best,second] = choices
  addCorrection(choices,full)
  const confident = best.score>=BUILTIN.minTop && best.score>=(second?.score ?? 0)+BUILTIN.minLead
  const uncertain = best.score<BUILTIN.minInsert
  return {outside:false,confident,uncertain,choices,source:'GestureSign'}
}

export function confidentMatch([first, second], least = TAUGHT.same) {
  return !!first && first.score >= least && first.score >= (second?.score ?? 0) + TAUGHT.lead
}

// Put taught gestures among the words. `word` is the cosine of the best word.
export function withTaught(builtin, personal, word) {
  const [best, second] = personal
  if (!(best?.score >= TAUGHT.offer)) return builtin
  const sure = confidentMatch(personal, TAUGHT.sure)
  const first = best.score >= TAUGHT.first && best.score >= word + TAUGHT.overWord
  const matched = first && best.score >= TAUGHT.same
  const words = builtin.choices
  if (best.label === words[0].label) return { ...builtin, matched,
    confident: builtin.confident || (first && sure), uncertain: builtin.uncertain && !first,
    source: first ? 'personal' : builtin.source }
  if (!first) {
    // Nothing goes into the message yet when the word is a guess. Show the closest first.
    const at = builtin.uncertain && best.score >= word ? 0 : 1
    const rest = words.filter(c => c.label !== best.label)
    return { ...builtin, matched, choices: [...rest.slice(0, at), best, ...rest.slice(at)].slice(0, 4) }
  }
  const taught = second?.score >= TAUGHT.offer && second.score + TAUGHT.lead > best.score ? [best, second] : [best]
  const choices = [...taught, ...words.filter(c => !taught.some(t => t.label === c.label))].slice(0, 3)
  return { ...builtin, matched, choices, confident: sure, uncertain: false, source: 'personal' }
}

function unit(vector) {
  if (!(Array.isArray(vector) || vector instanceof Float32Array) || vector.length !== DIM) return null
  const values = Array.from(vector)
  if (!values.every(Number.isFinite)) return null
  const norm = Math.hypot(...values)
  if (!Number.isFinite(norm) || norm < 1e-8) return null
  return values.map(x => x / norm)
}

// Every vector has equal weight.
function average(vectors) {
  return unit(vectors[0].map((_, j) => vectors.reduce((sum, v) => sum + v[j], 0) / vectors.length))
}

// Only the normalized mean of three takes needs to be saved.
export function makePrototype(embeddings) {
  if (!Array.isArray(embeddings) || embeddings.length !== 3) throw new Error('Record three takes.')
  const takes = embeddings.map(unit)
  if (takes.some(take => !take)) throw new Error('Could not use this take. Record it again.')
  const centroid = average(takes)
  if (!centroid) throw new Error('Try the same gesture three times.')
  return centroid
}

export function personalMatches(embedding, saved) {
  const query = unit(embedding)
  if (!query || !Array.isArray(saved)) return []
  const seen = new Set()
  const matches = []
  for (const entry of saved) {
    const label = entry?.label
    if (typeof label !== 'string' || seen.has(label)) continue
    if (!vocabulary.has(label) && !/^custom-[0-9a-f]{12}$/.test(label)) continue
    const vector = unit(entry.vector)
    if (!vector) continue
    seen.add(label)
    const cosine = query.reduce((sum, x, j) => sum + x * vector[j], 0)
    matches.push({ label, score: Math.min(1, Math.max(-1, cosine)) })
  }
  return matches.sort((a, b) => b.score - a.score)
}

let loading
let queue = Promise.resolve()

// One pass of the model, or null when the piece is too short for it.
async function run(frames, fps) {
  const { ort, session, meta, words } =
    await (loading ??= load().catch(error => { loading = null; throw error }))
  const input = modelInput(frames, fps, meta)
  if (input.frames < meta.minFrames) return null
  const tensor = new ort.Tensor('float32', input.data, [1, input.frames, input.dim])
  const output = await session.run({ frames: tensor }, ['logits', 'embedding'])
  try {
    const embedding = Array.from(output.embedding.data)
    const logits = Array.from(output.logits.data)
    if (embedding.length !== DIM || !embedding.every(Number.isFinite) ||
        logits.length !== words.length || !logits.every(Number.isFinite)) {
      throw new Error('Could not read this gesture. Try again.')
    }
    return { embedding, logits }
  } finally {
    tensor.dispose()
    output.logits.dispose()
    output.embedding.dispose()
  }
}

// The way the hands come up and go down differs from one recording to the next.
// The middle, cut in three sizes, is steadier to compare.
const CUTS = [0.15, 0.25, 0.35]
const SHORT = 1 // seconds. A quicker recording is nearly all sign, so cutting it loses some.
async function middles(frames, fps) {
  const found = []
  for (const cut of CUTS) {
    const off = Math.round(frames.length * cut)
    const part = frames.slice(off, frames.length - off)
    const seen = handsSeen(part) && await run(part, fps)
    if (seen) found.push(seen)
  }
  return found
}

async function infer(frames, fps, custom) {
  const whole = await run(frames, fps)
  if (!whole) throw new Error('Try signing a little more slowly.')
  const { meta, words, all } = await loading
  const parts = await middles(frames, fps)
  // For a word, the whole recording counts as much as its middles together.
  const views = [whole, ...(frames.length - 1) / fps < SHORT ? [] : parts]
  const weigh = values => views.length < 2 ? values[0] :
    values[0] / 2 + values.slice(1).reduce((sum, value) => sum + value, 0) / (2 * (values.length - 1))
  const chances = views.map(view => {
    const { top } = decide(view.logits, all, meta.calibration, {}, words.length)
    return new Map(top.map(({ index, probability }) => [index, probability]))
  })
  const full = words.map((label, i) => ({ label, score: weigh(chances.map(chance => chance.get(i) ?? 0)) }))
    .sort((a, b) => b.score - a.score)
  const word = Math.max(...words.map((_, i) => weigh(views.map(view => view.logits[i])))) / SCALE
  // A taught gesture is compared by the middles alone.
  const embedding = (parts.length && average(parts.map(part => part.embedding))) || whole.embedding
  const result = withTaught(decideBuiltin(full), personalMatches(embedding, custom), word)
  if (result.source === 'personal') addCorrection(result.choices, full)
  return { ...result, embedding, raw: full[0] }
}

// A resting hand can win the vendor's frame count even if the signing
// hand moves much further. Require sustained motion, not a single bad point.
// Compare the wrist AND fingers so a fixed wrist needn't mean a still hand.
function excursion(frames,start,trim) {
  let span=0
  for (const point of [0,4,8,12,16,20]) {
    const j=(start+point)*3
    const x=[],y=[]
    for (const frame of frames) {
      if (!visible(frame,start)) continue
      if (!visible(frame,start+point)) return NaN
      x.push(frame[j])
      y.push(frame[j+1])
    }
    const cut=trim ? Math.max(1,Math.floor(x.length/10)) : 0
    const width=a=>{a.sort((u,v)=>u-v);return a[a.length-1-cut]-a[cut]}
    span=Math.max(span,Math.hypot(width(x),width(y)))
  }
  return span
}

function closeHands(frame,gap) {
  for (let i=LEFT_HAND_START*3;i<(LEFT_HAND_START+N_HAND)*3;i+=3) {
    for (let j=RIGHT_HAND_START*3;j<(RIGHT_HAND_START+N_HAND)*3;j+=3) {
      const dx=frame[i]-frame[j], dy=frame[i+1]-frame[j+1]
      if (dx*dx+dy*dy<gap*gap) return true
    }
  }
  return false
}

// Favor both hands when they meet, both move, or the evidence is weak.
// Only mask the stationary track on a copy, leaving the pose and time intact.
export function signingFrames(frames) {
  const together=frames.filter(f=>visible(f,LEFT_HAND_START)&&visible(f,RIGHT_HAND_START))
  if (together.length<Math.max(6,frames.length/3)) return frames
  const scale=computeAnchor(frames).scale
  for (const rest of [LEFT_HAND_START,RIGHT_HAND_START]) {
    if (frames.filter(f=>visible(f,rest)).length<frames.length*.8) continue
    const span=excursion(frames,rest,false)
    if (!(span<=.04*scale)) continue
    const active=rest===LEFT_HAND_START ? RIGHT_HAND_START : LEFT_HAND_START
    if (!(excursion(together,active,true)>Math.max(.10*scale,span*4))) continue
    let near=0
    for (const frame of together) if (closeHands(frame,.06*scale) && ++near>=2) return frames
    return frames.map(f=>f.slice().fill(NaN,rest*3,(rest+N_HAND)*3))
  }
  return frames
}

// The camera knows which hand was lying still before the sign began. Keep a
// raised one that the signing hand stays on: some signs are made on the other
// hand. Passing by it on the way up does not count.
function withoutResting(frames,idle) {
  const start={left:LEFT_HAND_START,right:RIGHT_HAND_START}[idle?.[0]]
  if (start===undefined || !frames.some(f=>visible(f,start))) return null
  const {cy,scale,yScale}=computeAnchor(frames), elbow=cy+.9*yScale
  if (frames.filter(f=>f[start*3+1]<elbow && closeHands(f,.06*scale)).length>=frames.length/4) return null
  return frames.map(f=>f.slice().fill(NaN,start*3,(start+N_HAND)*3))
}

// A phone held in the hand drifts and tilts. Move every frame so that the shoulders
// stay level, in one place and at one size, the way a camera on a desk sees them.
// Ordinary swaying in front of a still camera stays as it is.
const SWAY = Object.freeze({ move:.15, size:.12, turn:.1, tilt:.17 }) // shoulder widths, share, radians
const limit = (value,most) => Math.max(-most,Math.min(most,value))
export function steady(frames,fps) {
  const left=POSE_START+POSE_LEFT_SHOULDER, right=POSE_START+POSE_RIGHT_SHOULDER
  // x and y are parts of the picture's width and height. This makes them comparable.
  const {scale,yScale}=computeAnchor(frames), wide=yScale/scale
  const seen=frames.map(f=>{
    if (!visible(f,left) || !visible(f,right)) return null
    const [a,b,c,d]=[f[left*3]*wide,f[left*3+1],f[right*3]*wide,f[right*3+1]]
    const size=Math.hypot(a-c,b-d)
    return size>.02 ? [(a+c)/2,(b+d)/2,Math.log(size),Math.atan2(b-d,a-c)] : null
  })
  if (seen.filter(Boolean).length<Math.max(3,frames.length/2)) return frames
  // A tenth of a second to both sides evens out the trembling of the tracked points.
  const reach=Math.max(1,Math.round(fps/10))
  const track=frames.map((_,i)=>{
    for (let r=reach;;r*=2) {
      const near=seen.slice(Math.max(0,i-r),i+r+1).filter(Boolean)
      if (near.length) return near[0].map((_,k)=>near.reduce((sum,p)=>sum+p[k],0)/near.length)
    }
  })
  const sorted=[0,1,2,3].map(k=>track.map(p=>p[k]).sort((u,v)=>u-v))
  const [x0,y0,size,tilt]=sorted.map(values=>values[values.length>>1])
  const [dx,dy,zoom,sweep]=sorted.map(values=>values.at(-1)-values[0])
  if (Math.hypot(dx,dy)<SWAY.move*Math.exp(size) && zoom<SWAY.size && sweep<SWAY.turn && Math.abs(tilt)<SWAY.tilt) return frames
  return frames.map((f,i)=>{
    // Shoulders also look narrow when a person turns sideways. Correct only so much.
    const [x,y,own,lean]=track[i], turn=limit(lean,.5), grow=Math.exp(limit(size-own,.2)), c=Math.cos(turn)*grow, s=Math.sin(turn)*grow
    const out=f.slice()
    for (let j=0;j<out.length;j+=3) {
      const u=f[j]*wide-x, v=f[j+1]-y
      out[j]=(x0+u*c+v*s)/wide
      out[j+1]=y0+v*c-u*s
    }
    return out
  })
}

async function classify(raw,fps,custom,idle) {
  // Look for a hand that took no part first, as it may lie still in either view.
  const frames=steady(raw,fps), part=withoutResting(raw,idle) ?? signingFrames(raw)
  const selected=part===raw ? signingFrames(frames) : steady(part,fps)
  if (selected!==frames && Array.isArray(custom) && custom.some(item=>item?.vector)) {
    // A previously taught two-hand gesture can deliberately include a held hand.
    const previous=await infer(frames,fps,custom)
    if (previous.source==='personal') return previous
  }
  return infer(selected,fps,custom)
}

// Only landmark arrays enter the classifier. Replay titles and labels are UI data.
export async function recognize(frames, fps = 30, custom = [], idle = []) {
  validate(frames, fps)
  const result = queue.then(() => classify(frames, fps, custom, idle))
  queue = result.then(() => {}, () => {})
  return result
}
