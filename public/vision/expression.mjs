import {smileStrength} from './smile-strength.mjs'
// Motion cues only. A proposed reading style is not evidence of the signer's
// inner state or the meaning of a sign. Manual voice choices take precedence.
export const GRAMMAR_HOLD_MS = 120
const bilateral = [
  'mouthSmile', 'mouthFrown', 'mouthPress', 'eyeBlink',
  'eyeSquint', 'browDown', 'browOuterUp', 'noseSneer'
]
const channels = ['browInnerUp', 'jawOpen', 'mouthPucker', 'mouthFunnel',
  ...bilateral.flatMap(name => [name + 'Left', name + 'Right'])]
const clamp = x => Math.min(1, Math.max(0, x))
const empty = (calibrating = false) => ({ cue: null, emotion: null, intensity: 0, calibrating })
const mark = (cue, emotion, amount, dwell) => ({
  cue, emotion, intensity: Math.round(clamp(amount) * 100), dwell
})

function read(categories) {
  if (!Array.isArray(categories)) return null
  const scores = Object.create(null)
  for (const part of categories) {
    if (part && typeof part.categoryName === 'string' && Number.isFinite(part.score))
      scores[part.categoryName] = clamp(part.score)
  }
  if (!channels.some(key => key in scores) && !('_neutral' in scores)) return null
  return Object.fromEntries(channels.map(key => [key, scores[key] ?? 0]))
}

// Limit how much of a strong expression can be learned as the resting face
// when a user is already signing at camera start.
const cap = key => key.startsWith('mouthSmile') ? .20 : .16
function baseline(samples) {
  return Object.fromEntries(channels.map(key => {
    const values = samples.map(s => s[key]).sort((a, b) => a - b)
    return [key, Math.min(cap(key), values[Math.floor(values.length * .25)])]
  }))
}

// Additional raw-score check while signing. The resting-face correction
// and cross-frame stability checks still apply separately.
export function hasSmileEvidence(raw) {
  const a=raw.mouthSmileLeft,b=raw.mouthSmileRight
  return Math.min(a,b)>.07 && .65*Math.min(a,b)+.35*Math.max(a,b)>.31
}

function interpret(s, last, signing, raw=s) {
  const low = name => Math.min(s[name + 'Left'], s[name + 'Right'])
  const high = name => Math.max(s[name + 'Left'], s[name + 'Right'])
  const pair = name => .65 * low(name) + .35 * high(name)
  const smile = pair('mouthSmile'), frown = pair('mouthFrown')
  const up = Math.max(s.browInnerUp, pair('browOuterUp'))
  const down = pair('browDown'), press = pair('mouthPress')
  const blink = high('eyeBlink')
  const wink = blink > .52 && low('eyeBlink') < .16

  // Mouthings, brow marks, blinks and head motion can carry linguistic
  // information. Suppress conflicting cues and require more evidence for tone.
  // While the hands are active, a brow movement with a mouth gesture
  // may mark a question, topic or emphasis. Abstain from choosing a voice.
  // Pass the unmodified face signals to the ASL translator separately.
  if (signing) {
    const mouth = Math.max(s.jawOpen, s.mouthPucker, s.mouthFunnel)
    const brow = down > .24 ? 'Brow furrow' : up > .23 ? 'Brow raise' : null
    if (brow && !(low('mouthSmile') > .30 && smile > .46 && frown < .12))
      return {...mark(brow, null, 0, 70), grammar: true}
    if (mouth > .28 && smile < .46 && (smile > .13 || frown > .16 || press > .19))
      return {...mark('Mouth movement', null, 0, 80), grammar: true}
  }
  if (smile > .12 && frown > .12) return null
  if (!signing && up > .23 && frown < .12 && blink < .4 &&
      high('mouthSmile') >= .18 && smile <= .55)
    return mark('Raised brow and slight smile','playful',.45*up+.55*high('mouthSmile'),95)
  if (low('mouthSmile') > .07 && smile > .13) {
    if (signing && !hasSmileEvidence(raw)) return null
    if (wink) return mark('Smile and wink', 'playful', .45 * smile + .55 * blink, 85)
    const strong = smile > (last === 'happy' ? .36 : .46)
    const reading = strong
      ? mark('Smile', 'happy', .18 + .94 * smile, 45)
      : mark('Soft smile', 'gentle', .16 + smile, 80)
    return {...reading, smile}
  }
  if (blink > .4) return null
  if (down > .31 && press > .19 && Math.max(pair('eyeSquint'), pair('noseSneer')) > .15)
    return mark('Brow furrow and lip press', 'angry', .6 * down + .4 * press, 230)
  if (frown > .16 && low('mouthFrown') > .08 && s.browInnerUp > .17)
    return mark('Lowered lip corners', 'sad', .68 * frown + .32 * s.browInnerUp, 205)
  if (up > .23) return mark('Brow raise', null, 0, 70)
  if (down > .24) return mark('Brow furrow', null, 0, 70)
  if (Math.max(high('mouthSmile'), high('mouthFrown'), up, down, press, s.jawOpen) > .13)
    return null
  return mark('At rest', 'calm', .15, 320)
}

