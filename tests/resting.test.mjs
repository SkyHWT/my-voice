import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRestTracker} from '../public/resting.mjs'
import {createFrameReader} from '../public/camera.mjs'
import {Capture} from '../public/compose.mjs'
import {getClips,recognize} from '../public/recognition.mjs'

// A made-up camera session around a recorded sign. The person sits still, signs
// and sits still again while the other hand lies in view. No real desk footage.
const LEFT=468, POSE=489, RIGHT=522, STEP=1000/30
const RELAXED=[[0,0],[-.025,-.021],[-.046,-.037],[-.064,-.042],[-.080,-.044],[-.034,-.068],[-.044,-.096],[-.045,-.112],[-.043,-.121],[-.012,-.076],[-.018,-.109],[-.017,-.126],[-.014,-.133],[.011,-.073],[.011,-.102],[.013,-.117],[.015,-.123],[.031,-.063],[.034,-.084],[.036,-.096],[.039,-.101]]
const clips=await getClips()
const point=(f,i)=>({x:f[i*3],y:f[i*3+1],z:f[i*3+2],visibility:1})
const seen=p=>Number.isFinite(p.x)
function hand(f,start) {
  const points=Array.from({length:21},(_,i)=>point(f,start+i))
  return seen(points[0]) ? points : null
}
const relaxed=([x,y])=>RELAXED.map(([u,v])=>({x:x+u,y:y+v,z:0}))
const between=(a,b,w)=>a.map((p,i)=>({x:p.x+(b[i].x-p.x)*w,y:p.y+(b[i].y-p.y)*w,z:0}))

function session(clip,{own,other,sway=.03,hold=0,signs=1,wait=1500,stop}) {
  let seed=9
  const random=()=>{seed=seed*16807%2147483647;return seed/2147483647}
  const source=clip.frames.map(f=>f.points), start=source.some(f=>seen(point(f,RIGHT))) ? RIGHT : LEFT
  const body=source.find(f=>seen(point(f,POSE+11)) && seen(point(f,POSE+12)))
  // In the picture, the signer's left hand is on the right.
  const place=(at,left)=>at && relaxed([left ? Math.max(at[0],1-at[0]) : Math.min(at[0],1-at[0]),at[1]])
  const mine=place(own,start===LEFT), still=place(other,start!==LEFT), frames=[]
  let time=0
  const add=(base,signing)=>{
    const dx=sway/2*Math.sin(time/700), dy=sway/2*Math.cos(time/1100)
    const shake=points=>points.map(p=>({...p,x:p.x+dx+(random()-.5)*.006,y:p.y+dy+(random()-.5)*.006}))
    const result={poseLandmarks:[Array.from({length:33},(_,i)=>point(base,POSE+i))]}
    if (seen(point(base,0))) result.faceLandmarks=[Array.from({length:468},(_,i)=>point(base,i))]
    if (signing) result[start===LEFT ? 'leftHandLandmarks' : 'rightHandLandmarks']=[shake(signing)]
    if (still) result[start===LEFT ? 'rightHandLandmarks' : 'leftHandLandmarks']=[shake(still)]
    frames.push([result,time])
    time+=STEP
  }
  const rest=ms=>{for(let i=0;i<ms/STEP;i++)add(body,mine)}
  const hands=source.map(f=>hand(f,start)), first=hands.find(Boolean), last=hands.findLast(Boolean)
  const below=points=>points.map(p=>({...p,y:p.y+1.08-Math.min(...points.map(q=>q.y))}))
  const move=(a,b)=>{for(let i=1;i<10;i++){const h=between(a,b,(1-Math.cos(Math.PI*i/10))/2);add(body,Math.min(...h.map(p=>p.y))<1 ? h : null)}}
  // On the way the hand may stop somewhere and draw a small circle.
  const from=h=>stop ? place(stop,start===LEFT).map((p,i)=>({...p,x:p.x+h[i].x-h[0].x-RELAXED[i][0],y:p.y+h[i].y-h[0].y-RELAXED[i][1]})) : null
  const circle=h=>{for(let i=0;i<=12;i++)add(body,h.map(p=>({...p,x:p.x+.03*Math.sin(i*Math.PI/6),y:p.y+.03*Math.cos(i*Math.PI/6)-.03})))}
  rest(wait)
  for (let i=0;i<signs;i++) {
    const before=from(first), after=from(last)
    move(mine ?? below(first),before ?? first)
    if (before) {circle(before);move(before,first)}
    source.forEach((f,j)=>add(f,hands[j]))
    for (let j=0;j<hold/STEP;j++) add(body,last)
    if (after) {move(last,after);circle(after)}
    move(after ?? last,mine ?? below(last))
    rest(wait)
  }
  return frames
}

