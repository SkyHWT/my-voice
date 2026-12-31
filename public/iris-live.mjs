// This module is loaded only when the host enables whole-sentence signing.
// Signaling stays on our origin. Only the peer connection carries live video.
const base='/api/iris/live'
export const LIVE_SIZE=Object.freeze({width:960,height:720})
const {width,height}=LIVE_SIZE
const warmup=5000, finalWait=10000, lifetime=120000

// Send the signer, not the walls. A wide or tall picture is cut to 4:3 or 3:4
// around the face, which then keeps more pixels than it would beside black
// bars. The preview, the distance hint and the sent picture share this area.
export function fitFrame(sourceWidth,sourceHeight,face) {
  if(!(sourceWidth>0 && sourceHeight>0))return null
  // A 5:4 landscape camera needs a vertical cut. Its portrait counterpart
  // needs a horizontal one. Keep square sources square.
  const ratio=sourceWidth===sourceHeight ? 1 : sourceWidth>sourceHeight ? width/height : height/width
  const w=Math.min(sourceWidth,sourceHeight*ratio), h=Math.min(sourceHeight,sourceWidth/ratio)
  const within=(at,room)=>Math.max(0,Math.min(room,Math.round(at)))
  // Leave room above the head for hands. Without a face, keep the middle.
  const x=within(face ? face.x*sourceWidth-w/2 : (sourceWidth-w)/2,sourceWidth-w)
  const y=within(face ? face.y*sourceHeight-h*.3 : (sourceHeight-h)/2,sourceHeight-h)
  const scale=Math.min(width/w,height/h)
  return {sourceWidth,sourceHeight,x,y,width:w,height:h,scale}
}

export function startBitrate(sdp) {
  // Leave audio, retransmission and repair payloads unchanged. Some video
  // codecs advertise no fmtp line at all. Add one for those payloads.
  return sdp.split(/(?=^m=)/m).map(section=>{
    if(!section.startsWith('m=video '))return section
    const lines=section.split(/\r?\n/)
    const setting='x-google-start-bitrate=2000'
    for(let i=0;i<lines.length;i++){
      const match=lines[i].match(/^a=rtpmap:(\d+) (?:VP8|VP9|H264|AV1)\/90000/i)
      if(!match)continue
      const prefix='a=fmtp:'+match[1]+' '
      const index=lines.findIndex(line=>line.startsWith(prefix))
      if(index<0)lines.splice(++i,0,prefix+setting)
      else {
        const other=lines[index].slice(prefix.length).split(';')
          .filter(field=>field && !/^\s*x-google-start-bitrate=/i.test(field))
        lines[index]=prefix+[...other,setting].join(';')
      }
    }
    return lines.join('\r\n')
  }).join('')
}

function gather(pc) {
  return new Promise(resolve=>{
    function done() {
      clearTimeout(timer)
      pc.removeEventListener('icegatheringstatechange',check)
      resolve()
    }
    function check(){if(pc.iceGatheringState==='complete')done()}
    const timer=setTimeout(done,1500)
    pc.addEventListener('icegatheringstatechange',check)
    check()
  })
}

function canvasSource(draw) {
  const canvas=document.createElement('canvas')
  canvas.width=width
  canvas.height=height
  const context=canvas.getContext('2d',{alpha:false})
  let tick
  function paint(now) {
    draw(context,now)
    tick=requestAnimationFrame(paint)
  }
  const track=canvas.captureStream(30).getVideoTracks()[0]
  track.contentHint='motion'
  paint(0)
  return {track,stop(){cancelAnimationFrame(tick);track.stop()}}
}

// Independent canvas: the warm-up source has no access to the preview.
function patternSource() {
  return canvasSource((ctx,now)=>{
    for(let i=0;i*80<width+80;i++){
      ctx.fillStyle='hsl('+((i*47+now*.1)%360)+' 95% 50%)'
      ctx.fillRect(i*80+Math.floor(now*.17)%80-80,0,80,height)
    }
    ctx.fillStyle='#00e0ff'
    ctx.fillRect(0,0,80,80)
  })
}

function cameraSource(video,area) {
  // Keep this track separate from the native recording, even for matching
  // dimensions. A phone can rotate mid-sentence. Done stops only this canvas.
  return canvasSource(ctx=>{
    const part=area()
    if(!part)return
    const w=part.width*part.scale, h=part.height*part.scale
    ctx.fillStyle='#000'
    ctx.fillRect(0,0,width,height)
    ctx.drawImage(video,part.x,part.y,part.width,part.height,(width-w)/2,(height-h)/2,w,h)
  })
}

export class LiveSession {
  stage='connecting'
  id=''
  seq=0
  total=0
  usage=0
  seen=new Set()
  offer=new AbortController()

  constructor(headers,notify) {
    this.headers=headers
    this.notify=notify
    this.expires=setTimeout(()=>this.close(),lifetime)
    this.connect().catch(()=>this.close())
  }

  phase(stage) {
    this.stage=stage
    this.notify(stage)
  }

