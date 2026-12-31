// GestureSign's labels.json and held-out perSign recalls, in model order.
// Only the directory uses recall. It is not a score for a particular attempt.
// Older WebKit cannot parse JSON import attributes, even in an unused branch.
async function inventory() {
  const url=new URL('./asl/signs.json',import.meta.url)
  if (url.protocol==='file:' && globalThis.process?.versions?.node) {
    const {readFile}=await import('node:fs/promises')
    return JSON.parse(await readFile(url,'utf8'))
  }
  const response=await fetch(url)
  if (!response.ok) throw Error('Could not load the sign list. Please refresh.')
  return response.json()
}
const records=await inventory()
export const SIGNS = Object.freeze(records.map(row=>Object.freeze(row)))
const written = new Map(SIGNS.map(({label,word})=>[label,word]))
export const lookup = label => written.get(label) ?? label

// Optional, editable one-sign sentences. All 250 signs can also stand alone.
export const PHRASES = Object.freeze({
  hello: "Hello! How are you?",
  "thank you": "Thank you so much.",
  please: "Could you help me, please?",
  bye: "Bye! See you later.",
  water: "Can I have some water?",
  thirsty: "I'm thirsty.",
  hungry: "I'm hungry. Can we get something to eat?",
  potty: "I need the bathroom.",
  home: "I'd like to go home.",
  where: "Where is it?",
  stuck: "I'm stuck. Can you help me?",
  police: "Please call the police.",
  "call (on phone)": "Can you call me?",
  mom: "I want to talk to my mom.",
  better: "I feel better.",
  finish: "I'm finished.",
  happy: "I'm happy.",
  sad: "I feel sad.",
  cute: "That's so cute!",
  who: "Who is that?"
})
// Recorded signs to try without a camera. The model reads the recording first.
// `text` is offered only if the word it found is the one named here. The same
// sign can open two scenes, because the place decides what you say next.
export const SCENES = Object.freeze([
  {label:'hello',scene:'At a party',text:PHRASES.hello,tone:'happy'},
  {label:'hello',scene:'At the clinic',text:"Hello! I'm here for my appointment.",tone:'gentle',talk:true},
  {label:'blue',scene:'Shopping',text:'Do you have this in blue?'},
  {label:'giraffe',scene:'At the zoo',text:'Look at the giraffe!',tone:'playful'},
  {label:'quiet',scene:'Late at night',text:'Could you be a little quieter, please?',tone:'gentle'},
  {label:'police',scene:'Getting help',text:PHRASES.police}
].map(Object.freeze))
export const TONES = ['calm','happy','gentle','playful','sad','angry']
