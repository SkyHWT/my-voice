// A made-up front desk to talk to. The desk's voice was made with this app's own
// speech engine. Its captions come from the same service as a real partner's.
export const RATE = 16000
export const CLINIC = Object.freeze([
  {audio: '/clinic/1.pcm', text: 'Hi there! Do you have an appointment today?', replies: [
    {text: 'Yes, at 3:30 with Dr. Lee.', tone: 'calm'},
    {text: "Yes, I do. I'm a little early!", tone: 'playful'}]},
  {audio: '/clinic/2.pcm', text: "Great, you're all checked in. Is there anything you need for your visit?", replies: [
    {text: "I'm deaf. Could I have an ASL interpreter, please?", tone: 'gentle'},
    {text: 'Yes, an ASL interpreter. I asked for one last week.', tone: 'angry'}]},
  {audio: '/clinic/3.pcm', text: 'Of course. The interpreter will be here in fifteen minutes. Is that okay?', replies: [
    {text: 'Yes, thank you so much!', tone: 'happy'},
    {text: 'Fifteen, not fifty? Great, thank you.', tone: 'happy'}]}
].map(Object.freeze))

// 16-bit samples to the range the browser plays and the captions expect.
export function samples(bytes) {
  const view = new DataView(bytes), out = new Float32Array(Math.floor(bytes.byteLength / 2))
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 32768
  return out
}