// The same scene through a camera that moves. m goes from 0 to 1 and back.
function filmed(frames,{x=0,y=0,turn=0,zoom=0}) {
  const all=frames.at(-1)[1]
  return frames.map(([result,time])=>{
    const m=Math.sin(Math.PI*time/all)**2, c=Math.cos(turn*m), s=Math.sin(turn*m), k=1+zoom*m
    const see=p=>{const u=(p.x-.5)*.75,v=p.y-.5;return {...p,x:.5+x*m+k*(u*c-v*s)/.75,y:.5+y*m+k*(u*s+v*c)}}
    return [Object.fromEntries(Object.entries(result).map(([key,[points]])=>[key,[points.map(see)]])),time]
  })
}

function record(frames,options) {
  const read=createFrameReader(options), takes=[]
  let capture=new Capture()
  for (const [result,time] of frames) {
    const take=capture.push(read(result,time,.75))
    if (take) {takes.push({...take,time});capture=new Capture()}
  }
  return takes
}
const label=async take=>(await recognize(take.frames,take.fps,[],take.idle)).choices[0].label
// This recording of "smile" looks a lot like "home", so either may come first.
const sure=clips.filter(c=>c.label!=='smile'), smile=clips.find(c=>c.label==='smile')
const DESK=[.72,.86], LAP=[.62,.95], SIDE=[.88,.80]

test('a hand resting in view changes neither the recording nor the reading',async ()=>{
  for (const clip of clips) for (const other of [undefined,DESK,LAP,SIDE]) {
    const takes=record(session(clip,{other}))
    assert.equal(takes.length,1,clip.label+' '+other)
    assert.ok(!takes[0].passing)
    const {frames,fps,idle}=takes[0], {choices}=await recognize(frames,fps,[],idle)
    assert.ok(choices.slice(0,clip===smile ? 3 : 1).some(c=>c.label===clip.label),clip.label+' '+other)
  }
})

test('a hand that hesitates on its way does not change the word',async ()=>{
  // Read as one piece only, "blue" became "hello" here.
  for (const clip of sure) for (const stop of [[.38,.62],[.45,.7]]) {
    const takes=record(session(clip,{own:[.32,.93],stop}))
    assert.equal(takes.length,1,clip.label+' '+stop)
    assert.equal(await label(takes[0]),clip.label,clip.label+' '+stop)
  }
})

const PHONE=[{x:.3},{x:-.3},{y:-.25},{turn:.45},{zoom:.45},{x:.2,y:-.12,turn:.2,zoom:.15}]
test('a phone moving in the other hand does not wake a hand at rest',()=>{
  for (const at of [DESK,LAP,[.62,.68]]) for (const move of PHONE)
    assert.deepEqual(record(filmed(session(clips[0],{other:at,signs:0,wait:5000}),move)),[],JSON.stringify([at,move]))
})

test('a sign is still read while the phone moves',async ()=>{
  for (const clip of sure) for (const move of PHONE) {
    const takes=record(filmed(session(clip,{other:LAP}),move)).filter(t=>!t.passing)
    assert.equal(takes.length,1,clip.label+JSON.stringify(move))
    assert.equal(await label(takes[0]),clip.label,clip.label+JSON.stringify(move))
  }
})

test('both hands may rest in view between signs',async ()=>{
  for (const clip of sure) {
    const takes=record(session(clip,{own:[.35,.86],other:DESK,signs:3}))
    assert.equal(takes.length,3,clip.label)
    for (const take of takes) assert.equal(await label(take),clip.label)
  }
})

test('nothing is recorded while nobody signs',()=>{
  for (const other of [DESK,LAP,SIDE,[.62,.68]]) for (const sway of [.005,.03,.06])
    assert.deepEqual(record(session(clips[0],{own:[.35,.86],other,sway,signs:0,wait:15000})),[])
})

test('a pose held in the air ends the sign, and putting the arm down is not another one',()=>{
  for (const clip of clips) {
    const takes=record(session(clip,{hold:3000}))
    assert.equal(takes.filter(t=>!t.passing).length,1,clip.label)
    // Someone thinking in the middle of a whole sentence gets more time.
    assert.equal(record(session(clip,{hold:3000}),{sentence:true}).filter(t=>!t.passing).length,1)
  }
})

