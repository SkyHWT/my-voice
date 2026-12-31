// Turn a microphone into separate spoken turns, each a complete WAV file.
// Nothing here talks to the network.
export const RATE = 16000
const FRAME = 320                  // 20 ms
const BEFORE = 15                  // 300 ms kept from before a turn is noticed
const QUIET = 35                   // 700 ms of quiet ends a turn
const LONGEST = 600                // 12 s, then the turn is cut and the next one follows on
const DRAFT = 150                  // a draft caption about every 3 s
const VOICED = 8                   // 160 ms of voice, so a click or a cough is not a turn

export class Downsampler {
  constructor(from, to = RATE) {
    this.step = from / to
    this.rest = new Float32Array(0)
    this.at = 0
  }
  push(input) {
    const all = new Float32Array(this.rest.length + input.length)
    all.set(this.rest)
    all.set(input, this.rest.length)
    const out = []
    let at = this.at
    // Average the samples each output sample covers.
    for (; at + this.step <= all.length; at += this.step) {
      const from = Math.floor(at), to = Math.max(from + 1, Math.floor(at + this.step))
      let sum = 0
      for (let i = from; i < to; i++) sum += all[i]
      out.push(sum / (to - from))
    }
    const keep = Math.floor(at)
    this.rest = all.slice(keep)
    this.at = at - keep
    return Float32Array.from(out)
  }
}

export class Segmenter {
  constructor({onStart = () => {}, onDraft = () => {}, onTurn = () => {}, onDrop = () => {}} = {}) {
    Object.assign(this, {onStart, onDraft, onTurn, onDrop})
    this.number = 0
    this.reset()
  }
  reset() {
    this.rest = new Float32Array(0)
    this.levels = []
    this.before = []
    this.clearTurn()
  }
  clearTurn() {
    this.frames = null
    this.run = this.quiet = this.voiced = 0
  }
  push(samples) {
    const all = new Float32Array(this.rest.length + samples.length)
    all.set(this.rest)
    all.set(samples, this.rest.length)
    let at = 0
    for (; at + FRAME <= all.length; at += FRAME) this.frame(all.slice(at, at + FRAME))
    this.rest = all.slice(at)
  }
  // The room's own level is the quiet part of the last three seconds, so steady
  // noise does not count as talking.
  threshold() {
    const sorted = [...this.levels].sort((a, b) => a - b)
    const floor = sorted[Math.floor(sorted.length * .15)] ?? 0
    return Math.min(.05, Math.max(.006, floor * 2.2))
  }
  frame(frame) {
    let sum = 0
    for (const v of frame) sum += v * v
    const level = Math.sqrt(sum / FRAME), voice = level > this.threshold()
    this.levels.push(level)
    if (this.levels.length > 150) this.levels.shift()
    if (!this.frames) {
      this.before.push(frame)
      if (this.before.length > BEFORE) this.before.shift()
      this.run = voice ? this.run + 1 : 0
      if (this.run < 3) return
      this.begin(this.before)
      this.voiced = this.run
      return
    }
    this.frames.push(frame)
    if (voice) this.voiced++
    this.quiet = voice ? 0 : this.quiet + 1
    if (this.quiet >= QUIET) this.flush()
    else if (this.frames.length >= LONGEST) {
      this.flush()
      this.begin([])
    } else if (this.frames.length % DRAFT === 0 && this.voiced >= VOICED) this.onDraft(this.id, joined(this.frames))
  }
  begin(frames) {
    this.frames = [...frames]
    this.before = []
    this.run = this.quiet = this.voiced = 0
    this.id = ++this.number
    this.onStart(this.id)
  }
  // Finish the current turn now, for example because My Voice is about to speak.
  flush() {
    if (!this.frames) return
    const {id, frames, voiced} = this
    this.clearTurn()
    if (voiced >= VOICED) this.onTurn(id, joined(frames))
    else this.onDrop(id)
  }
}

function joined(frames) {
  const all = new Float32Array(frames.length * FRAME)
  frames.forEach((frame, i) => all.set(frame, i * FRAME))
  return all
}

export function wav(samples, rate = RATE) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2))
  const text = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)))
  text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  text(36, 'data'); view.setUint32(40, samples.length * 2, true)
  samples.forEach((v, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 32767, true))
  return view.buffer
}

// Open only from a tap. Closing stops the track, so the browser's microphone sign goes out.
export async function openMicrophone(onSamples, onEnd, signal) {
  const stream = await navigator.mediaDevices.getUserMedia({video: false,
    audio: {echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1}})
  const [track] = stream.getAudioTracks()
  let context, node
  const close = () => {
    track.onended = null
    track.stop()
    if (node) node.port.onmessage = null
    if (context && context.state !== 'closed') context.close().catch(() => {})
  }
  if (signal.aborted) { close(); throw new DOMException('Closed', 'AbortError') }
  signal.addEventListener('abort', close, {once: true})
  try {
    track.onended = onEnd
    context = new (globalThis.AudioContext || globalThis.webkitAudioContext)()
    await context.audioWorklet.addModule('/listen-worklet.js')
    if (signal.aborted) throw new DOMException('Closed', 'AbortError')
    node = new AudioWorkletNode(context, 'tap', {numberOfOutputs: 1})
    const down = new Downsampler(context.sampleRate), silent = context.createGain()
    silent.gain.value = 0
    node.port.onmessage = e => onSamples(down.push(e.data))
    context.createMediaStreamSource(stream).connect(node).connect(silent).connect(context.destination)
    await context.resume()
  } catch (error) { close(); throw error }
  return {mute: on => { track.enabled = !on }}
}
