import {icon,face,moods} from './icons.mjs'
import {LIMIT} from './compose.mjs'
import {SpeechDraft,splitSpeech,SPEECH_LIMIT} from './speech-draft.mjs'
import {HandCue} from './speech-hands.mjs'
import {SpeechDeck} from './speech-deck.mjs'
import {hasChinese,chineseVoice,NO_CHINESE} from './chinese.mjs'
import {label,UNCLEAR} from './speech.mjs'
import {openCamera} from './camera.mjs'
import {analyze,draw} from './prosody.mjs'

const layout = `
<div class="sheet">
  <div class="line speech-top">
    <h2 id="speech-title"><img src="/art/voice.svg" width="34" height="34" alt="">Give a speech</h2>
    <button id="speech-edit" class="lite" hidden>${icon('edit')}Edit</button>
    <button id="speech-close" aria-label="Close speech" class="plain">${icon('close')}</button>
  </div>
  <section id="speech-write">
    <div class="line">
      <h3 id="speech-heading">Write your speech</h3>
      <span id="speech-count"></span>
    </div>
    <div id="speech-compose">
      <p>Paste up to 3,000 characters in English. You can edit each line and choose its tone.</p>
      <textarea id="speech-text" maxlength="${SPEECH_LIMIT}" aria-label="Speech text" placeholder="Thank you all for being here today."></textarea>
      <button id="speech-split" class="primary">Split into lines ${icon('arrow')}</button>
    </div>
    <div id="speech-review" hidden>
      <p>Review each line and choose its tone. Up to 240 characters per line.</p>
      <div id="speech-list" role="group" aria-label="Edit your lines"></div>
      <button id="speech-add" class="plain">${icon('plus')}Add a line</button>
      <p id="speech-info"></p>
      <button id="speech-start" class="primary">Get ready ${icon('arrow')}</button>
    </div>
    <div class="line speech-foot">
      <small id="speech-place"></small>
      <button id="speech-delete" class="lite">${icon('bin')}Delete speech</button>
    </div>
    <div class="bar" id="speech-check" hidden>
      <strong>Delete this speech?</strong>
      <button id="speech-keep">Keep it</button><button id="speech-erase">Delete</button>
    </div>
  </section>
  <section id="speech-read" hidden>
    <div class="line speech-index">
      <span id="speech-position"></span>
      <span id="speech-tone"></span>
    </div>
    <progress id="speech-progress" aria-label="Speech progress"></progress>
    <div id="speech-card">
      <div id="speech-current" aria-live="polite"></div>
      <div id="speech-next"><strong>Next</strong> <span></span></div>
      <div id="speech-graph" aria-label="Measured voice" role="group"></div>
    </div>
    <div id="speech-message" role="status"><span id="speech-status"></span><strong id="speech-strong" hidden>Stronger this time</strong></div>
    <div class="speech-buttons">
      <button id="speech-back" class="plain" aria-label="Previous line">${icon('back')}</button>
      <button id="speech-say" class="primary">${icon('volume',24)} Say this line</button>
      <button id="speech-stop" class="plain" aria-label="Stop speech">${icon('stop')}</button>
    </div>
    <p class="speech-keys">Space or → to speak · ← to go back · Esc to stop</p>
    <div class="speech-follow">
      <button id="speech-hands" role="switch" aria-checked="false" aria-describedby="speech-explain">
        ${icon('hand',22)} Follow my hands <span></span>
      </button>
      <div class="speech-camera">
        <video id="speech-video" hidden autoplay muted playsinline aria-label="Local camera"></video>
        <div>
          <p id="speech-explain">Raise a hand to speak one line. Lower it to wait. The camera stays on this device.</p>
          <p id="speech-detail" hidden>Hold up for 0.3 seconds and down for 0.5. A clear expression adds strength to this line only.</p>
          <span role="status" id="speech-camera-status"></span>
        </div>
      </div>
    </div>
  </section>
</div>`

