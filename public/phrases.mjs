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
// `ways` are three feelings for the same words, and `mood` asks which one fits.
// `typed` is what a sign cannot carry safely, such as a dose.
export const SCENES = Object.freeze([
  {label:'hello',scene:'Old friend',text:"Hello! It's been so long!",tone:'happy',ways:['happy','playful','sad'],
    mood:'Thrilled to meet again, or sorry it took this long?'},
  {label:'hello',scene:'Clinic',text:"Hello! It's my first visit here.",tone:'gentle',ways:['happy','gentle','sad'],
    mood:'Cheerful, or tired and unwell?',talk:'clinic'},
  {label:'blue',scene:'Pharmacy',typed:'pill, 10 mg, twice a day?',text:'Is the blue pill 10 mg, twice a day?',
    tone:'calm',ways:['calm','sad','angry'],mood:'Just checking, or upset after asking twice?',talk:'pharmacy'},
  {label:'blue',scene:'Shop',text:'Do you have this in blue?',tone:'happy',ways:['happy','playful','sad'],
    mood:'Excited, or let down that they only have red?'},
  {label:'giraffe',scene:'Zoo',text:'Look at the giraffe!',tone:'playful',ways:['happy','playful','gentle'],
    mood:'Thrilled, or talking to a sleepy child?'},
  {label:'quiet',scene:'Late night',text:'Could you be a little quieter, please?',tone:'gentle',ways:['gentle','playful','angry'],
    mood:'Asking nicely, or for the third time?'},
  {label:'police',scene:'Lost wallet',text:'I lost my wallet. Where is the police station?',
    tone:'calm',ways:['calm','sad','angry'],mood:'Keeping calm, or badly shaken?'}
].map(Object.freeze))
export const TONES = ['calm','happy','gentle','playful','sad','angry']
