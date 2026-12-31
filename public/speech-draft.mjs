import {LIMIT} from './compose.mjs'
import {TONES} from './phrases.mjs'

export const SPEECH_LIMIT = 3000
const KEY = 'my-voice-speech-1'
const title = /\b(?:Mr|Mrs|Ms|Mx|Dr|Prof|Rev|Sr|Jr|St|e\.g|i\.e|vs|approx)\.$/i
// These can also end a sentence. The next character decides.
const dated = /\S\s+No\.$|\b(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.$/
const short = /\b(?:[ap]\.m|etc|Inc|Ltd|Co|Corp)\.$/i

// Prefer the last space in range. A single oversized word still has to
// fit the editor's UTF-16 limit, without separating a surrogate pair.
function append(lines,sentence) {
  let rest = sentence.trim()
  while (rest.length > LIMIT) {
    let end = rest.slice(0,LIMIT+1).search(/\s\S*$/)
    if (end < 1) end = /[\uDC00-\uDFFF]/.test(rest[LIMIT]) ? LIMIT-1 : LIMIT
    lines.push({text:rest.slice(0,end).trimEnd(),tone:'calm'})
    rest = rest.slice(end).trimStart()
  }
  if (rest) lines.push({text:rest,tone:'calm'})
}

export function splitSpeech(text) {
  if (text.length > SPEECH_LIMIT) throw new RangeError('Use up to 3,000 characters.')
  const lines = []
  for (const row of text.split(/[\r\n\u2028\u2029]+/)) {
    let start = 0
    for (const match of row.matchAll(/[.!?…。！？]+["'”’»)\]）」』]*/g)) {
      const end = match.index + match[0].length
      const part = row.slice(start,end)
      if (match[0] === '.') {
        // Keep decimals, addresses, abbreviations and initials together.
        if (/\S/.test(row[end] ?? '') || title.test(part) || /\b[A-Z]\.$/.test(part)) continue
        const next = row.slice(end).trimStart()
        if (/^\d/.test(next) && dated.test(part) || /^[a-z]/.test(next) && short.test(part)) continue
      }
      if (/^(?:\.{2,}|…+)$/.test(match[0]) && /^\s*[a-z]/.test(row.slice(end))) continue
      append(lines,part)
      start = end
    }
    append(lines,row.slice(start))
  }
  return lines
}

// Preserve blank lines mid-edit. Reject malformed text as a unit so a
// damaged draft never reappears as a speech with missing words.
function snapshot(value) {
  const {text,lines} = value ?? {}
  if (typeof text !== 'string' || text.length > SPEECH_LIMIT ||
      !Array.isArray(lines) || lines.length > SPEECH_LIMIT) return null
  let total = text.length
  const clean = []
  for (const line of lines) {
    if (typeof line?.text !== 'string' || line.text.length > LIMIT) return null
    total += line.text.length
    if (total > SPEECH_LIMIT) return null
    clean.push({text:line.text,tone:TONES.includes(line.tone) ? line.tone : 'calm'})
  }
  return {text,lines:clean}
}

export class SpeechDraft {
  lines = []
  text = ''
  kept = false

  constructor(storage) {
    let raw
    try {
      this.storage = storage === undefined ? globalThis.localStorage : storage
      if (!this.storage) return
      raw = this.storage.getItem(KEY)
      this.kept = true
    } catch { return }
    if (!raw) return
    try {
      const saved = snapshot(JSON.parse(raw))
      if (saved) Object.assign(this,saved)
    } catch { /* An unreadable draft doesn't prevent writing a new one. */ }
  }

  save() {
    const data = snapshot(this)
    this.kept = false
    if (!this.storage || !data) return
    try {
      if (!data.lines.length && !data.text) this.storage.removeItem(KEY)
      else this.storage.setItem(KEY,JSON.stringify(data))
      this.kept = true
    } catch { /* The current speech stays available in memory. */ }
  }
}