function editor(get,draft,start) {
  const text=get('text'), list=get('list')
  function update(save=true){
    if(save)draft.save()
    const total=draft.lines.reduce((n,l)=>n+l.text.length,draft.text.length)
    get('count').textContent=total+' / 3,000'
    get('split').disabled=!draft.text.trim()
    get('start').disabled=!draft.lines.length || draft.lines.some(l=>!l.text.trim())
    get('add').disabled=total>=SPEECH_LIMIT || get('start').disabled
    get('delete').disabled=!draft.text && !draft.lines.length
    get('check').hidden=true
    get('place').textContent=draft.kept ? 'Saved only in this browser.' : 'This page only. Closing it may erase your changes.'
    for(const [i,el] of Array.from(list.children).entries()){
      el.querySelector('textarea').maxLength=Math.min(LIMIT,SPEECH_LIMIT-total+draft.lines[i].text.length)
    }
  }
  function row(line,i){
    const item=document.createElement('div')
    item.className='speech-row'
    item.innerHTML=`<span>${i+1}</span>
      <textarea rows="1" aria-label="Line ${i+1}" placeholder="Type a line"></textarea>
      <select aria-label="Tone for line ${i+1}"></select>
      <button class="lite" aria-label="Delete line ${i+1}">${icon('bin')}</button>`
    const area=item.querySelector('textarea'), select=item.querySelector('select')
    area.value=line.text
    area.oninput=()=>{line.text=area.value;update()}
    for(const [tone,name] of moods)select.add(new Option(name,tone))
    select.value=line.tone
    select.onchange=()=>{line.tone=select.value;update()}
    item.querySelector('button').onclick=()=>{
      draft.lines.splice(i,1)
      render(true)
    }
    return item
  }
  function render(save=false){
    const n=draft.lines.length
    get('compose').hidden=!!n
    get('review').hidden=!n
    get('heading').textContent=!n ? 'Write your speech' : n===1 ? 'One line' : n+' lines'
    text.value=draft.text
    list.replaceChildren(...draft.lines.map(row))
    update(save)
  }
  text.oninput=()=>{draft.text=text.value;update()}
  get('split').onclick=()=>{
    draft.lines=splitSpeech(text.value)
    draft.text=''
    render(true)
    list.scrollTop=0
  }
  get('add').onclick=()=>{
    draft.lines.push({text:'',tone:'calm'})
    render(true)
    list.lastElementChild.querySelector('textarea').focus()
  }
  get('start').onclick=start
  get('delete').onclick=()=>{
    get('check').hidden=false
    get('keep').focus()
  }
  get('keep').onclick=()=>{get('check').hidden=true;get('delete').focus()}
  get('erase').onclick=()=>{
    draft.lines=[]
    draft.text=''
    render(true)
    if(!draft.kept)get('place').textContent='Cleared here. Browser storage could not be checked.'
    text.focus()
  }
  render()
}

export function mountSpeech(button,composer,leaveComposer) {
  let dialog, draft
  button.onclick=()=>{
    leaveComposer()
    if(!dialog){
      dialog=document.createElement('dialog')
      dialog.id='speech'
      dialog.setAttribute('aria-labelledby','speech-title')
      dialog.innerHTML=layout
      document.body.append(dialog)
      draft=new SpeechDraft()
      const get=name=>dialog.querySelector('#speech-'+name)
      const reader=delivery(dialog,get,composer,draft)
      editor(get,draft,reader.start)
      get('edit').onclick=reader.edit
      get('close').onclick=()=>{reader.edit();dialog.close()}
      dialog.oncancel=e=>{
        if(!get('read').hidden){e.preventDefault();reader.stop()}
        else get('check').hidden=true
      }
      document.addEventListener('visibilitychange',()=>{if(document.hidden)reader.stop()})
      window.addEventListener('pagehide',reader.stop)
    }
    dialog.querySelector('#speech-info').textContent=composer.expressive ?
      'For a silent preview, this server prepares up to three lines at a time.' :
      'Your device will read each line. No pitch preview is available.'
    dialog.showModal()
    dialog.scrollTop=0
  }
}

