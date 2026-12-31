// The sentence recorder returns its last nonempty tone to insert(). Pass the
// two values together so a canceled or later take cannot supply the strength.
// This value stays in the browser, separate from the recorded video.
export const sentenceCamera = open => (video,receive,...args) =>
  open(video,frame=>receive(frame.tone ?
    {...frame,tone:{tone:frame.tone,strength:frame.strength??75}} : frame),...args)

// A confirmed expression is an override for the open message. Keep the two
// original values separately so adjusting speed never saves the override.
export function messageReading(player, controls) {
  let tone, strength
  const sync = () => {
    controls.undo.hidden = tone == null && strength == null
    controls.note.textContent = strength == null ? 'Remembered in this browser.' : 'Strength for this message only.'
  }
  return {
    apply(draft, nextTone, value) {
      tone ??= draft.tone
      strength ??= player.sound.strength
      draft.tone = nextTone
      player.sound = {...player.sound, strength:value}
      sync()
    },
    // A subsequent manual edit wins, even when the user taps Undo.
    manual(change) {
      if ('tone' in change) tone = undefined
      if ('strength' in change) strength = undefined
      sync()
    },
    preferences() {
      return {...player.sound, strength:strength ?? player.sound.strength}
    },
    restore(draft) {
      if (tone == null && strength == null) return false
      draft.tone = tone ?? draft.tone
      player.sound = this.preferences()
      tone = strength = undefined
      sync()
      return true
    }
  }
}
