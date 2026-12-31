// IDs are origin-specific and may rotate. Hold the choice in this page only.
// Never persist an ID or send it (or a camera label) to a backend.
const isGoPro=device=>/\bgopro\b/i.test(device?.label||'')
export function cameraRequest(deviceId='',goPro=false){
  return {audio:false,video:{
    ...(deviceId?{deviceId:{exact:deviceId}}:{facingMode:'user'}),
    width:{ideal:goPro?1280:960},height:{ideal:720},frameRate:{ideal:30}
  }}
}

export function cameraChoices(devices){
  const seen=new Set(),choices=[]
  for(const d of devices){
    if(d.kind!=='videoinput'||!d.deviceId||seen.has(d.deviceId))continue
    seen.add(d.deviceId)
    choices.push({id:d.deviceId,label:d.label?.trim()||'Camera '+(choices.length+1)})
  }
  return choices
}

// The settings dialog can be opened before permission. Only a separate,
// deliberate Start camera action may call getUserMedia.
export function createCameraSource(onChange){
  let selected=null,opened=false,refresh,unbind
  let automatic=true
  // In Auto, follow the one GoPro in the list. When it has gone, return to the
  // browser's usual camera. A camera picked by hand is never replaced.
  function settle(list){
    if(!automatic || !list.length)return
    const matches=list.filter(isGoPro)
    if(matches.length===1)selected=matches[0]
    else if(selected && !list.some(d=>d.id===selected.id))selected=null
  }
  function request(format,signal){
    if(!navigator.mediaDevices.enumerateDevices || !automatic) return acquire(format)
    return preferGoPro(format,signal)
  }
  async function preferGoPro(format,signal){
    const check=()=>{
      if(signal?.aborted) throw new DOMException('Camera closed.','AbortError')
    }
    async function find(){
      let devices=[]
      try{devices=await navigator.mediaDevices.enumerateDevices()}catch{}
      check()
      settle(cameraChoices(devices))
      return devices.some(d=>d.kind==='videoinput' && d.label)
    }
    const labels=await find()
    check()
    const wasSelected=!!selected
    const media=await acquire(format)
    if(labels || wasSelected || signal?.aborted) return media
    // Before the first grant the browser can hide labels. Release the
    // temporary stream before opening a newly visible GoPro.
    try{
      await find()
      check()
    }catch(error){
      media.getTracks().forEach(t=>t.stop())
      throw error
    }
    if(!selected || media.getVideoTracks()[0]?.getSettings?.().deviceId===selected.id) return media
    media.getTracks().forEach(t=>t.stop())
    return acquire(format)
  }
  function acquire(format){
    const id=selected?.id
    const constraints=cameraRequest(id,isGoPro(selected))
    if(format && !id) constraints.video=format
    if(format && id && !isGoPro(selected)){
      const {facingMode,...rest}=format
      constraints.video={...rest,deviceId:{exact:id}}
    }
    return navigator.mediaDevices.getUserMedia(constraints).then(media=>{
      try{
        if(id){
          const track=media.getVideoTracks()[0]
          if(!track || track.readyState==='ended' || track.getSettings?.().deviceId!==id)
            throw new DOMException('Requested camera unavailable','OverconstrainedError')
        }
      }catch(e){
        media.getTracks().forEach(t=>t.stop())
        throw e
      }
      opened=true
      refresh?.()
      return media
    })
  }
  function bind(select,note,quick,reload){
    unbind?.()
    const devices=navigator.mediaDevices
    const dialog=select.closest('dialog')
    let revision=0,changed=false,options=[]
    function paint(list,message,loading=false){
      options=[null,...list]
      if(selected&&!list.some(d=>d.id===selected.id)){
        options.push(loading?selected:{...selected,label:selected.label+' (unavailable)'})
        if(!loading)message='Reconnect this camera or choose another source.'
      }
      select.replaceChildren(...options.map((d,i)=>new Option(d?.label||'Auto · prefer GoPro',String(i))))
      select.selectedIndex=options.findIndex(d=>d?.id===selected?.id)
      select.disabled=loading||options.length===1
      note.textContent=message||(changed?'Open the camera again when ready. Your draft stays here.':
        'Choosing a camera stops capture. Start it when ready.')
    }
    async function update(pickGoPro=false){
      if(!select.isConnected)return cleanup()
      const ticket=++revision
      if(!devices?.enumerateDevices){
        paint([],'Camera selection needs a supported browser on HTTPS or localhost.')
        return
      }
      let permission
      try{permission=(await navigator.permissions?.query({name:'camera'}))?.state}catch{}
      if(ticket!==revision||!select.isConnected)return
      if(permission==='denied'||(!opened&&permission!=='granted')){
        paint([],permission==='denied'?'Camera access is blocked in this browser.':
          'Choose Copy a sign → Open camera and allow access first.')
        return
      }
      let list
      try{list=cameraChoices(await devices.enumerateDevices())}catch{}
      if(ticket!==revision||!select.isConnected)return
      if(selected && list && !list.some(d=>d.id===selected.id))settle(list)
      paint(list||[],list?.length?'':'No other camera is visible. Check device permissions.')
      if(pickGoPro!==true||!list)return
      const matches=list.filter(isGoPro)
      if(!matches.length){
        note.textContent='GoPro not listed. Connect USB, open GoPro Webcam, then refresh cameras.'
      }else if(matches.length>1){
        note.textContent='Multiple GoPro devices found. Choose one from Camera source.'
      }else{
        select.selectedIndex=options.indexOf(matches[0])
        select.onchange()
        note.textContent='GoPro Webcam selected. Close Show Preview, then press Open camera in Copy a sign or Teach it your own.'
      }
    }
    if(quick)quick.onclick=()=>update(true)
    if(reload)reload.onclick=()=>update()
    select.onchange=()=>{
      const next=options[select.selectedIndex]
      if(next===undefined)return
      automatic=!next
      if(selected?.id===next?.id)return
      selected=next
      changed=true
      onChange()
      note.textContent='Open the camera again when ready. Your draft stays here.'
    }
    function cleanup(){
      ++revision
      devices?.removeEventListener?.('devicechange',update)
      dialog?.removeEventListener('close',cleanup)
      select.onchange=null
      if(quick)quick.onclick=null
      if(reload)reload.onclick=null
      refresh=unbind=null
    }
    unbind=cleanup;refresh=update
    dialog?.addEventListener('close',cleanup)
    devices?.addEventListener?.('devicechange',update)
    paint([],'Checking available cameras…',true)
    update()
  }
  return {request,bind,get goPro(){return isGoPro(selected)},get selected(){return !!selected}}
}

