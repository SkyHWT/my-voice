// A mixed line stays together. No part of it goes to the English renderer.
export const hasChinese = text=>/\p{Script=Han}/u.test(text)
export const NO_CHINESE = 'No Chinese voice on this device.'

function voices(){
  try{return globalThis.speechSynthesis?.getVoices?.() || []}
  catch{return []}
}

export function chineseVoice(){
  if(!globalThis.SpeechSynthesisUtterance)return
  const local=voices().filter(v=>v.localService===true && /^zh[-_]/i.test(v.lang))
  return local.find(v=>/^zh[-_](CN|Hans)\b/i.test(v.lang)) || local[0]
}

// Keep punctuation on the preceding phrase for the voice's own intonation.
// Wait only between phrases, never speak punctuation on its own.
export function chinesePhrases(text){
  const phrases=[]
  let start=0
  for(const mark of text.matchAll(/(?:[!！…—]|\.\.\.|--)+[”’」』）)]*/gu)){
    const end=mark.index+mark[0].length
    const part=text.slice(start,end)
    if(!/[\p{L}\p{N}]/u.test(part))continue
    const pause=/[….]/.test(mark[0]) ? 440 : /[—-]/.test(mark[0]) ? 260 : 150
    phrases.push({text:part,pause})
    start=end
  }
  const tail=text.slice(start)
  if(!phrases.length || /[\p{L}\p{N}]/u.test(tail))phrases.push({text:tail})
  else phrases.at(-1).text+=tail
  phrases.at(-1).pause=0
  return phrases
}

export function mountChinese(words,refresh){
  const note=document.createElement('p'), missing=document.createElement('strong')
  note.id='chinese-note'
  note.className='fine'
  note.textContent="Chinese uses your device's voice. Tones change only its speed and pitch."
  missing.id='chinese-missing'
  missing.setAttribute('role','status')
  missing.textContent=NO_CHINESE
  words.after(note,missing)
  // Some browsers populate the list after the first getVoices() call.
  globalThis.speechSynthesis?.addEventListener?.('voiceschanged',()=>{
    if(hasChinese(words.value))refresh()
  })
  voices()
  return ()=>{
    const chinese=hasChinese(words.value), unavailable=chinese && !chineseVoice()
    note.hidden=!chinese
    missing.hidden=!unavailable
    words.classList.toggle('large-type',unavailable)
    if(chinese)words.setAttribute('aria-describedby',unavailable ? 'chinese-note chinese-missing' : 'chinese-note')
    else words.removeAttribute('aria-describedby')
    return {chinese,unavailable}
  }
}
