import {HAND_CONNECTIONS,POSE_CONNECTIONS,LIPS} from './asl/vendor/gesturesign/landmarks.js'
export function plot(canvas,clip){
  const ctx=canvas.getContext('2d')
  const begin=performance.now(), start=canvas.run=Symbol()
  const still=matchMedia('(prefers-reduced-motion: reduce)').matches
  function tick(t){
    if(!canvas.isConnected || canvas.hidden || canvas.dataset.label!==clip.label || canvas.run!==start)return
    const age=(t-begin)*.68
    const index=still||age>=6000?Math.floor(clip.frames.length/2):Math.floor(Math.min((age%(clip.frames.at(-1).time+480))/clip.frames.at(-1).time,1)*(clip.frames.length-1))
    const p=clip.frames[Math.max(0,index)].points
    ctx.clearRect(0,0,canvas.width,canvas.height)
    const xy=i=>[110+420*p[i*3],-18+320*p[i*3+1]]
    const valid=i=>Number.isFinite(p[i*3])
    ctx.lineCap='round'
    function dot(i,r,color){
      if(!valid(i))return
      ctx.fillStyle=color;ctx.beginPath();ctx.arc(...xy(i),r,0,2*Math.PI);ctx.fill()
    }
    function lines(edges,base,color,width) {
      ctx.strokeStyle=color;ctx.lineWidth=width;ctx.beginPath()
      for(const [i,j] of edges)if(valid(i+base)&&valid(j+base)){
        ctx.moveTo(...xy(i+base));ctx.lineTo(...xy(j+base))
      }
      ctx.stroke()
    }
    lines(POSE_CONNECTIONS.slice(0,5),489,'#d79872',8)
    for(let j=500;j<506;j++)dot(j,7,'#c6693e')
    const eyes=[491,494]
    if(valid(496)&&valid(497)){
      const [x,y]=xy(496),[z,v]=xy(497)
      const r=Math.abs(x-z)*.54
      ctx.strokeStyle='#d58f68';ctx.lineWidth=5
      ctx.beginPath();ctx.ellipse((x+z)/2,(y+v)/2,r,1.07*r,0,0,Math.PI*2);ctx.stroke()
    }
    eyes.forEach(i=>dot(i,5,'#a64a29'))
    LIPS.forEach(i=>dot(i,2,'#a75b49'))
    for(const base of [468,522]){
      lines(HAND_CONNECTIONS,base,'#b84b25',5)
      for(let j=base;j<base+21;j++)dot(j,4,'#f56832')
    }
    if(!still&&age<6000)requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}