function delivery(dialog,get,composer,draft) {
  const say=get('say'), hands=get('hands'), video=get('video'), graph=get('graph')
  const status=text=>{get('status').textContent=text}
  let deck, camera, index, busy, finished, revision=0, lastAction=-Infinity
  function controls(){
    say.disabled=busy
    hands.disabled=finished
    get('back').disabled=index===0 && !finished
    get('stop').disabled=!busy && !camera
    say.innerHTML=finished ? icon('refresh')+' Start again' : icon('volume',24)+' Say this line'
  }
  function position(){
    const line=draft.lines[index], next=draft.lines[index+1]
    get('position').textContent='Line '+(index+1)+' of '+draft.lines.length
    get('progress').max=draft.lines.length
    get('progress').value=index+1
    get('tone').innerHTML=face(line.tone)+label(line.tone)
    get('current').textContent=line.text
    get('current').classList.toggle('long',line.text.length>90)
    get('next').hidden=!next
    get('next').querySelector('span').textContent=next?.text || ''
    controls()
  }
  function plot(clip,n,playing){
    if(!clip){
      graph.textContent='Device voice · No pitch curve available.'
      return
    }
    clip.analysis??=analyze(clip.buffer.getChannelData(0),clip.buffer.sampleRate,clip.timing)
    draw(graph,[clip],playing ? clip.tone : null)
    graph.querySelector('strong').prepend('Line '+(n+1)+' · ')
  }
  function prepare(message='Ready. You choose when to speak.'){
    const id=revision
    const ready=deck.prepare(draft.lines.slice(index,index+3))
    get('strong').hidden=true
    graph.textContent=ready ? 'Preparing a silent preview…' : 'Device voice · No pitch curve available.'
    const chinese=hasChinese(draft.lines[index].text)
    status(chinese ? chineseVoice() ? 'Chinese uses your device’s voice.' : NO_CHINESE : message)
    ready?.then(clip=>{
      if(id!==revision || busy)return
      if(clip)plot(clip,index,false)
      else graph.textContent=deck.unclear(draft.lines[index]) ? UNCLEAR+' Your device will read it as it is.' : 'No preview available.'
    })
  }
  function release(message=''){
    camera?.abort()
    camera=null
    hands.setAttribute('aria-checked','false')
    video.hidden=get('detail').hidden=true
    get('camera-status').textContent=message
    if(deck)controls()
  }
  function stop(){
    if(!deck)return
    revision++
    busy=false
    deck.stop()
    release()
    get('strong').hidden=true
    graph.textContent=''
    status('Stopped.')
  }
  function edit(){
    stop()
    deck=null
    get('read').hidden=get('edit').hidden=true
    get('write').hidden=false
    get('check').hidden=true
    get('current').textContent=get('next').querySelector('span').textContent=graph.textContent=''
    dialog.scrollTop=0
  }
  function start(){
    stop()
    deck=new SpeechDeck(composer)
    index=0
    busy=finished=false
    lastAction=-Infinity
    get('write').hidden=true
    get('read').hidden=get('edit').hidden=false
    get('strong').hidden=true
    position()
    say.focus({preventScroll:true})
    dialog.scrollTop=0
    prepare()
  }
  async function speak(stronger=false){
    const now=performance.now()
    if(!deck || busy || finished || !dialog.open || document.hidden || now-lastAction<300)return
    lastAction=now
    const id=++revision, line=draft.lines[index]
    busy=true
    controls()
    get('strong').hidden=true
    status('Preparing speech…')
    graph.textContent=''
    let device=false
    try{
      const ok=await deck.say(line,stronger,status,(clips,tone,boosted)=>{
        get('strong').hidden=!boosted
        device=!clips.length
        plot(clips[0],index,!!tone)
      })
      if(!ok || id!==revision)return
      graph.querySelector('.playing')?.classList.remove('playing')
      const prefix=device ? 'Device voice. ' : ''
      if(index+1===draft.lines.length){
        finished=true
        release()
        status(prefix+'Speech complete.')
      }else{
        index++
        position()
        prepare(prefix+'Waiting for you.')
      }
    }catch(error){
      if(id===revision)status(error.message)
    }finally{
      if(id===revision){busy=false;controls()}
    }
  }
  hands.onclick=async ()=>{
    say.focus({preventScroll:true})
    if(camera)return release()
    const controller=camera=new AbortController(), cue=new HandCue()
    const fail=()=>{if(camera===controller)release('Camera unavailable. Use the button instead.')}
    hands.setAttribute('aria-checked','true')
    video.hidden=get('detail').hidden=false
    get('camera-status').textContent='Opening camera…'
    controls()
    deck.unlockHands()
    try{
      await openCamera(video,frame=>{
        if(controller.signal.aborted)return
        const hit=cue.push(frame)
        if(hit && !busy)speak(hit.stronger)
        const note=cue.armed ? 'Ready for a lift.' : 'Lower your hands to reset.'
        if(!controller.signal.aborted && get('camera-status').textContent!==note)get('camera-status').textContent=note
      },fail,controller.signal,{speech:true})
      if(!controller.signal.aborted)get('camera-status').textContent='Ready for a lift.'
    }catch{fail()}
  }
  say.onclick=()=>finished ? start() : speak()
  get('stop').onclick=()=>{stop();say.focus({preventScroll:true})}
  get('back').onclick=()=>{
    stop()
    finished=false
    index=Math.max(0,index-1)
    position()
    say.focus({preventScroll:true})
    prepare()
  }
  document.addEventListener('keydown',event=>{
    if(!deck || !dialog.open || event.altKey || event.ctrlKey || event.metaKey || event.isComposing)return
    if(event.key==='Enter' && event.repeat)event.preventDefault()
    if(event.key===' ' && event.target.closest('button') && event.target!==say)return
    if(!['Escape','ArrowLeft','ArrowRight',' '].includes(event.key))return
    event.preventDefault()
    if(event.repeat)return
    if(event.key==='Escape')stop()
    else if(event.key==='ArrowLeft')get('back').click()
    else speak()
  })
  return {start,edit,stop}
}
