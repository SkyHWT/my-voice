import {icon} from './icons.mjs'

const reading='Reading your signs…'
const slower='Taking the slower route. About 30 seconds.'
const sending='Reading your signs. About 30 seconds.'
const check='Check the words before you speak.'
const unsure='Not sure about this one. Check every word.'
const full='Keep your face and hands in view.'
const cropped='Keep your face and hands in the bright area.'
export const privacy=live=>live ?
  'After you agree, Sign-Speak can see your network address. Until you tap Start signing, we send only a test pattern. Live video goes directly to Sign-Speak from Start signing until Done. If live translation is unavailable, this server forwards your recorded clip to Sign-Speak.' :
  'Your camera picture stays on this device until you finish a sentence. Then this server forwards that clip to Sign-Speak to translate it.'

const unavailable = "Sentence translation isn't available right now. Try one sign at a time, or type."
const empty = 'No words came back. Sit a little closer and try again.'
const tooLarge = 'This clip is over 8 MiB. Try signing a shorter sentence.'
const tooLong = 'Please sign this in shorter parts.'
const common = {'X-My-Voice':'1', 'X-Iris-Consent':'agreed-v1'}
const limit = 20000

// Every public clip we tried had a larger face than this. Once shown, the hint
// needs a few more pixels to go away, so it does not blink.
export function tooFar(faceWidth, actualWidth, shown=false) {
  return Number.isFinite(faceWidth) && faceWidth>0 && Number.isFinite(actualWidth) && actualWidth>0 &&
    faceWidth*actualWidth<(shown ? 80 : 75)
}

export function formatFor(_ua, supported) {
  return ['video/mp4','video/webm'].find(supported)
}