  async connect() {
    if(!globalThis.RTCPeerConnection)throw Error()
    // If the user leaves while minting, collect the local id and end it.
    const response=await fetch(base,{method:'POST',headers:this.headers,
      mode:'same-origin',redirect:'error',signal:AbortSignal.timeout?.(10000)})
    if(!response.ok)throw Error()
    const {id,ice_servers}=await response.json()
    if(!id)throw Error()
    this.id=id
    this.headers={...this.headers,'X-Iris-Live':id}
    if(this.closed) {
      this.report(true)
      return
    }
    this.heartbeat=setInterval(()=>this.report(),5000)
    const pc=this.pc=new RTCPeerConnection({iceServers:ice_servers})
    const events=this.events=pc.createDataChannel('sign-speak-events')
    events.onmessage=event=>{
      if(this.closed)return
      try {this.receive(JSON.parse(event.data))} catch {this.close()}
    }
    events.onclose=events.onerror=()=>this.close()
    pc.onconnectionstatechange=()=>{
      if(['disconnected','failed','closed'].includes(pc.connectionState))this.close()
    }
    pc.addTransceiver('audio') // Empty audio section, no microphone track.
    this.pattern=patternSource()
    const sender=this.sender=pc.addTrack(this.pattern.track)
    await pc.setLocalDescription(await pc.createOffer())
    await gather(pc)
    if(this.closed)return
    const answer=await fetch(base+'/offer',{method:'POST',signal:this.offer.signal,
      mode:'same-origin',redirect:'error',headers:{...this.headers,'Content-Type':'application/sdp'},
      body:pc.localDescription.sdp})
    if(!answer.ok)throw Error()
    await pc.setRemoteDescription({type:'answer',sdp:startBitrate(await answer.text())})
    const params=sender.getParameters()
    params.degradationPreference='maintain-resolution'
    for(const encoding of params.encodings)encoding.maxBitrate=3500000
    await sender.setParameters(params)
  }

  receive(message) {
    switch(message.type){
      case 'session.admitted':
        if(this.stage!=='connecting')return
        this.phase('warming')
        this.warm=setTimeout(()=>this.phase('ready'),warmup)
        break
      case 'usage.update': {
        const seconds=message.usage?.input_seconds
        if(Number.isFinite(seconds))this.usage=Math.max(this.usage,seconds)
        this.report()
        break
      }
      case 'session.ended':
      case 'error':
        this.close()
        break
      case 'slr.started':
      case 'slr.transcript.delta':
        // Remember only the item id. Never render or retain a partial guess.
        if(this.turn && message.item_id && !this.seen.has(message.item_id))
          this.turn.item??=message.item_id
        break
      case 'slr.transcript.done': {
        const turn=this.turn
        if(!turn?.stopped || this.seen.has(message.item_id))return
        if(turn.item && message.item_id && turn.item!==message.item_id)return
        if(message.item_id)this.seen.add(message.item_id)
        const text=typeof message.text==='string' ?
          message.text.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu,c=>/\s/u.test(c)?' ':'').replace(/\s+/gu,' ').trim() : ''
        if(!text)return this.close()
        this.resolve({text,confidence:message.confidence})
        break
      }
    }
  }

  async report(end=false) {
    if(!this.id)return
    const current=this.signing==null ? 0 : (performance.now()-this.signing)/1000
    const seconds=Math.max(this.total+current,this.usage)
    const headers={...this.headers,'X-Iris-Seconds':seconds.toFixed(3),
      'X-Iris-Signing':this.signing!=null ? '1':'0','X-Iris-Seq':String(++this.seq)}
    try {
      const response=await fetch(base+(end?'/end':'/pulse'),{method:'POST',headers,
        mode:'same-origin',redirect:'error',keepalive:end})
      if(!response.ok && !end)this.close()
    } catch {if(!end)this.close()}
  }

  send(type) {
    this.events.send(JSON.stringify({type,event_id:crypto.randomUUID()}))
  }

  // Each turn resolves once. Null means the recorder must supply this sentence.
  start(video,area) {
    if(this.stage!=='ready' || this.events?.readyState!=='open' || this.turn) {
      this.close()
      return null
    }
    const turn=this.turn={}
    const result=new Promise(resolve=>{turn.finish=resolve})
    try {
      this.camera=cameraSource(video,area)
      this.sender.replaceTrack(this.camera.track).then(()=>{
        if(this.turn!==turn || turn.stopped)return
        this.send('slr.start')
        this.signing=performance.now()
        this.report()
      }).catch(()=>this.close())
    } catch {this.close()}
    return result
  }

  stop() {
    if(!this.turn || this.turn.stopped)return
    if(this.signing==null)return this.close()
    this.turn.stopped=true
    this.timer=setTimeout(()=>this.close(),finalWait)
    this.releaseCamera()
    try {
      this.send('slr.stop')
      this.sender.replaceTrack(this.pattern.track).catch(()=>this.close())
      this.report()
    } catch {this.close()}
  }

  releaseCamera() {
    if(this.signing!=null)this.total+=(performance.now()-this.signing)/1000
    this.signing=null
    this.camera?.stop()
    this.camera=null
  }

  resolve(value) {
    clearTimeout(this.timer)
    this.turn?.finish(value)
    this.turn=null
  }

  close() {
    if(this.closed)return
    this.closed=true
    clearInterval(this.heartbeat)
    clearTimeout(this.expires)
    clearTimeout(this.warm)
    this.offer.abort()
    this.releaseCamera()
    this.resolve(null)
    this.pc?.close()
    this.pattern?.stop()
    if(this.id)this.report(true)
    this.phase('unavailable')
  }
}
