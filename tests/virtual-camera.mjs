// A synthetic video track. No device permission or audio input.
export async function openCamera(video, onFrame, onError, signal) {
  const canvas=document.createElement('canvas')
  const [width,height]=window.fakeCameraSize??[640,480]
  canvas.width=width
  canvas.height=height
  const ctx=canvas.getContext('2d')
  // Optional high-detail motion to challenge the encoder during long clips.
  const noise=window.testMotion && ctx.createImageData(256,128)
  let seed=1
  const path=(d,fill,stroke,width=4)=>{
    const p=new Path2D(d)
    if(fill){ctx.fillStyle=fill;ctx.fill(p)}
    if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=width;ctx.stroke(p)}
  }
  const circle=(x,y,r,color)=>{
    ctx.fillStyle=color
    ctx.beginPath()
    ctx.arc(x,y,r,0,Math.PI*2)
    ctx.fill()
  }
  const stream=canvas.captureStream(30)
  const started=performance.now()
  let raf
  function close(){
    cancelAnimationFrame(raf)
    stream.getTracks().forEach(track=>track.stop())
    if(video.srcObject===stream)video.srcObject=null
  }
  signal.addEventListener('abort',close,{once:true})
  if(signal.aborted)return close()
  const scale=Math.min(width/640,height/480)
  ctx.translate(width/2,height/2)
  ctx.scale(-scale,scale)
  ctx.translate(-320,-240)
  ctx.lineCap='round'
  ctx.lineJoin='round'
  function draw(now) {
    const t=(now-started)/1000
    const raised=window.virtualHands??true
    const hair='#392639', skin='#bd6343', light='#ee996c', shirt='#216966'
    ctx.save()
    ctx.resetTransform()
    ctx.fillStyle='#f9e5c7'
    ctx.fillRect(0,0,width,height)
    ctx.restore()
    circle(290,312,264,'#fbd29d')
    circle(556,102,34,'#f5b65f')
    path('M0 386 Q180 330 295 400 T640 340 V480 H0Z','#f5bc86')
    ctx.save()
    ctx.translate(0,Math.sin(t*2)*3)
    path('M156 169 Q146 36 287 56 Q411 72 387 207 Q385 265 427 285 Q370 379 198 326 L149 313 Q119 300 156 169',hair)
    path('M59 500 Q64 374 161 346 L219 323 L330 323 L415 348 Q475 364 486 500Z',shirt)
    path('M230 262 L225 318 L193 334 Q196 394 268 393 Q348 390 349 332 L320 319 L313 257Z',light)
    path('M230 273 Q277 318 317 269 L319 307 Q271 340 227 310Z',skin)
    circle(183,217,23,light);circle(361,217,23,light)
    path('M181 180 Q179 102 262 103 Q350 99 362 173 L349 251 Q339 291 276 302 Q207 301 190 245Z',light)
    path('M174 208 Q137 67 264 66 Q363 37 378 163 L359 210 Q340 174 319 127 Q271 178 180 173Z',hair)
    path('M213 186 Q229 175 243 185 M294 184 Q312 175 328 186',null,hair,7)
    for(const x of [230,310]) {
      circle(x,207,7,hair)
      circle(x+2,205,2,'white')
    }
    path('M270 207 L263 231 L275 232',null,skin,4)
    path('M249 252 Q271 272 294 249',null,hair,5)
    circle(185,242,7,'#ffdf83');circle(357,242,7,'#ffdf83')
    path('M195 329 Q198 394 270 394 Q345 392 350 331',null,'#164c52',14)
    path('M149 418 L137 483 M389 420 L382 485',null,'#164c52',5)
    ctx.restore()
    ctx.save()
    ctx.translate(482+16*Math.sin(t*4),raised?312:530)
    ctx.rotate(.16+.2*Math.sin(t*4))
    path('M-25 3 L-36 -42 Q-83 -78 -72 -90 Q-66 -97 -52 -86 L-33 -69 L-44 -138 C-46 -156 -25 -157 -22 -141 L-13 -87 L-14 -161 C-15 -177 6 -178 7 -161 L9 -91 L18 -151 C20 -166 41 -164 39 -147 L30 -80 L46 -122 C52 -137 68 -131 65 -115 L51 -55 Q43 -21 27 -5 L30 42 L-24 45Z',light,skin,3)
    path('M-32 -68 Q-1 -62 0 -38 M14 -37 Q25 -54 35 -55',null,skin,3)
    path('M-40 22 H44 L61 238 H-69Z',shirt)
    path('M-40 23 H45 L47 49 H-44Z','#164c52')
    ctx.restore()
    ctx.fillStyle='#fff8ed'
    ctx.beginPath()
    ctx.roundRect(11,429,158,35,17)
    ctx.fill()
    ctx.fillStyle='#413032'
    ctx.font='600 18px system-ui'
    ctx.fillText('Virtual camera',22,453)
    // A round reference mark lets the receiving peer measure stretching.
    if(window.measureCamera){
      ctx.save()
      ctx.resetTransform()
      circle(.25*width,.25*height,Math.min(width,height)/16,'#f000de')
      ctx.restore()
    }
    if(noise){
      const data=noise.data
      for(let i=0;i<data.length;i+=4){
        seed=(Math.imul(seed,1664525)+1013904223)>>>0
        data[i]=data[i+1]=data[i+2]=seed>>>24
        data[i+3]=255
      }
      ctx.putImageData(noise,width-noise.width,height-noise.height)
    }
    const [x,y]=window.testFace??[.5,.35]
    onFrame({time:now,face:{x,y,width:window.testWidth??.18},hands:raised,tone:'happy'})
    raf=requestAnimationFrame(draw)
  }
  video.srcObject=stream
  video.muted=true
  draw(started)
  try {await video.play()} catch (error) {if(!signal.aborted)onError(error)}
  return {stop:close}
}