// Real-time translation is optional. Without the live module every sentence is
// recorded on the device and sent as one clip.
export function mountSentence(root, {mode, camera, insert, undo, lines, live=null}) {
  const panel=document.createElement('div')
  panel.className='sentence-panel'
  panel.innerHTML=`
    <div class="sentence-modes" role="group" aria-label="Sign input mode">
      <button id="one-sign" aria-pressed="true">${icon('hand',23)}<span>One sign at a time<small>On your device</small></span></button>
      <button id="whole" aria-pressed="false">${icon('chat',23)}<span>Whole sentence<small>Sign-Speak IRIS</small></span></button>
    </div>
    <section class="sentence-body" aria-label="Whole sentence" hidden>
      <div id="agreement" hidden>
        <h2>Before you sign</h2>
        <p>${privacy(live)}</p>
        <p>Sign-Speak may keep your video and use it to improve their AI. Only film people who agreed. Not for medical, emergency or police use.</p>
        <p>By continuing, you agree to Sign-Speak’s <a target="_blank" rel="noopener noreferrer" href="https://develop.sign-speak.com/eula">End User License Agreement</a> and <a target="_blank" rel="noopener noreferrer" href="https://develop.sign-speak.com/privacy">Privacy Policy</a>.</p>
        <button class="sentence-action" id="agree">Agree and continue ${icon('arrow')}</button>
        <button class="lite" id="decline">Keep it on my device</button>
      </div>
      <div class="sentence-view" hidden>
        <div class="sentence-picture">
          <video autoplay muted playsinline aria-label="Your camera preview"></video>
          <div id="live-area" aria-hidden="true" hidden></div>
        </div>
        <div id="live-status" role="status" hidden></div>
        <div id="record-meter" hidden><i></i>Recording <time></time></div>
      </div>
      <div class="sentence-feedback">
        <div class="sentence-mark" aria-hidden="true"></div>
        <p id="sentence-status" role="status" aria-live="polite"></p>
      </div>
      <p id="sentence-tip" class="fine"></p>
      <p id="distance-hint" role="status" hidden>Move a little closer.</p>
      <div class="sentence-tools">
        <button class="sentence-action" id="start-signing" hidden>${icon('cam')} Start signing</button>
        <button class="sentence-action" id="done-signing" hidden>${icon('check')} Done</button>
        <button class="plain" id="cancel-sentence" hidden>Cancel</button>
        <button class="sentence-action" id="next-sentence" hidden>${icon('plus')} Next sentence</button>
        <button class="plain" id="sentence-undo" hidden>${icon('back')} Undo</button>
        <button class="plain" id="try-again" hidden>${icon('refresh')} Try again</button>
      </div>
      <button class="lite" id="sentence-lines" hidden>${icon('bookmark')} Write your lines first</button>
    </section>
    <p class="privacy" id="sentence-privacy" hidden>${icon('cam')} ${live ? 'Video goes to Sign-Speak after Start signing.' : 'Your clip goes to Sign-Speak when you finish.'}</p>`
  root.prepend(panel)
  const q=s=>panel.querySelector(s)
  const show=(s,yes)=>{q(s).hidden=!yes}
  const video=q('video')
  const picture=q('.sentence-picture'), bright=q('#live-area')
  let consent='', number=0, state='local', current, canUndo=false, session
  let aimed=null, area=null, drawn=''

  // Live video sends only the bright area. It follows the face in calm steps
  // while you get ready, then holds still for the whole sentence. A recorded
  // clip keeps the full picture.
  function aim() {
    const {videoWidth:width,videoHeight:height}=video, face=current?.face
    if(!width || !height)return null
    const streaming=session?.stage==='ready'
    const turned=area?.sourceWidth!==width || area.sourceHeight!==height
    if(turned)picture.style.setProperty('--ratio',width/height)
    if(turned || state!=='recording') {
      if(face && (turned || !aimed || Math.abs(face.x-aimed.x)>.04 || Math.abs(face.y-aimed.y)>.04))aimed=face
      area=live ? live.fitFrame(width,height,aimed) : {sourceWidth:width,sourceHeight:height,x:0,y:0,width,height,scale:1}
    }
    const cut=streaming && (area.width<width || area.height<height)
    // The preview is mirrored. Mirror the area with it.
    const box=cut ? [1-(area.x+area.width)/width,area.y/height,area.width/width,area.height/height].map(v=>v*100+'%') : []
    if(drawn!==String(box)) {
      drawn=String(box)
      show('#live-area',cut)
      if(cut)[bright.style.left,bright.style.top,bright.style.width,bright.style.height]=box
    }
    if(state==='ready') {
      const say=cut ? cropped : full
      if(q('#sentence-status').textContent!==say)q('#sentence-status').textContent=say
      const hint=q('#distance-hint'), far=tooFar(face?.width,width*(streaming ? area.scale : 1),!hint.hidden)
      if(hint.hidden===far)hint.hidden=!far
    }
    return area
  }
  video.addEventListener('resize',aim)

  function connection(stage) {
    panel.dataset.live=stage
    const messages={connecting:'Connecting…',warming:'Warming up…',ready:'Live ready',unavailable:'Recorded clip'}
    q('#live-status').textContent=messages[stage] || ''
    aim()
    if(state==='ready'){
      q('#sentence-tip').textContent=stage==='ready' || !live ? 'Up to 20 seconds. Lower your hands to finish.' :
        stage==='unavailable' ? 'Live video unavailable. A recorded clip will be sent instead.' :
        'Wait for live video or start now to use the slower route.'
    }
  }
  function disconnect() {
    session?.close()
    session=null
    connection('off')
  }

  function display(next,message='',tip='') {
    state=panel.dataset.state=next
    const active=state!=='local', camera=['opening','ready','recording'].includes(state)
    root.classList.toggle('sentence-mode',active)
    q('#one-sign').setAttribute('aria-pressed',!active)
    q('#whole').setAttribute('aria-pressed',active)
    show('.sentence-body',active)
    show('#agreement',state==='consent')
    show('#sentence-privacy',active && state!=='consent')
    show('.sentence-view',camera)
    show('video',camera)
    show('#record-meter',state==='recording')
    show('#live-status',live && state==='ready')
    show('#distance-hint',false)
    show('#next-sentence',state==='result')
    panel.classList.toggle('uncertain',state==='result' && message===unsure)
    show('#start-signing',state==='ready')
    show('#done-signing',state==='recording')
    show('#cancel-sentence',['opening','recording','waiting','saving'].includes(state))
    show('#try-again',['result','error','stopped'].includes(state))
    show('#sentence-undo',canUndo && state==='result')
    // Offer this only while the camera is off.
    show('#sentence-lines',['consent','error','stopped'].includes(state))
    const mark={waiting:'clock',result:message===unsure?'info':'check',error:'info',opening:'cam',stopped:'camOff'}[state]
    q('.sentence-mark').innerHTML=mark ? icon(mark,26) : ''
    q('#sentence-status').textContent=message
    q('#sentence-tip').textContent=tip
    if(state==='ready')connection(session?.stage || (live ? 'unavailable' : 'off'))
  }

  function release(take) {
    clearInterval(take.tick)
    clearTimeout(take.timer)
    clearTimeout(take.pause)
    take.camera.abort()
  }

  function discard() {
    const take=current
    current=null
    if (!take) return
    if(take.recorder?.state==='recording') take.recorder.stop()
    release(take)
    if(take.upload) {
      // Explicit cancel also works behind a buffering reverse proxy.
      fetch('/api/iris/cancel',{method:'POST',headers:take.upload,keepalive:true}).catch(()=>{})
    }
    take.request.abort()
  }
  function local() {
    if(state==='local') return
    discard()
    disconnect()
    aimed=null
    display('local')
    mode(false)
  }
  function stop(message='Recording canceled.') {
    discard()
    disconnect()
    display('stopped',message)
  }
  function fail(take, message=unavailable) {
    if(current!==take)return
    discard()
    disconnect()
    display('error',message)
  }

  async function open(retake=false) {
    discard()
    const take=current={retake,camera:new AbortController(),request:new AbortController()}
    display('opening','Opening camera…')
    try {
      if(!consent) {
        const response=await fetch('/api/iris/consent',{method:'POST',headers:common,signal:take.request.signal})
        const data=await response.json()
        if(current!==take)return
        if(!response.ok || !data.session)throw Error()
        consent=data.session
      }
      take.mime=formatFor(navigator.userAgent, type=>MediaRecorder.isTypeSupported(type))
      if(!take.mime)throw Error()
      if(live && (!session || session.closed)) {
        connection('connecting')
        session=new live.LiveSession({...common,'X-Iris-Session':consent},connection)
      }
      take.session=session
      await camera(video,frame=>{
        if(current!==take)return
        take.face=frame.face
        if(state==='opening' || state==='ready')aim()
        if(state!=='recording')return
        if(frame.tone)take.tone=frame.tone
        if(frame.hands) {
          take.seen=true
          clearTimeout(take.pause)
          take.pause=null
        } else if(take.seen && !take.pause) take.pause=setTimeout(()=>done(take),1500)
      },error=>fail(take,error?.name==='CameraChanged' ? error.message : undefined),take.camera.signal,{sentence:true})
      if(current!==take)return
      display('ready',full)
    } catch(error) {fail(take,['GraphicsError','CameraChanged'].includes(error?.name) ? error.message : undefined)}
  }

  function start() {
    const take=current
    if(!take || state!=='ready' || !consent)return
    try {
      const tracks=video.srcObject.getVideoTracks()
      if(tracks.length!==1 || tracks[0].readyState!=='live')throw Error()
      const stream=new MediaStream(tracks)
      // Use the original video track without the preview mirror or live canvas.
      const recorder=take.recorder=new MediaRecorder(stream,{mimeType:take.mime,videoBitsPerSecond:2500000})
      const parts=[]
      recorder.ondataavailable=e=>{if(current===take && e.data.size)parts.push(e.data)}
      recorder.onerror=()=>fail(take)
      recorder.onstop=()=>{
        if(current!==take)return
        if(state!=='saving')return fail(take)
        release(take)
        recorder.ondataavailable=recorder.onstop=recorder.onerror=null
        const blob=new Blob(parts,{type:take.mime})
        parts.length=0
        translate(take,blob)
      }
      recorder.start()
      take.begin=performance.now()
      take.answer=take.session?.start(video,aim)
      const update=()=>{
        const elapsed=Math.min(20,Math.floor((performance.now()-take.begin)/1000))
        q('time').textContent='0:'+String(elapsed).padStart(2,'0')+' / 0:20'
      }
      update()
      take.tick=setInterval(update,200)
      take.timer=setTimeout(()=>done(take),limit)
      display('recording',reading,'Lower your hands for 1.5 seconds or tap Done.')
    } catch {fail(take)}
  }
  function done(take) {
    if(take!==current || state!=='recording')return
    take.ms=Math.min(limit,performance.now()-take.begin)
    take.session?.stop()
    display('saving',reading)
    try {take.recorder.stop()} catch {fail(take)}
  }

  async function translate(take,body) {
    display('waiting',live ? reading : sending,'You can keep editing your words.')
    const final=await take.answer
    if(current!==take)return
    if(final)return finish(take,final)
    // Only this path submits a clip. Cancel, a late final or an older take
    // cannot re-enter it, even when several peer failure events fire together.
    if(!take.seen)return stop(live ? 'No hands detected. No backup clip sent.' : 'No hands detected. Nothing was sent.')
    if(take.ms<500)return stop('Sign for at least half a second.')
    if(!body.size)return fail(take)
    if(body.size>8*1024*1024)return fail(take,tooLarge)
    if(live)display('waiting',slower,'You can keep editing your words.')
    take.upload={...common,'X-Iris-Session':consent,'X-Iris-Clip':String(++number)}
    if(take.session?.id)take.upload['X-Iris-Live']=take.session.id
    take.timer=setTimeout(()=>fail(take),77000)
    try {
      const response=await fetch('/api/iris',{method:'POST',signal:take.request.signal,body,
        headers:{...take.upload,'Content-Type':take.mime,'X-Iris-Seconds':(take.ms/1000).toFixed(3)}})
      const data=response.status===413 ? null : await response.json()
      if(current!==take)return
      take.upload=null
      clearTimeout(take.timer)
      if(response.status===413)return fail(take,tooLarge)
      if(response.status===403)consent=''
      if(!response.ok || typeof data.text!=='string') {
        // These two carry a reason worth showing. Every message is the server's own.
        return fail(take,[422,429].includes(response.status) && data.error || unavailable)
      }
      if(!data.text.trim())return fail(take,empty)
      finish(take,data)
    } catch {fail(take)}
  }

  function finish(take,{text,confidence}) {
    if(text.length>240)return fail(take,tooLong)
    const placed=insert(text,take.tone,take.retake)
    if(!placed)return fail(take,'Make room in your message or sign a shorter sentence.')
    current=null
    const caution=Number.isFinite(confidence) && confidence<.9
    display('result',caution?unsure:check,placed.lines ? 'Your sentence is in the editor. One of your lines looks close.' : 'Your sentence is in the editor.')
  }

  q('#one-sign').onclick=q('#decline').onclick=local
  q('#whole').onclick=()=>{
    if(state!=='local')return
    mode(true)
    if(consent)open()
    else display('consent')
  }
  q('#agree').onclick=()=>{if(state==='consent')open()}
  q('#start-signing').onclick=start
  q('#done-signing').onclick=()=>done(current)
  q('#cancel-sentence').onclick=()=>stop(state==='waiting'?'Translation canceled. Your words are unchanged.':undefined)
  q('#next-sentence').onclick=()=>{if(state==='result')open()}
  q('#try-again').onclick=()=>{if(consent)open(state==='result');else display('consent')}
  q('#sentence-lines').onclick=()=>lines()
  q('#sentence-undo').onclick=()=>{
    undo()
    if(!canUndo) display('stopped','Sentence removed.')
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden && (current || session))local()})
  window.addEventListener('pagehide',()=>{consent='';local()})
  connection('off')
  display('local')
  return {local, updateUndo(available) {
    canUndo=available
    show('#sentence-undo',available && state==='result')
  }}
}
