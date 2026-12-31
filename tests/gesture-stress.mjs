// Offline experiment only. No fitted thresholds or per-label reference lookups.
// Run from the app directory with node tests/gesture-stress.mjs.
import { pathToFileURL } from 'node:url'
import { getClips } from '../public/recognition.mjs'
import { Capture } from '../public/compose.mjs'
import { handRaised } from '../public/camera.mjs'
import { LEFT_HAND_START, RIGHT_HAND_START, POSE_START } from '../public/asl/vendor/gesturesign/landmarks.js'

const factors = [1.3, 1.6, 2]
const contrast = 1.6 // middle requested factor, fixed before scoring
const aspect = 4 / 3 // same assumption as the mock camera

// Work in body coordinates so that moving closer is not a bigger sign.
// Each bundled example has just one visible hand. Keep the two sides separate.
export function track({time,points}) {
  const at = i => ({x:points[3*i], y:points[3*i+1]})
  const pose = Array.from({length:33}, (_,i) => at(POSE_START+i))
  const a = pose[11], b = pose[12]
  const width = Math.hypot((a.x-b.x)*aspect, a.y-b.y)
  const wrists = [LEFT_HAND_START,RIGHT_HAND_START].map((start,i) => {
    const hand = Array.from({length:21}, (_,j) => at(start+j))
    if (!(width>0) || !handRaised({side:i?'right':'left',points:hand},pose,aspect)) return null
    return [(hand[0].x-(a.x+b.x)/2)*aspect/width, (hand[0].y-(a.y+b.y)/2)/width]
  })
  return {time,hands:wrists.some(Boolean),wrists}
}

// Scale the entire wrist trajectory about its own centre, not the whole image.
// Keep missing observations missing. Stretch timestamps, not the idle gap.
export function vary(frames, timeScale, motionScale) {
  const centres = [0,1].map(i => {
    const path = frames.map(f => f.wrists[i]).filter(Boolean)
    return [0,1].map(axis => path.reduce((sum,p) => sum+p[axis],0)/(path.length||1))
  })
  return frames.map(({time,hands,wrists}) => ({
    time:time*timeScale, hands,
    wrists:wrists.map((p,i) => p && p.map((v,k) => v+(v-centres[i][k])*(motionScale-1)))
  }))
}

function extent(values) {
  values.sort((a,b) => a-b)
  const trim = Math.floor(values.length/10)
  return values.at(-1-trim)-values[trim]
}

export function measure(frames) {
  const take = new Capture()
  for (const frame of frames) if (take.push(frame)!==undefined) return null
  // Never reward ambiguous/multi-sign captures. They still count in the denominator.
  const result = take.finish()
  if (!result || result.merged) return null
  const spans = [0,1].map(i => {
    const path = frames.map(f => f.wrists[i]).filter(Boolean)
    if (path.length<3) return 0
    return Math.hypot(extent(path.map(p=>p[0])),extent(path.map(p=>p[1])))
  })
  return {ms:take.last-take.start, span:Math.max(...spans)}
}

// No label, model confidence, or answer key is available to the candidate.
export function candidate(signs, requireBoth=false) {
  if (signs.length<2 || signs.some(s => !s)) return null
  function winner(key) {
    const ranked = signs.map((s,i)=>({i,value:s[key]})).sort((a,b)=>b.value-a.value)
    const [first,second] = ranked
    return second.value>0 && first.value>=contrast*second.value ? first.i : null
  }
  const longer = winner('ms'), bigger = winner('span')
  if (longer===bigger) return longer
  if (requireBoth || (longer!==null && bigger!==null)) return null
  return longer ?? bigger
}

function score(sets, variants, requireBoth=false) {
  const controls = []
  const positives = Object.fromEntries(Object.keys(variants[0].changes).map(key =>
    [key,{correct:0,wrong:0,silent:0}]))
  for (const indices of sets) {
    const plain = indices.map(i => variants[i].original)
    const vote = candidate(plain,requireBoth)
    const label = i => variants[indices[i]].label
    if (vote!==null) controls.push({words:indices.map((_,i)=>label(i)),picked:label(vote)})
    for (const [target,index] of indices.entries()) {
      for (const [key,value] of Object.entries(variants[index].changes)) {
        const trial = plain.slice()
        trial[target] = value
        const best = candidate(trial,requireBoth)
        positives[key][best===null?'silent':best===target?'correct':'wrong']++
      }
    }
  }
  return {negativeCount:sets.length,falsePrompts:controls.length,controls,
    trialsPerChange:sets.length*sets[0].length,positives}
}

export async function evaluate() {
  const variants = (await getClips()).map(({label,frames}) => {
    const path = frames.map(track)
    const changes = {}
    for (const f of factors) {
      changes['longer '+f] = measure(vary(path,f,1))
      changes['bigger '+f] = measure(vary(path,1,f))
      changes['both '+f] = measure(vary(path,f,f))
    }
    return {label,original:measure(path),changes}
  })
  // All distinct pairs, no reverse duplicates. Each member serves as target once.
  const pairs=[], triples=[]
  for (let i=0;i<variants.length;i++) for (let j=i+1;j<variants.length;j++) {
    pairs.push([i,j])
    for (let k=j+1;k<variants.length;k++) triples.push([i,j,k])
  }
  const primary = score(pairs,variants)
  return {
    contrast, gate:primary.falsePrompts/primary.negativeCount>.1 ? 'reject' : 'review',
    samples:variants.map(({label,original,changes}) => ({
      label,...original,withheld:Object.keys(changes).filter(key=>!changes[key])
    })),
    primary,
    // Sensitivity only. These use the same six examples, not independent trials.
    omitOne:variants.map(({label},i) => {
      const {negativeCount,falsePrompts} = score(pairs.filter(pair=>!pair.includes(i)),variants)
      return {omitted:label,negativeCount,falsePrompts}
    }),
    triples:score(triples,variants),
    requireBoth:score(pairs,variants,true)
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await evaluate(),null,2))
