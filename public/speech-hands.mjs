// One instance per camera session. Keep feeding it while a line plays, but
// discard cues then: a hand held up must never start a second line.
export class HandCue {
  armed = true
  since = null
  last = -Infinity

  push({hands,time,tone,intensity}) {
    if (!Number.isFinite(time) || time <= this.last) return null
    // Time between widely spaced observations counts toward neither hold.
    // A stalled camera cannot rearm a hand that was already raised.
    if (time - this.last > 200) this.since = null
    this.last = time
    if (hands !== this.armed) {
      this.since = null
      return null
    }
    this.since ??= time
    if (time - this.since < (hands ? 300 : 500) - 1e-6) return null
    this.since = null
    this.armed = !hands
    if (!hands) return null
    // The local expression tracker already filters grammatical cues.
    // Sample only at the trigger and never pass its suggested tone on.
    return {stronger:Boolean(tone && tone !== 'calm' && intensity >= 60)}
  }
}
