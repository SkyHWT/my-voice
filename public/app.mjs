import {analyze,draw} from './prosody.mjs'
import {icon,face,moods} from './icons.mjs'
import {Preferences,matchGesture,savedNote,usesLocalRecord} from './preferences.mjs'
import {getClips,recognize,makePrototype} from './recognition.mjs'
import {plot} from './replay.mjs'
import {Draft,Capture,FrameRate,LIMIT,changeRange,insertion} from './compose.mjs'
import {setupWireless,usingWireless} from './wireless.mjs'
import {cameraSource} from './camera-source.mjs'
import {openCamera} from './camera.mjs'
import {preload} from './preload.mjs'
import {guide,inventory} from './guide.mjs'
import {PHRASES,SCENES,lookup} from './phrases.mjs'
import {Shelf,KEY,MAX_LINES,checks,difference,leavesOut,reach,same,spans,swapped,words as spoken} from './lines.mjs'
import {COMPARISON,DEMO,SOUND,Player,soundFrom,visible,label as titleCase} from './speech.mjs'
import {messageReading,sentenceCamera} from './reading.mjs'
import {hasChinese,mountChinese} from './chinese.mjs'
import {mountSpeech} from './toast.mjs'

const $ = id => document.getElementById(id)
const show = (id,yes=true) => $(id).hidden = !yes
// The first two sentences also sit on the camera picture, where a signer is looking.
const tell = text => {
  $('readout').textContent = text
  $('cue').textContent = text.split(/(?<=[.?…]) /).slice(0,2).join(' ')
}
const status = text => $('output').textContent = text
const pressed = (b,yes) => b.setAttribute('aria-pressed', String(yes))
function action(text,fn,group) {
  const b = document.createElement('button')
  b.type = 'button'
  b.textContent = text
  b.addEventListener('click',fn)
  group.append(b)
  return b
}
for (const el of document.querySelectorAll('[data-icon]')) el.insertAdjacentHTML('afterbegin',icon(el.dataset.icon))
guide($('guide'))
inventory($('inventory'))
let draft = new Draft(), saved = [], clips, revision = 0, controller, capture, active = ''
let takes = [], teachingBusy = false
let offer = null, asked = '', memoryWrite = false
let rewriting = null, undo = null, cue = null, originLabel = ''
let earlier = null, low = [], slots = [], idleTimer, redoSlot = null, busy = 0, session = null, chip = 'untried'
const learned = new Map()
let proposal = null
const warning = 'Was that two signs? Lower your hands a little longer between them.'
const unsure = 'Not sure. Pick one or try again.'
const ready = 'Ready for the next sign.'
const writingOff = "Suggestions aren't available right now. Your words are unchanged."
const current = ()=>draft.blocks.find(b=>b.id===draft.active)
const selected = b=>b.choices[b.index]
function singleLabel(){
  return draft.blocks.length===1 ? selected(draft.blocks[0]).label : draft.blocks.length ? '' : originLabel
}
let cameraLoaded = false, signsLoaded = false
const words = $('words')
const language=mountChinese(words,render)
let connector=false
const player = new Player()
const reading = messageReading(player,{undo:$('undo-reading'), note:$('sound-note')})
const recent = []
const shelf = new Shelf()
// Where the last signed sentence sits in the message, and the last line used.
let said = null, taken = '', sampled = null, talk = null, feel = null
let playback = 0, retry = false
const canPlay = () => draft.text.trim() && draft.text.length <= LIMIT
let stressText='', keyword=null, unstressed='', graphs=[], speakingTone=null
const showTone=t=>{for(const b of $('tones').children)pressed(b,b.dataset.tone===(t||draft.tone))}
function resetGraphs(){
  graphs=[]
  player.clear()
  $('curves').replaceChildren()
  show('curves',false)
}
function displaySpeech(clips,t){
  speakingTone=t
  showTone(t)
  if(!clips.length){resetGraphs();return}
  if(!t){
    // The "000" in $1,000 has no word of its own to stress. Say so.
    unstressed=''
    if(keyword!==null && clips.some(c=>c.timing && c.timing.focus!==keyword)){
      unstressed=$('stress-words').children[keyword]?.textContent ?? ''
      keyword=null
      renderStress()
    }
    graphs=clips.map(c=>{
      c.analysis??=analyze(c.buffer.getChannelData(0),c.buffer.sampleRate,c.timing)
      return {tone:c.tone,text:c.text,analysis:c.analysis}
    })
    show('curves')
    const canStress=!$('stress-toggle').hidden
    if(canStress && $('stress-panel').hidden)$('stress-toggle').click()
    draw($('curves'),graphs,null)
    if(innerWidth<821 && (clips.length>1||$('curves').getBoundingClientRect().top<0)){
      $('curves').scrollIntoView({block:'center',behavior:'instant'})
    }
  }
  for(const row of $('curves').querySelectorAll('figure')){
    row.classList.toggle('playing',row.dataset.tone===t)
  }
}
function expandStress(open) {
  show('stress-panel',open)
  $('stress-toggle').setAttribute('aria-expanded',String(open))
}
function renderStress() {
  const expressive=player.expressive && !hasChinese(draft.text)
  if (stressText!==draft.text || !expressive) {
    if(stressText!==draft.text && (hasChinese(stressText)||hasChinese(draft.text)))status('You choose when to speak.')
    resetGraphs()
    unstressed=''
    stressText=draft.text
    keyword=null
    expandStress(false)
    $('stress-words').replaceChildren()
  }
  show('stress-toggle',expressive && /[a-zA-Z0-9]/.test(stressText))
  $('stress-toggle').textContent=keyword===null ? 'Emphasis' : 'Emphasis ✓'
  Array.from($('stress-words').children).forEach((btn,i)=>pressed(btn,i===keyword))
}
$('stress-toggle').onclick = ()=>{
  if (!$('stress-panel').hidden) return expandStress(false)
  const group=$('stress-words')
  // Match the written word boundaries in voice.py, including contractions.
  const tokens=visible(stressText).match(/[A-Za-z0-9]+(?:['’][A-Za-z0-9]+)*/g) || []
  group.replaceChildren()
  tokens.forEach((word,i)=>{
    const btn=action(word,()=>{
      cancelPlay()
      keyword=keyword===i ? null : i
      renderStress()
      refreshGraphs()
    },group)
    btn.setAttribute('aria-label',word+', word '+(i+1)+' of '+tokens.length)
  })
  expandStress(true)
  renderStress()
}
// Both come with the private link only. `checker` asks IRIS about one sign.
let sentences, checker=null, moments=null
function sentenceSnapshot(previous=null) {
  return {draft:draft.clone(),originLabel,cue,keyword,said,sentence:true,previous}
}
function enableSentences([{mountSentence,privacy},live,,{mountWordCheck,sameChoice,wordPrivacy}]) {
  const policy=$('camera-policy')
  const local=policy.textContent
  const facePolicy=$('face-policy')
  const localFace=facePolicy.textContent
  const limits=$('privacy-info').querySelector('p')
  const localLimits=limits.textContent
  const stays=document.querySelector('p.privacy[data-icon=lock]').lastChild
  const localStays=stays.textContent
  let whole=false
  const where=()=>{
    policy.textContent=whole
      ? privacy(live)+' Sign-Speak may keep your video and use it to improve their AI.'
      : checker?.on ? wordPrivacy+' Sign-Speak may keep your video and use it to improve their AI.' : local
    stays.textContent=checker?.on ? 'Clips of unsure signs go to Sign-Speak. The rest stay on this device.' : localStays
  }
  sentences=mountSentence($('input'),{
    live,
    camera:sentenceCamera(openCamera),
    mode(next) {
      whole=next
      if(whole) {
        checker?.clear()
        pane('')
        preload({signs:false})
      }
      limits.textContent=whole
        ? 'Sign naturally. Lower your hands for 1.5 seconds or tap Done to finish. Check the words before you speak. Not for medical, emergency or police use.'
        : localLimits
      where()
      facePolicy.textContent=whole ? 'Writing help receives no facial measurements.' : localFace
    },
    insert(text,expression,retake) {
      const replace=retake && undo?.inserted
      // A selected word is being checked. The next sentence goes after this one.
      const place=said && words.selectionStart<words.selectionEnd ? said.end : words.selectionStart
      const change=insertion(draft.text,place,text,LIMIT,replace)
      if(!change)return false
      const before=draft.text, snapshot=sentenceSnapshot(replace ? undo : null)
      snapshot.inserted={start:change.range.start,end:change.caret}
      changing()
      draft.edit(change.value,change.range)
      adjustAnchors(before,change.range)
      undo=snapshot
      said={...snapshot.inserted,text}
      earlier=null
      cue=expression?.tone||null
      draft.cueStrength=expression?.strength
      noticeFace()
      options()
      words.setSelectionRange(change.caret,change.caret)
      return {lines:$('quick').querySelectorAll('.saved').length}
    },
    undo:()=>$('undo').click(),
    lines:()=>$('write-lines').click()
  })
  checker=mountWordCheck(document.querySelector('.sentence-panel'),{
    toggled(on) {
      where()
      document.querySelector('#one-sign small').textContent=on ? 'Your device + IRIS' : 'On your device'
      // The clip needs a larger picture. Open the camera again for it.
      if(controller && active!=='teach'){finishSession();beginTake()}
      showSigns()
    },
    changed(ask) {
      // Two models agree on the word you already have. Nothing left to check.
      const block=ask && draft.blocks.find(b=>b.ask===ask.id)
      if(block && ask.word && ask.sure && !block.merged && agreed(block.choices,ask)===block.index)block.question=false
      showSigns()
      if(ask?.said && !player.current)status('IRIS read “'+(ask.word || ask.said)+'”. Check it before you speak.')
    }
  })
  agreed=(choices,ask)=>ask?.word ? sameChoice(ask.word,choices.map(({label,text})=>[label,text ?? labelText(label)])) : -1
}
const labelText=label=>label.startsWith('custom-') ? saved.find(v=>v.label===label)?.text : lookup(label)
// Blocks hold a number, because Undo copies them and a clip cannot be copied.
const asks=new Map()
const askFor=b=>asks.get(b?.ask)
// The choice IRIS named, or -1.
let agreed=()=>-1
// A word or phrase only IRIS knows enters your message as typed words. It is never
// learned as a gesture, and no model is trained with it.
function useWord(text,{block,slot}){
  const before=draft.text
  const change=block
    ? {value:before.slice(0,block.start)+text+before.slice(block.end),range:{start:block.start,end:block.end},caret:block.start+text.length}
    : insertion(before,slot.position,text,LIMIT)
  if(!change || change.value.length>LIMIT)return tell('Make room in your message.')
  const snapshot={...sentenceSnapshot(undo),low:[...low]}
  changing()
  draft.edit(change.value,change.range)
  adjustAnchors(before,change.range,slot)
  if(slot){
    low=low.filter(item=>item!==slot)
    cue=slot.tone||null
    draft.cueStrength=slot.strength??75
    if(cue)noticeFace()
  }
  undo=snapshot
  // Numbers, names and each "not" are marked to check, as in a whole sentence.
  const start=block ? block.start : change.range.start
  said={start,end:change.caret,text}
  options()
  status('Check your words and tone, then press Speak.')
}
// Every word of a long translation has to be visible to be checked.
function fitWords() {
  words.style.height=''
  if (words.scrollHeight>words.clientHeight) words.style.height=words.scrollHeight+'px'
}
new ResizeObserver(entries=>{
  const width=entries[0].contentRect.width
  if (width!==fitWords.width) {fitWords.width=width; fitWords()}
}).observe(words)
function render(playing=!!player.current) {
  if (words.value !== draft.text) words.value = draft.text
  const {chinese,unavailable}=language()
  fitWords()
  renderStress()
  for(const id of ['preview','voices','strength-row'])show(id,player.expressive && !chinese)
  show('device-note',!player.expressive && !chinese)
  for(const id of ['more','sharing'])show(id,connector && !chinese)
  $('count').textContent = draft.text.length+' / '+LIMIT
  $('speak').disabled = (!canPlay() || unavailable) && !playing
  $('compare').disabled=playing || unavailable
  const kept=Boolean(draft.text.trim() && shelf.find(draft.text))
  $('keep-line').disabled=!canPlay() || kept
  $('keep-line').lastChild.textContent=kept ? 'Kept' : 'Keep line'
  $('preview').disabled=!canPlay()||playing
  $('more').disabled = !canPlay() || !!rewriting
  showTone(speakingTone)
  $('more').lastChild.textContent=draft.blocks.length ? 'Make a sentence' : 'More ways to say it'
  sentences?.updateUndo(!!undo?.sentence)
  show('undo',!!undo)
  $('enroll-tone').textContent = 'Uses your selected tone · '+titleCase(draft.tone)
}
function chooseTone(t) {
  reading.manual({tone:t})
  dismissOffer(false)
  cancelPlay()
  if(graphs.length===1 && graphs[0].tone!==t)resetGraphs()
  draft.tone = t
  show('hint',false)
  render()
}
for (const [key,name] of moods) {
  const btn = action(name,()=>chooseTone(key),$('tones'))
  btn.dataset.tone = key
  btn.insertAdjacentHTML('afterbegin',face(key))
}
function adjustAnchors(before,hint,exclude) {
  if(before===draft.text)return
  const change = changeRange(before,draft.text,hint)
  if(!change) return
  const {start,end,inserted}=change
  for(const slot of [...slots,...low,redoSlot]) {
    if(!slot || slot===exclude || slot.position<start) continue
    if(slot.position===start && start===end && (!exclude || slot.serial<exclude.serial)) continue
    slot.position=slot.position<=end ? start+inserted : slot.position+inserted-(end-start)
  }
}
// One set of voice settings for every tone, the preview and the comparison.
const SOUND_KEY='my-voice-sound-1'
const sliders=['strength','speed','pitch','volume']
let soundTimer
const spokenValue={
  strength:v=>v+' percent',
  speed:v=>v===1 ? 'Normal speed' : v+' times',
  pitch:v=>v ? Math.abs(v)+(Math.abs(v)===1 ? ' semitone ' : ' semitones ')+(v>0 ? 'higher' : 'lower') : 'Normal pitch',
  volume:v=>Math.round(v*100)+' percent'
}
const shownValue={strength:v=>v+'%',speed:v=>v+'×',pitch:v=>(v>0 ? '+' : v<0 ? '−' : '')+Math.abs(v),volume:v=>Math.round(v*100)+'%'}
function showSound(save=false){
  const sound=player.sound
  for(const btn of $('voices').children)pressed(btn,btn.dataset.voice===sound.voice)
  for(const name of sliders){
    const input=$(name), value=sound[name]
    if(Number(input.value)!==value)input.value=value
    input.setAttribute('aria-valuetext',spokenValue[name](value))
    input.nextElementSibling.textContent=shownValue[name](value)
  }
  const same=Object.keys(SOUND).every(name=>sound[name]===SOUND[name])
  $('adjust-toggle').lastChild.textContent=same ? 'Adjust' : 'Adjusted'
  $('adjust-reset').disabled=same
  if(!save)return
  const preferred=reading.preferences()
  try{
    if(Object.keys(SOUND).every(name=>preferred[name]===SOUND[name]))localStorage.removeItem(SOUND_KEY)
    else localStorage.setItem(SOUND_KEY,JSON.stringify(preferred))
  }catch{/* The settings still apply until the page closes. */}
}
function setSound(change){
  reading.manual(change)
  const only=Object.keys(change).join()
  player.sound={...player.sound,...change}
  if(only==='volume')player.setVolume(change.volume)
  else {
    dismissOffer(false)
    cancelPlay()
    // Redraw a visible curve once the slider rests. Otherwise drop old audio.
    clearTimeout(soundTimer)
    if(graphs.length)soundTimer=setTimeout(refreshGraphs,350)
    else player.clear()
  }
  showSound(true)
}
for(const btn of $('voices').children)btn.onclick=()=>setSound({voice:btn.dataset.voice})
for(const name of sliders)$(name).oninput=()=>setSound({[name]:Number($(name).value)})
$('adjust-reset').onclick=()=>{player.setVolume(SOUND.volume);setSound(SOUND)}
$('adjust-toggle').onclick=()=>{
  const open=$('adjust').hidden
  show('adjust',open)
  $('adjust-toggle').setAttribute('aria-expanded',String(open))
}
try{player.sound=soundFrom(JSON.parse(localStorage.getItem(SOUND_KEY)))}catch{/* Keep the defaults. */}
showSound()
function changing() {
  originLabel=''
  undo=said=null
  dismissOffer()
  cancelPlay()
}
function restoreReading(){
  if(!reading.restore(draft))return
  dismissOffer(false)
  cancelPlay()
  resetGraphs()
  showSound()
  render()
}
$('undo-reading').onclick=restoreReading
function noticeFace(){
  noticeTone(cue,null,draft.cueStrength)
}
function noticeTone(t,stress,strength) {
  const level=t && player.expressive && ({50:'softer',75:'normal',100:'stronger'})[strength]
  if(t===draft.tone&&!stress&&(!level || strength===player.sound.strength))t=null
  if(!t && !stress) return show('hint',false)
  const parts=[t && titleCase(t),level,stress && 'stress “'+stress+'”'].filter(Boolean)
  $('hint').textContent='Try '+parts.join(', ')+'?'
  $('hint').onclick=()=>{
    if(level){
      dismissOffer(false)
      cancelPlay()
      resetGraphs()
      reading.apply(draft,t,strength)
      showSound()
      if($('adjust').hidden)$('adjust-toggle').click()
      render()
    } else if(t) chooseTone(t)
    if(stress){
      const i=(visible(draft.text).match(/[A-Za-z0-9]+(?:['’][A-Za-z0-9]+)*/g)||[]).findIndex(w=>w.toLowerCase()===stress.toLowerCase())
      if(i>=0 && player.expressive) {
        keyword=i
        refreshGraphs()
        if($('stress-panel').hidden) $('stress-toggle').click()
        renderStress()
      }
    }
    show('hint',false)
  }
  show('hint')
}
function options(){
  showSigns()
  closeLines()
  showChecks()
  render()
  showFeel()
}
function showSigns(){
  const b=current()
  const group=$('blocks')
  group.replaceChildren()
  draft.blocks.forEach((block,i)=>{
    const btn=action(selected(block).text+(block.question?' ?':''),()=>{
      draft.active=block.id
      options()
    },group)
    btn.dataset.block=block.id
    btn.setAttribute('aria-label','Sign '+(i+1)+': '+btn.textContent)
    btn.setAttribute('aria-controls','options')
    pressed(btn,block===b)
  })
  show('matches',!!b)
  $('options').replaceChildren()
  if(b) {
    b.choices.forEach(({label,text},i)=>{
      const btn=action(label.startsWith('custom-') ? text : label,()=>{
        const before=draft.text
        changing()
        const previous=b.index
        if(!draft.pick(i,b.id)) tell('Make room in your message to change this sign.')
        else {
          adjustAnchors(before)
          b.question=false
          // What IRIS said must never teach our own model.
          if(previous!==i && !askFor(b)?.said) considerLearning(b,label)
        }
        options()
      },$('options'))
      btn.dataset.label=label
      pressed(btn,b.index===i)
      btn.classList.toggle('iris-match',i===agreed(b.choices,askFor(b)))
    })
    $('caution').textContent=b.merged ? warning : b.question ? 'Check this sign or choose a different word.' : ''
  }
  $('matches').querySelector('.iris-note')?.remove()
  const second=askFor(b) && checker?.note(askFor(b),{index:agreed(b.choices,askFor(b)),chosen:b.index,use:word=>useWord(word,{block:b})})
  if(second)$('matches').append(second)
  const pending=$('pending')
  pending.replaceChildren()
  low.forEach(slot=>{
    const row=document.createElement('div')
    row.className='bar'
    const prompt=document.createElement('p')
    prompt.textContent=unsure+(slot.result.merged?' '+warning:'')
    row.append(prompt)
    pending.append(row)
    const same=agreed(slot.result.choices,slot.ask)
    slot.result.choices.forEach(({label},index)=>action(label.startsWith('custom-') ? saved.find(v=>v.label===label)?.text||'Your gesture' : label,()=>{
      low=low.filter(item=>item!==slot)
      if(!insertSign(slot,index)) low.push(slot)
      options()
    },row).classList.toggle('iris-match',index===same))
    action('Redo',()=>{checker?.cancel(slot.ask);low=low.filter(item=>item!==slot); retryAt(slot)},row)
    action('Dismiss',()=>{checker?.cancel(slot.ask);low=low.filter(item=>item!==slot);options()},row).className='lite'
    const second=slot.ask && checker?.note(slot.ask,{index:same,use:word=>useWord(word,{slot})})
    if(second)row.append(second)
  })
}
// Numbers, each "not" and names of the last signed sentence. Tap to select one.
function showChecks(){
  const row=$('facts'), spots=said ? checks(draft.text.slice(said.start,said.end)) : []
  show('facts',spots.length)
  const title=document.createElement('small')
  title.textContent='Check first'
  row.replaceChildren(title)
  for(const {start,end,text} of spots){
    const from=said.start, btn=action(text,()=>{
      words.focus()
      words.setSelectionRange(from+start,from+end)
    },row)
    btn.setAttribute('aria-label','Select “'+text+'” in your words')
  }
}
const lineSpans = () => draft.text===taken ? [] : spans(draft.text,draft.blocks,said)
// Typing next to or inside the signed sentence becomes part of the search.
function follow(span,change){
  if(!span || !change)return span
  const {start,end,inserted}=change, shift=inserted-(end-start)
  if(end<span.start)return {...span,start:span.start+shift,end:span.end+shift}
  if(start>span.end)return span
  const next={...span,start:Math.min(span.start,start),end:Math.max(span.end,end)+shift}
  return next.end>next.start ? next : null
}
function closeLines(){
  $('quick').replaceChildren()
  lineSpans().some(offerLines)
}
// Three feelings for the same words, whenever a sample's sentence is in the message.
const threeWays = () => feel && draft.text===feel.text ? feel.ways : null
function showFeel(){
  const ways=threeWays(), button=$('compare'), place=$(ways ? 'feel-slot' : 'compare-slot')
  show('feel',Boolean(ways))
  if(button.parentNode!==place)place.append(button)
  $('mood').textContent=ways ? feel.mood ?? 'Which one do you mean?' : ''
  button.lastChild.data=ways ? 'Hear it '+ways[0]+', '+ways[1]+' and '+ways[2] : 'Hear it three ways'
}
function offerTyping(scene){
  const title=document.createElement('p')
  title.className='fine'
  title.textContent='You signed one word. Type what a mistake would change: a name, a dose, a number.'
  $('quick').append(title)
  action('Type “'+scene.typed+'”',()=>{
    words.value=insertion(draft.text,draft.text.length,scene.typed,LIMIT).value
    words.dispatchEvent(new Event('input'))
  },$('quick')).className='quick'
  return true
}
function offerLines(span){
  const quick=$('quick')
  const slice=({start,end})=>draft.text.slice(start,end), part=slice(span), {whole,typed,needs,search}=span
  const only=draft.blocks.length===1 ? selected(draft.blocks[0]).label : ''
  const record=only && saved.find(v=>v.label===only && v.expires>Date.now()/1000)
  // A sign like "please" is too common to search for, so it has a fixed line.
  const usual=PHRASES[only] && shelf.find(PHRASES[only])
  const scene=active==='watch' && sampled?.label===only && {...sampled,...shelf.find(sampled.text)}
  if(scene?.typed){
    if(draft.text===scene.label)return offerTyping(scene)
    // The sign and the typed details are one message, so the sentence replaces both.
    if(draft.text===scene.label+' '+scene.typed)span={start:0,end:draft.text.length,needs:[],typed:''}
  }
  const lines=[record,scene,usual,...shelf.offer(whole && span.wide ? slice(span.wide) : part,typed,needs,search)].filter((line,i,all)=>
    line && all.findIndex(other=>other && same(other.text,line.text))===i)
  for(const line of lines.slice(0,3)){
    if(same(line.text,part))continue
    const btn=action('',()=>takeLine(line,span),quick), text=document.createElement('span')
    text.textContent=line.text
    btn.append(text)
    const own=line!==record && shelf.find(line.text)
    btn.className=own ? 'quick saved' : 'quick'
    btn.title=line===record ? 'Remembered phrase' : own ? 'One of your lines' : 'A sentence for this sample'
    // Typed words that stay in the message are not lost.
    const replaced=slice(reach(span,line.text)), gone=spoken(replaced)
    const note=line===record ? '' : !whole && !draft.blocks.length ? leavesOut(line.text,part,part) :
      whole || needs.length ? difference(line.text,replaced,spoken(typed).filter(word=>gone.includes(word)).join(' ')) :
      line===scene ? 'Suggested tone: '+titleCase(line.tone) : ''
    if(note){
      const small=document.createElement('small')
      small.textContent=note
      text.append(small)
    }
  }
  const found=quick.querySelector('.saved')
  if(found || whole && shelf.own){
    const title=document.createElement('p')
    title.className='fine'
    title.textContent=!found ? 'Looking for one of your lines? Type a word from it.' :
      whole ? 'Did you mean one of your lines?' : 'From your lines'
    quick.prepend(title)
  }
  return Boolean(quick.childElementCount)
}
function takeLine(line,span){
  if(line.ways)feel=line
  const range=reach(span,line.text)
  const change=insertion(draft.text,range.start,line.text,LIMIT,range)
  if(!change)return status('Make room in your message to add this line.')
  // Undo first returns the translation, then the message before it. Another
  // take replaces the line, because the line stands for that sentence.
  const sentence=said && undo?.sentence ? sentenceSnapshot(undo) : null
  useText(change.value,singleLabel(),range)
  if(sentence)undo={...sentence,inserted:{start:range.start,end:change.caret}}
  taken=change.value
  options()
  noticeTone(line.tone)
  if(threeWays())$('tone-line').scrollIntoView({block:'center'})
}
function retryAt(slot){
  redoSlot=slot
  options()
  if(!controller){
    if(active!=='copy') pane('copy')
    beginTake()
  }else tell('Ready. Repeat that sign.')
}
function removeBlock(redo){
  const b=current()
  if(!b)return
  const before=draft.text
  const slot={position:b.start,serial:0}
  changing()
  draft.remove(b.id)
  if(!draft.blocks.length){cue=null;show('hint',false)}
  if(!draft.text.trim())restoreReading()
  adjustAnchors(before)
  slot.position=Math.min(slot.position,draft.text.length)
  if(redo)retryAt(slot)
  else options()
}
$('drop').onclick=()=>removeBlock(false)
$('redo').onclick=()=>removeBlock(true)
$('type-instead').onclick=()=>{
  const b=current()
  if(!b)return
  changing()
  draft.detach(b.id)
  options()
  words.focus()
  words.setSelectionRange(b.start,b.end)
}
words.addEventListener('beforeinput',e=>{
  earlier={start:words.selectionStart,end:words.selectionEnd,inputType:e.inputType}
})
words.addEventListener('input',()=>{
  const prior=undo?.sentence ? sentenceSnapshot(undo) : null
  if(prior) {
    let oldest=prior
    for(let i=0;i<32 && oldest.previous;i++)oldest=oldest.previous
    oldest.previous=null
  }
  const before=draft.text
  // The Stop action redraws the editor. Commit the actual edit before that redraw.
  draft.edit(words.value,earlier)
  if(!draft.text.trim() || (earlier?.start===0 && earlier.end===before.length)) restoreReading()
  adjustAnchors(before,earlier)
  const sentence=follow(said,changeRange(before,draft.text,earlier))
  earlier=null
  changing()
  said=sentence
  undo=prior
  if(!draft.blocks.length) cue=null
  noticeFace()
  options()
})
function useText(text,label='',range=null){
  if(!range)restoreReading()
  const snapshot={draft:draft.clone(),originLabel,cue,keyword,said}
  const before=draft.text
  changing()
  undo=snapshot
  originLabel=label
  // A partial replacement must leave earlier signs selectable as well as visible.
  if(range)draft.edit(text,range)
  else {
    draft=new Draft()
    draft.edit(text)
    draft.tone=snapshot.draft.tone
  }
  adjustAnchors(before,range)
  show('hint',false)
  options()
}
$('undo').onclick=()=>{
  if(!undo)return
  const previous=undo, before=draft.text
  const tone=draft.tone
  changing()
  undo=previous.previous||null
  said=previous.said
  if(previous.low)low=previous.low
  draft=previous.draft
  draft.tone=tone
  if(!draft.text.trim())restoreReading()
  originLabel=previous.originLabel
  cue=previous.cue
  adjustAnchors(before)
  noticeFace()
  options()
  keyword=previous.keyword
  renderStress()
}
function stopCamera() {
  clearTimeout(idleTimer)
  controller?.abort()
  controller = null
  session = null
  capture = null
  moments?.stop()
  moments = null
  show('faster',false)
  show('video',false)
  show('cue',false)
  $('capture').disabled = false
  $('capture').textContent = 'Open camera'
}
function pane(mode) {
  sentences?.local()
  dismissOffer()
  cancelPlay()
  revision++
  stopCamera()
  active = mode
  showFeel()
  show('frame-rate',false)
  show('poster',!mode)
  show('paths',!mode)
  show('stage',mode)
  show('scenes',mode==='watch')
  show('camera-options',mode!=='watch' && !usingWireless())
  show('drawing',mode==='watch')
  show('live',mode==='copy'||mode==='teach')
  checker?.show(mode!=='watch' && mode!=='teach')
  show('practice',mode==='copy')
  show('lesson',mode==='teach')
  slots=[]
  busy=0
  $('sample-truth').textContent=''
  show('sample-truth',false)
  takes = []
  $('keep-gesture').checked=false
  $('meaning').value=''
  refreshLesson()
  show('hint',false)
  tell('')
  if(mode==='copy' || mode==='teach') preload()
}
$('close').onclick = ()=>pane('')
$('clear').onclick = ()=>{
  pane('')
  startOver()
}
function startOver(){
  checker?.clear()
  asks.clear()
  restoreReading()
  draft = new Draft()
  undo=said=null; low=[]; redoSlot=null; cue=null; originLabel=''; asked=''; taken=''
  show('learn',false); proposal=null
  options()
  status('You choose when to speak.')
}
let serial=0
function insertSign(slot,index){
  const before=draft.text
  const result={...slot.result,index,uncertain:false}
  if(index!==undefined) result.confident=true
  if(!draft.newGesture(result,saved,slot.position)){
    tell('Make room in your message. Up to 8 signs and 240 characters.')
    return false
  }
  changing()
  asked=''
  adjustAnchors(before,null,slot)
  const b=current()
  b.ask=slot.ask?.id
  if(result.merged) {b.question=true;b.merged=true}
  cue=slot.tone||null
  draft.cueStrength=slot.strength??75
  const own=saved.find(v=>v.label===selected(b).label)
  if(cue)noticeFace()
  else noticeTone(own?.tone)
  return true
}
async function read(data,id) {
  const teaching=active==='teach'
  const slot={position:redoSlot?.position??draft.text.length,serial:++serial,tone:data.tone,strength:data.strength}
  if(!teaching && !data.passing) redoSlot=null
  slots.push(slot)
  busy++
  if(!controller) $('capture').disabled=true
  tell((controller ? ready+' ' : '')+(signsLoaded?'Reading…':'Loading the sign model…'))
  try {
    await memoryReady
    if(id!==revision)return
    saved=saved.filter(item=>item.expires>Date.now()/1000)
    const result=await recognize(data.frames,data.fps,saved,data.idle)
    signsLoaded=true
    if(id!==revision)return
    if(teaching){
      takes.push(result.embedding)
      refreshLesson()
      tell(takes.length===3?'Enter your phrase and check the tone.':'Got it. Repeat the same gesture.')
      return
    }
    if(data.passing){
      if(!result.matched)return tell(controller ? ready : 'Camera off. Check your words.')
      redoSlot=null
    }
    slot.result={...result,merged:!!data.merged,confident:result.confident&&!data.merged}
    if(data.clip){
      slot.ask={id:slot.serial,clip:data.clip,state:'ready'}
      asks.set(slot.serial,slot.ask)
    }
    let message=unsure
    if(result.uncertain){
      if(low.length+draft.blocks.length<8)low.push(slot)
      if(data.merged)message+=' '+warning
    } else {
      if(!insertSign(slot))return
      message=selected(current()).text+(data.merged?' ? · '+warning:result.confident?'':' ? · Check this sign.')
    }
    if(result.uncertain || !slot.result.confident)checker?.ask(slot.ask)
    options()
    if(draft.blocks.length+low.length>=8 && controller){
      stopCamera()
      message+=' Eight signs reached.'
    }
    tell(message+(controller?' '+(capture?.start!=null?'Recording…':ready):''))
  } finally {
    if(id===revision){
      slots=slots.filter(x=>x!==slot)
      busy--
      if(!busy)$('capture').disabled=false
    }
  }
}
async function sample(scene) {
  pane('watch')
  redoSlot=null
  // The next scene replaces the last one's words. Anything you changed stays.
  if(sampled && !low.length && [sampled.label,sampled.text,sampled.label+' '+sampled.typed].includes(draft.text))startOver()
  sampled=scene
  const {label}=scene
  show('talk-sample',Boolean(talk && scene.talk))
  $('talk-sample').lastChild.data='Keep going: talk with the '+(scene.talk==='pharmacy' ? 'pharmacist' : 'front desk')
  const id = revision
  for (const b of $('samples').children) pressed(b,b.textContent===scene.scene)
  tell('Loading the recorded motion…')
  try {
    clips ??= await getClips()
    if (id!==revision) return
    const clip = clips.find(c=>c.label===label)
    $('drawing').dataset.label = clip.label
    plot($('drawing'),clip)
    await read({frames:clip.frames.map(f=>f.points),fps:clip.fps},id)
    if(id===revision){
      $('sample-truth').textContent='The signer was asked for: '+clip.label+'. My Voice did not use this label.'
      show('sample-truth')
    }
  } catch { if (id===revision) tell('Could not read this sample. Try again or type instead.') }
}
$('watch').onclick = ()=>sample(SCENES[0])
for (const scene of SCENES) action(scene.scene,()=>sample(scene),$('samples')).dataset.clip=scene.label
$('copy').onclick = ()=>pane('copy')
// One tap to the camera, from the front page and from your words. The draft stays.
// Closing the camera leaves the practice signs.
$('open-camera').onclick = $('add-sign').onclick = ()=>{
  const whole=$('input').classList.contains('sentence-mode')
  if(!whole){
    pane('copy')
    beginTake()
  }
  $(whole ? 'input' : 'stage').scrollIntoView({block:'nearest'})
}
$('start-typing').onclick = ()=>words.focus()
$('teach').onclick = $('teach-it').onclick = ()=>pane('teach')
$('reset-takes').onclick = ()=>pane('teach')
for(const term of ['help','want','need','what','doctor','eat']){
  const box=document.createElement('span')
  const btn=action(term,()=>{
    $('meaning').value=term
    refreshLesson()
  },box)
  btn.className='plain'
  const a=document.createElement('a')
  a.textContent='↗'
  a.setAttribute('aria-label','Look up '+term+' in Signing Savvy')
  a.target='_blank'
  a.rel='noopener noreferrer'
  a.href='https://www.signingsavvy.com/search/'+term
  box.append(a)
  $('missing').append(box)
}
function refreshLesson() {
  const isTeaching = active==='teach', ready=isTeaching && takes.length===3
  $('progress').textContent = takes.length+' of 3 recorded. Use the same motion each time.'
  show('enroll',ready)
  if(ready){
    const match=matchGesture(makePrototype(takes),saved)
    show('replacing',!!match)
    if(match)$('replacing').textContent='Replaces “'+match.text+'”.'
  }
  show('reset-takes',isTeaching && takes.length>0)
  show('capture',!ready)
  show('instruction',!ready)
  for(const b of $('missing').querySelectorAll('button'))pressed(b,b.textContent===$('meaning').value)
  $('save-gesture').disabled = !ready || teachingBusy || !$('meaning').value.trim()
  if (isTeaching && !ready && !capture) $('capture').textContent = 'Record gesture '+(takes.length+1)
}
$('meaning').oninput=refreshLesson
const memory=new Preferences(items=>{
  const changed=JSON.stringify(saved)!==JSON.stringify(items)
  const removed=saved.filter(old=>!items.some(v=>v.label===old.label))
  saved=items
  if(changed){
    for(const record of removed)forgetRecord(record)
    for(let i=recent.length-1;i>=0;i--)if(usesLocalRecord(items,recent[i]))recent.splice(i,1)
    closeLines()
    if($('library').open)listRecords()
  }
},()=>{
  recent.length=0
  learned.clear()
  $('clear').click()
  listRecords()
})
const memoryReady=memory.refresh().catch(()=>{})
async function saveRecord(record,box) {
  if(memoryWrite)throw Error('Please wait for the previous save.')
  memoryWrite=true
  try {
    const where=await memory.save(record,$(box).checked)
    return savedNote(where)
  } finally {memoryWrite=false}
}
const titleFor = label => label.startsWith('custom-') ? 'Your gesture' : label
function dismissOffer(clearChoices=true) {
  if(clearChoices) cancelRewrite()
  offer=null
  show('confirm',false)
}
function askOnce(item) {
  if (!item.label || singleLabel()!==item.label || draft.text!==item.text || draft.tone!==item.tone) return
  if (saved.some(v=>v.label===item.label && v.text===item.text && v.tone===item.tone)) return
  const key=JSON.stringify(item)
  if (asked===key) return
  asked=key
  offer=item
  $('keep-phrase').checked=saved.some(v=>v.label===item.label && v.kept)
  $('to-save').textContent=titleFor(item.label)+' · '+titleCase(item.tone)+' — '+item.text
  show('confirm')
}
$('skip').onclick=dismissOffer
$('remember').onclick=async ()=>{
  if (!offer || memoryWrite) return
  const entry=offer
  $('remember').disabled=true
  try {
    const note=await saveRecord(entry,'keep-phrase')
    if (offer===entry) {dismissOffer(); status(note)}
  } catch(error) {status(error.message)}
  finally {$('remember').disabled=false}
}
function forgetRecord({label,text}){
  for(let i=recent.length-1;i>=0;i--)if(recent[i].includes(text))recent.splice(i,1)
  if(originLabel===label)originLabel=''
  learned.delete(label)
  if(proposal===label){show('learn',false);proposal=null}
  const uses=choice=>choice.label===label
  for(const b of [...draft.blocks])if(b.choices.some(uses))draft.detach(b.id)
  low=low.filter(s=>!s.result.choices.some(uses))
  dismissOffer()
  undo=null
  options()
}
function listRecords() {
  const group=$('records')
  group.replaceChildren()
  if (!saved.length) group.textContent='No phrases saved yet.'
  for (const entry of saved) {
    const row=document.createElement('div')
    row.className='line'
    group.append(row)
    const use=action(entry.text,()=>{
      $('library').close()
      pane('')
      restoreReading()
      draft=new Draft()
      draft.edit(entry.text)
      draft.tone=entry.tone
      originLabel=entry.label; low=[]; redoSlot=null; undo=said=null; cue=null
      asked=''
      options()
      words.focus()
    },row)
    const tag=document.createElement('small')
    const where=entry.kept==='device' ? 'This browser' : entry.kept==='page' ? 'This page only' :
      'expires '+new Date(entry.expires*1000).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})
    tag.textContent=titleFor(entry.label)+' · '+titleCase(entry.tone)+' · '+where
    use.prepend(tag)
    const remove=action('Delete',async ()=>{
      remove.disabled=true
      try {
        await memory.remove(entry.label)
        $('library-note').textContent='Deleted.'
      } catch(error) {remove.disabled=false; $('library-note').textContent=error.message}
    },row)
    remove.className='delete lite'
    if(!entry.kept)action('Keep on this device',async event=>{
      const button=event.currentTarget
      button.disabled=true
      try {
        const where=await memory.move(entry)
        $('library-note').textContent=savedNote(where)
      }catch(error){button.disabled=false; $('library-note').textContent=error.message}
    },row).className='keep lite'
  }
}
$('memory').onclick=async ()=>{
  if (controller) pane('')
  cancelPlay()
  $('library-note').textContent=''
  // Show what is known at once, so that no button moves under a finger.
  const known=memory.loaded && JSON.stringify(saved)
  if(known)listRecords()
  else $('records').textContent='Loading…'
  linesChanged()
  $('library').showModal()
  try {
    await memory.refresh()
    if(JSON.stringify(saved)!==known)listRecords()
  } catch(error) {listRecords();$('library-note').textContent=error.message}
}
$('dismiss').onclick=()=>$('library').close()
function linesChanged(note=''){
  $('lines-note').textContent=note
  $('lines-count').textContent=shelf.lines.length===1 ? '1 line' : shelf.lines.length+' lines'
  $('lines-place').textContent=shelf.kept ? 'Kept only in this browser until you delete them.'
    : "This browser won't keep them. They are gone when you close this page."
  $('lines-clear').disabled=!shelf.lines.length
  const list=$('lines-list')
  list.replaceChildren()
  for(const line of shelf.lines){
    const row=document.createElement('div')
    row.className='line'
    list.append(row)
    const use=action(line.text,()=>{
      $('library').close()
      pane('')
      useText(line.text)
      noticeTone(line.tone)
      words.focus()
    },row)
    if(line.tone){
      const tag=document.createElement('small')
      tag.textContent=titleCase(line.tone)
      use.prepend(tag)
    }
    const remove=action('×',()=>changeLines(()=>{shelf.remove(line.text);linesChanged('Deleted.')}),row)
    remove.className='lite'
    remove.setAttribute('aria-label','Delete line: '+line.text)
  }
  closeLines()
  render()
}
const addedLines=n=>n===1 ? 'Added 1 line.' : 'Added '+n+' lines.'
function countLines({added,repeated,long,full}){
  return [addedLines(added),
    repeated && repeated+' already in the list.',
    long && long+' over 240 characters.',
    full && 'No room for '+full+'. The list holds '+MAX_LINES+'.'].filter(Boolean).join(' ')
}
$('lines-input').oninput=()=>{$('lines-add').disabled=!$('lines-input').value.trim()}
// Another tab can edit the same list before its storage event arrives. Read
// the latest list inside a same-origin lock before applying this tab's edit.
async function changeLines(edit){
  const apply=()=>{shelf.load();edit()}
  let entered=false
  try{
    if(shelf.kept && navigator.locks){
      await navigator.locks.request(KEY,()=>{entered=true;apply()})
      return
    }
  }catch(error){if(entered)throw error}
  apply()
}
$('lines-add').onclick=()=>{
  const input=$('lines-input'), pasted=input.value
  changeLines(()=>{
    const result=shelf.add(pasted.split('\n'))
    // Keep unaccepted rows and anything typed while waiting for the lock.
    if(!result.long && !result.full && input.value===pasted)input.value=''
    input.oninput()
    linesChanged(countLines(result))
    $('lines-list').scrollTop=0
  })
}
$('lines-restore').onclick=()=>changeLines(()=>linesChanged(addedLines(shelf.restore())))
$('lines-clear').onclick=()=>changeLines(()=>{shelf.clear();linesChanged('All lines deleted.')})
$('write-lines').onclick=()=>{
  $('memory').onclick()
  $('lines-input').focus()
}
$('keep-line').onclick=()=>{
  if(!canPlay())return
  const {text,tone}=draft
  changeLines(()=>{
    const {full}=shelf.add([text],tone)
    linesChanged()
    status(full ? 'Your list is full. Delete a line in My phrases first.' :
      shelf.kept ? 'Kept in this browser. Find it in My phrases.' : 'Kept on this page only. This browser could not save your lines.')
  })
}
window.addEventListener('storage',e=>{
  if(!shelf.kept || e.key!==KEY && e.key!==null)return
  shelf.load()
  linesChanged()
})
$('forget-recent').onclick=()=>{
  cancelRewrite()
  recent.length=0
  $('library-note').textContent='Recent speech context cleared.'
}
$('save-gesture').onclick = async ()=>{
  if (takes.length!==3 || teachingBusy || !$('meaning').value.trim()) return
  const id=revision, text=$('meaning').value.trim(), tone=draft.tone
  teachingBusy=true
  refreshLesson()
  try {
    const note=await saveRecord({text,tone,vector:makePrototype(takes)},'keep-gesture')
    if(id!==revision) return
    pane('copy')
    show('practice',false)
    tell(note+' Try the gesture again.')
    $('capture').textContent = 'Test your gesture'
  } catch(error) {
    if(id===revision) tell(error.message || 'Could not save. Try again.')
  } finally {teachingBusy=false; refreshLesson()}
}
function considerLearning(block,label){
  if(!block.embedding || label.startsWith('custom-') || block.learned || saved.some(v=>v.label===label && v.vector))return
  block.learned=true
  const examples=learned.get(label)||[]
  if(examples.includes(block.embedding))return
  learned.set(label,[...examples.slice(-2),block.embedding])
  if(learned.get(label).length===3 && !proposal){
    proposal=label
    $('keep-pattern').checked=saved.some(v=>v.label===label && v.kept)
    $('learn-prompt').textContent='Learn how you sign “'+label+'”?'
    show('learn')
  }
}
$('decline-learning').onclick=()=>{
  learned.delete(proposal);proposal=null;show('learn',false)
}
$('approve-learning').onclick=async ()=>{
  if(!proposal || memoryWrite)return
  const label=proposal
  const record=saved.find(v=>v.label===label)
  try{
    const note=await saveRecord({label,text:record?.text||lookup(label),tone:record?.tone||draft.tone,vector:makePrototype(learned.get(label))},'keep-pattern')
    if(proposal===label)$('decline-learning').click()
    status(note)
  }catch(error){status(error.message)}
}
// On a slow device the graphics chip may follow the hands faster. It is offered
// once per visit and used only if it proves itself in front of the camera.
$('faster').onclick=async ()=>{
  const current=session
  if(!current?.faster || chip!=='untried')return
  chip='trying'
  show('faster',false)
  armTimer()
  tell('Trying your graphics chip. The page may stop for a few seconds. Stay in the picture…')
  const better=await current.faster().catch(()=>false)
  if(better)chip='used'
  // Closing the camera ends the trial early. It can be tried again.
  else chip=session===current ? 'no help' : 'untried'
  if(session!==current)return
  show('frame-rate',false)
  tell((better?'Reading faster now. ':'That was not faster here. Nothing has changed. ')+(capture?.start!=null?'Recording…':ready))
}
function failCamera(error) {
  ++revision
  if(chip==='used')chip='no help'
  stopCamera()
  slots=[];busy=0
  tell(['GraphicsError','CameraChanged'].includes(error?.name) ? error.message : usingWireless() ? 'Check the wireless signal in Quik, then reopen the camera.' : cameraSource.selected ? 'Check Camera source, close any webcam preview and open the camera again.' : 'Camera unavailable. Check camera permission or use a recording instead.')
}
function completeTake(data,id){
  if(id!==revision)return
  if(!data)return tell('Keep your hands visible for longer and try again.')
  if(active==='teach')stopCamera()
  else {
    capture=new Capture()
    // An arm on its way to or from the desk is no sign. A taught gesture may be that small.
    if(data.passing && !saved.some(item=>item.vector))return tell(ready)
  }
  read(data,id).catch(()=>{
    if(id===revision){
      refreshLesson()
      if(controller)$('capture').textContent='Done'
      tell('Try one clear gesture with both shoulders in view.')
    }
  })
}
function finishSession(timeout=false){
  if(!controller)return
  const data=capture?.start!=null ? capture.finish() : null
  if(data)data.clip=moments?.cut()
  if(data)completeTake(data,revision)
  stopCamera()
  $('capture').disabled=busy>0
  if(!busy)tell(timeout?'Camera paused after a minute without signing. Open it again when you’re ready.':'Camera off. Check your words.')
  if(active==='teach')refreshLesson()
}
function armTimer(){
  clearTimeout(idleTimer)
  // The graphics chip gets its trial, which always ends by itself.
  idleTimer=setTimeout(()=>chip==='trying' ? armTimer() : finishSession(true),60000)
}
async function beginTake() {
  if(controller)return finishSession()
  if(active!=='teach' && draft.blocks.length+low.length>=8)return tell('Eight signs reached. Edit your words or start over.')
  dismissOffer()
  cancelPlay()
  const id=++revision
  controller=new AbortController()
  const signal=controller.signal
  show('video')
  show('cue')
  show('hint',false)
  const size=signsLoaded?14:23
  tell(cameraLoaded?'Opening your camera. Don’t sign yet…':'Getting ready. Don’t sign yet. Loading about '+size+' MB the first time…')
  show('frame-rate',false)
  const meter=new FrameRate()
  $('capture').disabled=true
  capture=new Capture()
  let phase='', waiting=null, met=false
  try{
    const opened=await openCamera($('video'),frame=>{
      if(id!==revision || !capture)return
      const fps=meter.add(frame.time)
      if(fps!==null && (frame.hands || capture.start===null || fps<10-1e-6)){
        const slow=fps<10-1e-6
        const info=slow?'Your device is reading slowly. Make the sign a little slower. '+fps.toFixed(1)+' fps':''
        if($('frame-rate').textContent!==info)$('frame-rate').textContent=info
        show('frame-rate',slow)
        show('faster',slow && chip==='untried' && Boolean(session?.faster))
      }
      if(frame.hands){armTimer();met=true}
      // Nothing has counted as a sign yet. Say what the camera sees.
      waiting ??= frame.time
      if(!met && frame.time-waiting>4000){
        waiting=frame.time
        const advice=(frame.seen ? 'I see your hand. Lower it, then sign.' : frame.face ? 'I can’t see your hands. Move back until your shoulders and both hands show.' : 'I can’t see you. Check the light and the camera, and face it.')
        if($('readout').textContent!==advice)tell(advice)
      }
      moments?.frame(frame.hands || capture.start!==null)
      const data=capture.push(frame)
      if(data)data.clip=moments?.cut()
      const next=frame.hands?'Recording…':capture.start!==null?'Lower your hands…':''
      if(next && next!==phase)tell(next)
      phase=next
      if(data){
        completeTake(data,id)
        phase=''
      } else if(data===null)tell('Sign a little more slowly.')
    },error=>{if(id===revision&&controller)failCamera(error)},signal,{graphics:chip==='used',wide:Boolean(checker?.on) && active!=='teach'})
    if(id!==revision||signal.aborted)return opened.stop()
    session=opened
    if(active!=='teach')moments=checker?.record($('video').srcObject) ?? null
    cameraLoaded=true
    $('capture').disabled=false
    $('capture').textContent=active==='teach'?'Finish gesture':'Done'
    if(capture?.start===null)tell('Ready. Raise your hands to start.')
    armTimer()
  }catch(error){if(id===revision && !signal.aborted)failCamera(error)}
}
setupWireless(()=>{if(controller)finishSession();sentences?.local()})
$('capture').onclick = beginTake
$('camera-options').addEventListener('toggle',()=>{
  if($('camera-options').open) cameraSource.bind($('camera-select'),$('camera-note'),$('camera-gopro'),$('camera-refresh'))
})
document.addEventListener('visibilitychange',()=>{if(document.hidden && controller) pane('')})
window.addEventListener('pagehide',()=>{recent.length=0; learned.clear(); proposal=null; show('learn',false); pane('')})
function playControls(playing) {
  $('speak').innerHTML = playing ? icon('stop')+'Stop' : icon('volume')+'Speak'
  if(!playing){
    $('curves').removeAttribute('aria-busy')
    speakingTone=null
    for(const row of $('curves').querySelectorAll('figure'))row.classList.remove('playing')
  }
  render(playing)
}
function cancelPlay() {
  show('device',false)
  if (!player.current) return
  ++playback
  player.stop()
  playControls(false)
  status('Stopped.')
}
function refreshGraphs(){
  if(!graphs.length)return
  const compare=graphs.length>1
  // Keep the previous layout stable while another word is being selected.
  player.clear()
  $('curves').setAttribute('aria-busy','true')
  say(compare,false,true)
}
async function say(compare=false,device=false,preview=false) {
  clearTimeout(soundTimer)
  if (player.current) return cancelPlay()
  if (busy || capture?.start!=null) return status('Finish the current sign first.')
  if (compare && !draft.text.trim()) { draft.edit(DEMO); render() }
  if (!canPlay()) return
  const id=++playback, {text,tone}=draft, label=singleLabel(), ways=threeWays() ?? COMPARISON
  if(controller) finishSession()
  show('device',false)
  playControls(true)
  try {
    const pending=player.play(text,compare ? ways : [tone],status,device,keyword,preview,displaySpeech)
    $('preview').disabled=true
    const ok=await pending
    if (!ok || id!==playback) return
    const missed=unstressed && '“'+unstressed+'” can’t be stressed by itself. Tap the word next to it.'
    if(preview){status(missed || 'Silent preview. Tap Speak to hear it.');return}
    if (!compare && !hasChinese(text)) {
      if(!usesLocalRecord(saved,text,draft.blocks,originLabel))recent.push(text)
      if(recent.length>3) recent.shift()
      askOnce({label,text,tone})
    }
    if(!compare)dispatchEvent(new CustomEvent('my-voice-said',{detail:{text,tone}}))
    status(missed || (compare ? ways.map(titleCase).join(' · ')+'. Same words every time.'+(threeWays() ? ' Pick the one you mean, then Speak.' : '') : 'Finished speaking.'))
    // On a phone the curves were on screen. Go back to where a tone is chosen.
    if(compare && threeWays() && innerWidth<821)$('tone-line').scrollIntoView({block:'start'})
  } catch (e) {
    if (id!==playback) return
    if(preview)resetGraphs()
    status(e.message)
    retry = compare
    show('device',e.message.includes('Device voice'))
  } finally { if(id===playback) playControls(false) }
}
$('speak').onclick = ()=>say()
$('preview').onclick = ()=>say(false,false,true)
$('compare').onclick = ()=>say(true)
$('device').onclick = ()=>say(retry,true)
// A private link can turn on whole sentences. Its code comes after the #, so the
// browser never puts it in a request address. Take it out of the address bar too.
const invite=/^#invite=([\w-]{20,64})$/.exec(location.hash)?.[1]
const hasInvite=location.hash.startsWith('#invite=')
if(hasInvite)history.replaceState(null,'',location.pathname+location.search)
addEventListener('hashchange',()=>{if(location.hash.startsWith('#invite='))location.reload()})
// The panel appears only once its styles are here, also on a slow connection.
const styles=href=>new Promise(ready=>{
  const css=document.createElement('link')
  Object.assign(css,{rel:'stylesheet',href,onload:ready,onerror:ready})
  document.head.append(css)
})
const invited=!invite ? Promise.resolve() : fetch('/api/invite',{method:'POST',
  headers:{'Content-Type':'application/json','X-My-Voice':'1'},body:JSON.stringify({code:invite})}).catch(()=>{})
invited.then(()=>fetch('/api/health')).then(r=>r.json()).then(data=>{
  if(data.iris===true) Promise.all([import('./iris.mjs'),data.iris_live===true ? import('./iris-live.mjs') : null,styles('/iris.css'),import('./iris-word.mjs')])
    .then(parts=>{
      enableSentences(parts)
      if(invite)$('whole').click()
    }).catch(()=>{})
  else if(hasInvite) {
    $('link-note').textContent='This private link no longer works. Everything else here does.'
    show('link-note')
  }
  // Conversation Mode comes only with a caption connector.
  if(data.listen===true) Promise.all([import('./conversation.mjs'),styles('/conversation.css')])
    .then(([m])=>{
      const answer=line=>{
        feel=line
        useText(line.text)
        noticeTone(line.tone)
        status('Check your words and tone, then press Speak.')
        document.querySelector('.paper').scrollIntoView({block:'start'})
      }
      talk=m.mountConversation(document.querySelector('header nav'),document.querySelector('main'),answer)
      $('talk-sample').onclick=()=>{const {talk:id}=sampled;pane('');talk.sample(id)}
      if(data.agent===true) return Promise.all([import('./helper.mjs'),styles('/helper.css')])
        .then(([{mountHelper}])=>mountHelper(talk,answer,$('start-agent')))
    }).catch(()=>{})
  player.expressive=!!data.voice
  // No button that can only fail. It comes with the writing connector.
  connector=data.connector===true
  if(!data.voice) status('Using the voice on this device.')
}).catch(()=>{player.expressive=false}).finally(render)
// The samples need the sign model. Fetch it once the page has settled.
setTimeout(()=>preload({camera:false}),1500)

function cancelRewrite() {
  rewriting?.abort()
  rewriting=null
  $('suggestions').replaceChildren()
  $('suggestion-status').textContent=''
  $('more').disabled=!canPlay()
}
function suggestion(line,parts){
  const alternatives=parts.filter(v=>v.choices)
  if(typeof line.text!=='string'||!line.text.trim()||line.text.length>LIMIT||
      !Array.isArray(line.used)||line.used.length!==alternatives.length)return
  const names=[]
  for(const [i,which] of line.used.entries()){
    const row=alternatives[i].choices
    if(!Number.isInteger(which)||!row[which])return
    const name=({label})=>label.startsWith('custom-')?saved.find(v=>v.label===label)?.text||'your gesture':lookup(label)
    if(which)names.push('Read “'+name(row[0])+'” as “'+name(row[which])+'”')
  }
  const b=action(line.text,()=>{
    const label=singleLabel()
    useText(line.text,label)
    noticeTone(line.tone,line.stress)
  },$('suggestions'))
  const meta=document.createElement('small')
  if(line.tone)meta.insertAdjacentHTML('afterbegin',face(line.tone))
  meta.append([line.tone&&titleCase(line.tone),line.stress&&'Stress “'+line.stress+'”',...names].filter(Boolean).join(' · '))
  if(meta.textContent)b.append(meta)
  // The words can all be there and still be about something else.
  const moved=swapped(line.text,draft.text)
  if(moved){
    const warn=document.createElement('small')
    warn.className='moved'
    warn.textContent=moved
    b.append(warn)
  }
}
$('more').onclick=async ()=>{
  if(rewriting||!canPlay()||hasChinese(draft.text))return
  if(usesLocalRecord(saved,draft.text,draft.blocks,originLabel)){
    $('suggestion-status').textContent='Writing help is off for on-device phrases.'
    return
  }
  cancelRewrite()
  const abort=rewriting=new AbortController()
  const text=draft.text,parts=draft.parts()
  const timeout=setTimeout(()=>abort.abort(),21000)
  const note=$('suggestion-status')
  $('more').disabled=true
  note.textContent='Writing suggestions… This can take up to 20 seconds.'
  let data
  try{
    const response=await fetch('/api/suggest',{method:'POST',signal:abort.signal,
      headers:{'Content-Type':'application/json','X-My-Voice':'1'},
      body:JSON.stringify({parts,history:[],...(cue?{cue}:{})})})
    if(response.ok||response.status===429)data=await response.json()
  }catch{/* The original draft remains editable. */}
  finally{clearTimeout(timeout)}
  if(rewriting!==abort)return
  rewriting=null
  render()
  if(text!==draft.text)return cancelRewrite()
  if(data?.source==='connector' && Array.isArray(data.choices))
    for(const line of data.choices)suggestion(line,parts)
  note.textContent=$('suggestions').children.length?'OpenRouter · Check the meaning. Choose words first, then tone.':data?.error||writingOff
}
mountSpeech($('give-speech'),player,()=>{clearTimeout(soundTimer);pane('')})
render()
