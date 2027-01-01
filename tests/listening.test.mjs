import assert from 'node:assert/strict'
import test from 'node:test'
import {Downsampler, RATE, Segmenter, wav} from '../public/listening.mjs'

const tone = (seconds, level = .2, rate = RATE) =>
  Float32Array.from({length: Math.round(seconds * rate)}, (_, i) => level * Math.sin(i * 2 * Math.PI * 220 / rate))
function record() {
  const log = []
  const take = name => (id, samples) => log.push([name, id, samples ? samples.length / RATE : null])
  return {log, seg: new Segmenter({onStart: take('start'), onDraft: take('draft'), onTurn: take('turn'), onDrop: take('drop')})}
}
const names = log => log.map(([name]) => name)

test('one spoken turn becomes one piece of audio with its beginning kept', () => {
  const {log, seg} = record()
  for (const part of [tone(1, .001), tone(1.5), tone(1, .001)]) seg.push(part)
  assert.deepEqual(names(log), ['start', 'turn'])
  const seconds = log[1][2]
  assert.ok(seconds > 2.3 && seconds < 2.6, String(seconds))
})
test('two turns with a pause between them do not repeat', () => {
  const {log, seg} = record()
  for (const part of [tone(1, .001), tone(1), tone(1, .001), tone(1), tone(1, .001)]) seg.push(part)
  assert.deepEqual(names(log), ['start', 'turn', 'start', 'turn'])
  assert.notEqual(log[1][1], log[3][1])
})
test('silence, a click and steady room noise send nothing', () => {
  for (const parts of [[tone(4, 0)], [tone(1, .001), tone(.07, .5), tone(2, .001)], [tone(1, .001), tone(.12, .5), tone(2, .001)]]) {
    const {log, seg} = record()
    for (const part of parts) seg.push(part)
    assert.ok(!names(log).includes('turn') && !names(log).includes('draft'), names(log).join())
  }
  const {log, seg} = record()
  seg.push(tone(3, .02))
  log.length = 0
  seg.push(tone(3, .02))
  assert.ok(!names(log).includes('start'), names(log).join())
})
test('a long turn gets drafts and is cut without losing audio', () => {
  const {log, seg} = record()
  seg.push(tone(.5, .001))
  // Speech goes up and down. Quiet moments shorter than the limit stay in the turn.
  for (let i = 0; i < 28; i++) { seg.push(tone(.35)); seg.push(tone(.15, .001)) }
  seg.push(tone(1, .001))
  assert.ok(names(log).filter(name => name === 'draft').length >= 3)
  const turns = log.filter(([name]) => name === 'turn')
  assert.equal(turns.length, 2)
  assert.ok(turns.every(([, , seconds]) => seconds <= 12))
  const total = turns.reduce((sum, [, , seconds]) => sum + seconds, 0)
  assert.ok(total > 14 && total < 15.4, String(total))
})
test('ending early sends what was said once', () => {
  const {log, seg} = record()
  seg.push(tone(.5, .001))
  seg.push(tone(1))
  seg.flush()
  seg.flush()
  seg.reset()
  seg.push(tone(1, .001))
  assert.deepEqual(names(log), ['start', 'turn'])
})
test('the same turns come out whatever size the pieces have', () => {
  const all = Float32Array.from([...tone(1, .001), ...tone(1.2), ...tone(1, .001)])
  const results = [128, 1000, 7777].map(size => {
    const {log, seg} = record()
    for (let i = 0; i < all.length; i += size) seg.push(all.slice(i, i + size))
    return log
  })
  assert.deepEqual(results[0], results[1])
  assert.deepEqual(results[0], results[2])
})
test('common microphone rates arrive at 16 kHz with the same length and pitch', () => {
  for (const rate of [16000, 44100, 48000, 96000]) {
    const down = new Downsampler(rate), input = tone(1, .5, rate), out = []
    for (let i = 0; i < input.length; i += 1024) out.push(...down.push(input.slice(i, i + 1024)))
    assert.ok(Math.abs(out.length - RATE) <= 2, `${rate} ${out.length}`)
    let crossings = 0
    for (let i = 1; i < out.length; i++) if (out[i - 1] < 0 && out[i] >= 0) crossings++
    assert.ok(Math.abs(crossings - 220) <= 2, `${rate} ${crossings}`)
  }
})
test('a piece is a complete WAV file', () => {
  const view = new DataView(wav(Float32Array.of(0, 1, -1, 3))), text = at => String.fromCharCode(...[0, 1, 2, 3].map(i => view.getUint8(at + i)))
  assert.deepEqual([text(0), text(8), text(12), text(36)], ['RIFF', 'WAVE', 'fmt ', 'data'])
  assert.deepEqual([view.getUint32(24, true), view.getUint16(22, true), view.getUint16(34, true), view.getUint32(40, true)], [16000, 1, 16, 8])
  assert.deepEqual([0, 1, 2, 3].map(i => view.getInt16(44 + i * 2, true)), [0, 32767, -32767, 32767])
})

test('every sample conversation has sound the captions accept, and replies unless the agent writes them', async () => {
  const {TALKS, samples} = await import('../public/talks.mjs'), {TONES} = await import('../public/phrases.mjs')
  const {readFile} = await import('node:fs/promises')
  assert.deepEqual(Object.values(TALKS).map(talk => talk.lines.length), [3, 3, 3])
  for (const {audio, text, replies, agent} of Object.values(TALKS).flatMap(({lines, agent}) => lines.map(line => ({...line, agent})))) {
    const file = await readFile(new URL('../public' + audio, import.meta.url))
    const sound = samples(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength))
    assert.ok(sound.length > 2 * RATE && sound.length < 7 * RATE)
    assert.ok(sound.every(v => Math.abs(v) <= 1) && sound.some(v => Math.abs(v) > .15))
    // Wrapped again for the caption service, the samples are the ones in the file.
    const sent = Buffer.from(wav(sound)).subarray(44)
    assert.equal(sent.length, file.length)
    for (let i = 0; i < file.length; i += 2) assert.ok(Math.abs(sent.readInt16LE(i) - file.readInt16LE(i)) <= 1)
    assert.ok(/[.?]$/.test(text) && (agent ? !replies : replies.length === 2))
    for (const {text, tone, ways} of replies ?? []) {
      assert.ok(text.length <= 240 && ways[0] === tone && new Set(ways).size === 3)
      assert.ok(ways.every(way => TONES.includes(way)))
    }
  }
})
