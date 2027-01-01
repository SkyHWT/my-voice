// Made-up people to talk to without a partner. Their voices were made with this
// app's own speech engine. Their captions come from the same service as a real partner's.
export const RATE = 16000
export const TALKS = Object.freeze({
  clinic: {
    who: 'Front desk', title: 'Clinic front desk',
    over: 'End of the sample. At a real visit, ask for a qualified interpreter. My Voice is not for medical interpretation.',
    lines: [
      {audio: '/clinic/1.pcm', text: 'Hi there! Do you have an appointment today?', replies: [
        {text: 'Yes, at 3:30 with Dr. Lee.', tone: 'calm', ways: ['calm', 'happy', 'sad']},
        {text: "Yes, I do. I'm a little early!", tone: 'playful', ways: ['playful', 'happy', 'gentle']}]},
      {audio: '/clinic/2.pcm', text: "Great, you're all checked in. Is there anything you need for your visit?", replies: [
        {text: "I'm deaf. Could I have an ASL interpreter, please?", tone: 'gentle', ways: ['gentle', 'happy', 'angry']},
        {text: 'Yes, an ASL interpreter. I asked for one last week.', tone: 'angry', ways: ['angry', 'calm', 'sad']}]},
      {audio: '/clinic/3.pcm', text: 'Of course. The interpreter will be here in fifteen minutes. Is that okay?', replies: [
        {text: 'Yes, thank you so much!', tone: 'happy', ways: ['happy', 'gentle', 'playful']},
        {text: 'Fifteen, not fifty? Great, thank you.', tone: 'playful', ways: ['playful', 'happy', 'calm']}]}
    ]
  },
  pharmacy: {
    who: 'Pharmacist', title: 'Pharmacy',
    over: 'End of the sample. Go by the printed label, not by a caption. My Voice is not for medical interpretation.',
    lines: [
      {audio: '/pharmacy/1.pcm', text: 'Hi! Are you picking up a prescription?', replies: [
        {text: "Yes, please. I'm deaf, so I'll type some of this.", tone: 'gentle', ways: ['gentle', 'happy', 'sad']},
        {text: 'Yes. This is my second trip today.', tone: 'angry', ways: ['angry', 'playful', 'sad']}]},
      {audio: '/pharmacy/2.pcm', text: 'Here you go. It is one blue pill, twice a day, with food.', replies: [
        {text: 'Twice a day, not once? Please write it down for me.', tone: 'calm', ways: ['calm', 'happy', 'angry']},
        {text: 'Sorry, I missed that. Could you write it down?', tone: 'gentle', ways: ['gentle', 'happy', 'sad']}]},
      {audio: '/pharmacy/3.pcm', text: 'Of course. It is all on the label now. Is there anything else?', replies: [
        {text: "No, that's clear now. Thank you so much!", tone: 'happy', ways: ['happy', 'gentle', 'playful']},
        {text: "That's everything. You've been very kind.", tone: 'gentle', ways: ['gentle', 'happy', 'sad']}]}
    ]
  },
  // No replies here. The agent reads each caption and works out its own.
  repair: {
    who: 'Repair shop', agent: true,
    over: 'End of the sample. Press New goal and tell your agent what you need.',
    lines: [
      {audio: '/repair/1.pcm', text: 'Hi there! Picking up a repair? What name is it under?'},
      {audio: '/repair/2.pcm', text: 'Found it. We called you on Monday, but nobody answered.'},
      {audio: '/repair/3.pcm', text: "No problem, I've made a note. It comes to sixty five dollars, and it's ready now. Is that okay?"}
    ]
  }
})

// 16-bit samples to the range the browser plays and the captions expect.
export function samples(bytes) {
  const view = new DataView(bytes), out = new Float32Array(Math.floor(bytes.byteLength / 2))
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 32768
  return out
}