// A track can end while the user is still typing. Never open another track
// automatically. Also handle a browser changing the active camera in place.
export function watchCamera(track,devices,disconnect){
  const id=track.getSettings?.().deviceId
  let watching=true,muteTimer
  const clearMute=()=>clearTimeout(muteTimer)
  function muted(){
    clearMute()
    // Rotating a phone can briefly interrupt video. Fail closed if the feed
    // stays muted, as some drivers don't send an ended event on USB removal.
    muteTimer=setTimeout(()=>{if(track.muted)lost()},3000)
  }
  function stop(){
    watching=false
    clearMute()
    track.removeEventListener('mute',muted)
    track.removeEventListener('unmute',clearMute)
    track.removeEventListener('ended',lost)
    devices.removeEventListener?.('devicechange',verify)
  }
  function lost(){
    if(!watching)return
    stop()
    disconnect()
  }
  function verify(){
    if(track.readyState==='ended'||(id&&track.getSettings().deviceId!==id))lost()
  }
  track.addEventListener('mute',muted)
  track.addEventListener('unmute',clearMute)
  track.addEventListener('ended',lost)
  if(track.muted)muted()
  devices.addEventListener?.('devicechange',verify)
  return stop
}

const changes = new EventTarget()
export const cameraSource = createCameraSource(() => changes.dispatchEvent(new Event('change')))
export function onSourceChange(handler) {
  changes.addEventListener('change',handler)
  return () => changes.removeEventListener('change',handler)
}