// Pass fresh observations only, using the video's own monotonic clock in ms.
// Calling with no face immediately drops the prior candidate and suggestion.
export function createExpressionTracker({asl=false}={}) {
  let lastTime, start, profile, smooth, pending, active
  let lastSign, samples = []
  function reset() {
    lastTime = start = profile = smooth = pending = active = null
    lastSign = -Infinity
    samples = []
  }
  reset()
  return (categories, now, {signing=false}={}) => {
    const raw = read(categories)
    if (!raw || !Number.isFinite(now)) {
      reset()
      return empty()
    }
    if (lastTime !== null && (now < lastTime || now - lastTime > 400)) reset()
    const dt = lastTime === null ? 0 : now - lastTime
    if (dt > 160) {
      pending = active = smooth = null
      if (!profile) reset()
    }
    if (lastTime === null) start = now
    const fresh = lastTime !== now
    lastTime = now
    if (fresh && asl && signing) lastSign = now
    if (!profile) {
      if (fresh) samples.push(raw)
      if (now - start < 450 || samples.length < 5) return empty(true)
      profile = baseline(samples)
      samples = []
    }
    if (fresh) {
      const signals = {}
      smooth ??= {}
      for (const key of channels) {
        const x = raw[key], prev = smooth[key] ?? x
        // Fast attack for a brief movement, slower response to small jitter.
        const tau = Math.abs(x - prev) > .15 ? 40 : 110
        smooth[key] = prev + (x - prev) * (1 - Math.exp(-dt / tau))
        // A single peak cannot keep the next raw observation above threshold.
        signals[key] = clamp((Math.min(x, smooth[key]) - profile[key]) / (1 - profile[key]))
        if (x <= profile[key] + .06) {
          const adapt = 1 - Math.exp(-dt / (x < profile[key] ? 1200 : 9000))
          profile[key] = Math.min(cap(key), profile[key] + (x - profile[key]) * adapt)
        }
      }
      const next = interpret(signals, active?.emotion, asl && now-lastSign <= GRAMMAR_HOLD_MS,raw)
      // A pending negative reading must not carry through a grammatical mark.
      if(next?.grammar && !active?.grammar) active = null
      if (!next) pending = null
      else if (pending?.cue !== next.cue || pending?.grammar !== next.grammar) pending = { cue: next.cue, grammar: next.grammar, since: now, count: 1 }
      else {
        pending.count++
        const required = next.dwell >= 200 ? 3 : 2
        const stable = pending.count >= required && now - pending.since >= next.dwell
        if (stable && active?.cue === next.cue && active?.grammar === next.grammar) {
          active.last = now
          active.strength = smileStrength(next.smile, active.strength)
          const delta = next.intensity - active.intensity
          if (Math.abs(delta) > 3) active.intensity += Math.round(.35 * delta)
        } else if (stable && (!active || active.grammar || active.emotion === 'calm' || now - active.since >= 390)) {
          active = { ...next, strength: smileStrength(next.smile), since: now, last: now }
        }
      }
      if (active && now - active.last > 410) active = null
    }
    if (!active) return empty()
    const {cue, emotion, intensity, strength} = active
    return { cue, emotion, intensity, calibrating: false, ...(emotion ? {strength} : {}), ...(active.grammar ? {grammar:true} : {}) }
  }
}