test('reaching for the mouse is marked as passing',()=>{
  const read=createFrameReader(), capture=new Capture()
  const pose=Array.from({length:33},()=>({x:.5,y:.5,z:0,visibility:1}))
  pose[11]={x:.65,y:.45,z:0,visibility:1}; pose[12]={x:.35,y:.45,z:0,visibility:1}
  pose[14]={x:.3,y:.85,z:0,visibility:1}
  let take
  for (let i=0;i<120 && !take;i++) {
    const w=Math.min(1,Math.max(0,(i-40)/12))
    take=capture.push(read({poseLandmarks:[pose],rightHandLandmarks:[relaxed([.3+.25*w,.9])]},i*STEP,1))
  }
  assert.equal(take?.passing,true)
})

test('hands folded at the waist are at rest, even when they are found late',()=>{
  const read=createFrameReader(), capture=new Capture()
  const pose=Array.from({length:33},()=>({x:.5,y:.5,z:0,visibility:1}))
  pose[11]={x:.65,y:.35,z:0,visibility:1}; pose[12]={x:.35,y:.35,z:0,visibility:1}
  pose[13]={x:.7,y:.62,z:0,visibility:1}; pose[14]={x:.3,y:.62,z:0,visibility:1}
  let raised=0
  for (let i=0;i<150;i++) {
    const at=x=>relaxed([x+.004*Math.sin(i),.65+.004*Math.cos(i)]), result={poseLandmarks:[pose]}
    if (i>20) Object.assign(result,{leftHandLandmarks:[at(.53)],rightHandLandmarks:[at(.47)]})
    const frame=read(result,i*STEP,1)
    raised+=frame.hands
    assert.equal(capture.push(frame),undefined)
  }
  assert.equal(raised,0)
})

test('only a quick drop from a place in the air is an arm on its way',()=>{
  // Heights are in shoulder widths above the resting line.
  const run=(heights,{air=false,full=false}={})=>{
    const capture=new Capture(), still={hands:false,points:[],moving:{}}
    let time=0, take
    if (!full) for (;time<500;time+=50) capture.push({...still,time,ended:-Infinity})
    for (const height of heights) {
      capture.push({time,hands:true,points:[],moving:{right:{height,low:height<0,air}},ended:time})
      time+=50
    }
    const ended=time-50
    for (let i=0;i<15 && !take;i++,time+=50) take=capture.push({...still,time,ended})
    return take.passing
  }
  const drop=[1,.9,.7,.5,.2,-.1,-.3,-.3]
  assert.equal(run(drop,{air:true}),true) // after a pose held in the air
  assert.equal(run(drop,{full:true}),true) // after a recording that was full
  assert.equal(run(drop),false) // the way up may have been too fast to see
  assert.equal(run([...Array(30).fill(1),...drop],{full:true}),false) // spelled something first
  assert.equal(run([.2,.5,.9,...drop],{full:true}),false) // went up again
  assert.equal(run([-.5,-.4,-.3,-.2,-.3,-.4]),true) // never left the lap
  assert.equal(run([-.5,-.2,.2,.6,...drop]),false)
})

test('a raised hand that the signing hand stays on is kept',async ()=>{
  const clip=clips.find(c=>c.label==='hello'), start=clip.frames.some(f=>seen(point(f.points,RIGHT))) ? RIGHT : LEFT, other=start===LEFT ? RIGHT : LEFT
  const alone=await recognize(clip.frames.map(f=>f.points),clip.fps)
  const add=shift=>clip.frames.map(f=>{
    const points=f.points.slice(), h=hand(points,start)
    h?.forEach((p,i)=>points.set([p.x+shift[0],p.y+shift[1],0],(other+i)*3))
    return points
  })
  const idle=[other===LEFT ? 'left' : 'right']
  const far=await recognize(add([start===LEFT ? -.35 : .35,.3]),clip.fps,[],idle)
  assert.deepEqual(far.choices,alone.choices)
  const touching=add([.02,.02])
  assert.deepEqual((await recognize(touching,clip.fps,[],idle)).choices,(await recognize(touching,clip.fps)).choices)
})

test('a small sign that began before the camera was ready still counts, and a still hand does not',()=>{
  const pose=[];pose[11]={x:.62,y:.5};pose[12]={x:.38,y:.5}
  const counted=size=>{
    const rest=createRestTracker()
    for(let time=0;time<5000;time+=40){
      const y=.42+size*.16*Math.sin(time/1000*Math.PI*4)
      const points=Array.from({length:21},(_,i)=>({x:.5+.01*(i%4),y:y-.01*(i%5)}))
      if(Object.keys(rest([{side:'right',points}],{pose,aspect:4/3,time}).moving).length)return true
    }
    return false
  }
  assert.equal(counted(.2),true)
  assert.equal(counted(.02),false)
})
