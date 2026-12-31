// Local acceptance fixture. The peer really decodes the other page's video.
const pause = ms => new Promise(resolve => setTimeout(resolve,ms))
const video = document.querySelector('video')
const probe = document.createElement('canvas')
probe.width = 96
probe.height = 72
const pixels = probe.getContext('2d',{willReadFrequently:true})
let current

function marker(r,g,b) {
  return r>160 && g<70 && b>145
}

// A cyan corner alone cannot prove the camera is hidden. Each bar should
// have matching colours at the top and bottom, across the entire picture.
function stripes() {
  let matches=0
  for(let x=5;x<probe.width;x+=8){
    const top=pixels.getImageData(x,10,1,1).data
    const bottom=pixels.getImageData(x,61,1,1).data
    if(top.every((v,i)=>Math.abs(v-bottom[i])<40))matches++
  }
  return matches>=10
}

function sample(call) {
  // Closing the receiver itself can clear the video element to black and
  // trigger one last callback after the remote track has already ended.
  if (call!==current || call.closed || call.pc.connectionState==='closed') return
  pixels.drawImage(video,0,0,probe.width,probe.height)
  // The test bars have a cyan patch at top left. Every synthetic camera shape
  // keeps a face at the centre and a magenta disc above and beside it.
  const [r,g,b]=pixels.getImageData(3,3,1,1).data
  const [fr,fg,fb]=pixels.getImageData(48,36,1,1).data
  const face=fr>195 && fg>105 && fg<190 && fb>60 && fb<155
  const pattern=r<55 && g>180 && b>190 && stripes()
  const camera=face && [[16,18],[9,18],[34,12],[24,18]].some(([x,y])=>
    marker(...pixels.getImageData(x,y,1,1).data))
  const kind=pattern?'pattern':camera?'camera':'other'
  if(camera)call.sizes.add(video.videoWidth+'x'+video.videoHeight)
  const last=call.frames.at(-1)
  if (last?.kind===kind) last.count++
  else if(kind==='other')call.frames.push({kind,count:1,corner:[r,g,b],centre:[fr,fg,fb],
    track:video.srcObject.getVideoTracks()[0].readyState,state:call.pc.connectionState})
  else call.frames.push({kind,count:1})
  video.requestVideoFrameCallback(()=>sample(call))
}

// Measure the *decoded* content independently of the sender's fitFrame().
// The synthetic camera fills its whole image with nonblack pixels. Its round
// marker should remain round and land where the chosen part of the image puts it.
window.measureFrame=()=>{
  const canvas=document.createElement('canvas')
  const w=canvas.width=video.videoWidth, h=canvas.height=video.videoHeight
  const context=canvas.getContext('2d')
  context.drawImage(video,0,0)
  const data=context.getImageData(0,0,w,h).data
  let left=w,right=-1,top=h,bottom=-1
  let x0=w,x1=-1,y0=h,y1=-1
  for(let y=0,i=0;y<h;y++){
    for(let x=0;x<w;x++,i+=4){
      const r=data[i],g=data[i+1],b=data[i+2]
      if(Math.max(r,g,b)<45)continue
      left=Math.min(left,x); right=Math.max(right,x)
      top=Math.min(top,y); bottom=Math.max(bottom,y)
      if(!marker(r,g,b))continue
      x0=Math.min(x0,x); x1=Math.max(x1,x)
      y0=Math.min(y0,y); y1=Math.max(y1,y)
    }
  }
  return {content:[left,top,right-left+1,bottom-top+1],
          disc:[(x0+x1+1)/2,(y0+y1+1)/2,x1-x0+1,y1-y0+1]}
}

function openChannel(call, channel) {
  const ids=new Set()
  let sentence=0, signing=false
  const {scenario}=call
  const emit=(type,extra={})=>{
    if(channel.readyState!=='open')return
    call.sent.push(type)
    channel.send(JSON.stringify({type,event_id:crypto.randomUUID(),...extra}))
  }
  const begin=()=>{
    if(call.sent.length)return
    call.label=channel.label
    emit('session.created')
    emit('session.waiting',{queue_position:1})
    if(scenario!=='queue')setTimeout(()=>emit('session.admitted',{session:{status:'active'}}),120)
  }
  channel.onopen=begin
  if(channel.readyState==='open')begin()
  channel.onmessage=async e=>{
    const {type,event_id}=JSON.parse(e.data)
    if(!event_id || ids.has(event_id) || (type==='slr.start')===signing)call.invalid=true
    ids.add(event_id)
    call.received.push(type)
    if(type==='slr.start'){
      sentence++
      signing=true
      const item_id='item_'+sentence
      emit('slr.started',{item_id,client_event_id:event_id})
      emit('slr.transcript.delta',{item_id,text:'DO NOT SHOW INTERIM'})
      if(scenario==='disconnect')setTimeout(()=>call.pc.close(),250)
      if(scenario==='fatal')setTimeout(()=>emit('error',{fatal:true,error:{code:'session_expired'}}),250)
    }else if(type==='slr.stop'){
      signing=false
      const item_id='item_'+sentence
      emit('slr.stopped',{item_id,client_event_id:event_id})
      if(scenario==='timeout' || scenario==='fatal')return
      await pause(scenario==='empty'?150:1250)
      const text=scenario==='empty'?'   ':sentence===1?'I can meet you at noon.':'Let’s take the train.'
      emit('slr.transcript.done',{item_id,text,confidence:sentence===1?.90:.83,segments:[]})
      emit('usage.update',{usage:{input_seconds:sentence*1.1}})
    }else call.invalid=true
  }
}

window.answer=async (sdp,scenario)=>{
  current?.pc.close()
  const pc=new RTCPeerConnection({iceServers:[]})
  const call=current={pc,scenario,frames:[],sizes:new Set(),sent:[],received:[],invalid:false}
  pc.ondatachannel=e=>openChannel(call,e.channel)
  pc.ontrack=({track})=>{
    if(track.kind!=='video')return
    video.srcObject=new MediaStream([track])
    video.play()
    video.requestVideoFrameCallback(()=>sample(call))
  }
  await pc.setRemoteDescription({type:'offer',sdp})
  await pc.setLocalDescription(await pc.createAnswer())
  for(let i=0;i<100 && pc.iceGatheringState!=='complete';i++)await pause(15)
  return pc.localDescription.sdp
}

window.hangup=()=>{
  if(!current)return
  current.closed=true
  current.pc.close()
}

window.observation=()=>{
  const {frames,received,sent,label,pc,invalid,sizes}=current||{}
  return {frames,received,sent,label,invalid,sizes:[...sizes],state:pc?.connectionState,
          width:video.videoWidth,height:video.videoHeight}
}

// Snapshot real decoded frames at three checkpoints into one evidence image.
const film=document.createElement('canvas')
film.width=1440
film.height=412
const draw=film.getContext('2d')
draw.fillStyle='#f9f7f2'
draw.fillRect(0,0,film.width,film.height)
window.captureFrame=index=>{
  const x=index*480
  draw.drawImage(video,x+12,12,456,342)
  draw.fillStyle='#25231f'
  draw.font='600 20px system-ui'
  draw.fillText(['Before Start','While signing','After Done'][index],x+14,390)
  return index===2?film.toDataURL('image/png').split(',')[1]:null
}
