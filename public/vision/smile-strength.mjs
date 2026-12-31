// The two tertiles of the held Smile / Soft smile observations in the local
// Holistic replay, rounded to .01. Use the uncapped smile signal, since the
// displayed expression intensity saturates before the upper boundary.
export const SMILE_BANDS = Object.freeze([.74, .88])
const margin = .02

// Previous is local to this stable cue. Require a further .02 past a boundary
// when changing levels. A new cue, face loss or camera restart starts fresh.
export function smileStrength(score, previous) {
  if (!Number.isFinite(score) || score < 0 || score > 1) return 75
  const [low, high] = SMILE_BANDS
  const slack = level => previous == null ? 0 : previous <= level ? margin : -margin
  if (score < low + slack(50)) return 50
  if (score < high + slack(75)) return 75
  return 100
}
