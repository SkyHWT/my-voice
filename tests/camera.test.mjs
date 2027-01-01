import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createFrameReader, handRaised, openCamera } from '../public/camera.mjs'
import { getClips, recognize } from '../public/recognition.mjs'
import { Capture } from '../public/compose.mjs'

const marks = (n, x = .5, y = .5, visibility = 0) =>
  Array.from({length:n}, () => ({ x, y, z:0, visibility }))

test('offline camera assets include the pinned Holistic model and both WASM variants', async () => {
  const read = name => readFile(new URL('../public/vision/' + name, import.meta.url))
  const digest = createHash('sha256').update(await read('holistic_landmarker.task')).digest('hex')
  assert.equal(digest, 'e2dab61191e2dcd0a15f943d8e3ed1dce13c82dfa597b9dd39f562975a50c3f8')
  for (const name of ['vision_wasm_internal','vision_wasm_nosimd_internal']) {
    assert.ok((await read('wasm/' + name + '.js')).length)
    assert.equal(WebAssembly.validate(await read('wasm/' + name + '.wasm')), true)
  }
})

function replaceGlobal(t, key, value) {
  const old = Object.getOwnPropertyDescriptor(globalThis,key)
  Object.defineProperty(globalThis,key,{ configurable:true, value })
  t.after(() => {
    if (old) Object.defineProperty(globalThis,key,old)
    else delete globalThis[key]
  })
}

test('camera can be cancelled before requesting access', async t => {
  const controller = new AbortController()
  controller.abort()
  let asked = false
  replaceGlobal(t,'navigator',{ mediaDevices:{ getUserMedia(){ asked = true } } })
  await assert.rejects(openCamera({},()=>{},()=>{},controller.signal),{name:'AbortError'})
  assert.equal(asked,false)
})

test('a browser without WebGL is told what to change and never asked for the camera', async t => {
  let asked = 0
  const kinds = []
  replaceGlobal(t,'window',new EventTarget())
  replaceGlobal(t,'navigator',{ mediaDevices:{ async getUserMedia(){ asked++; throw Error('no camera here') } } })
  replaceGlobal(t,'document',{ createElement:() => ({ getContext(kind){ kinds.push(kind); return null } }) })
  await assert.rejects(openCamera({},()=>{},()=>{}),{name:'GraphicsError',message:/graphics acceleration.*browser settings/})
  assert.deepEqual([asked,kinds],[0,['webgl2','webgl']])
  document.createElement = () => ({ getContext:kind => kind==='webgl' ? {} : null })
  await assert.rejects(openCamera({},()=>{},()=>{}),/no camera here/)
})

test('cancelling while permission is pending releases any late stream', async t => {
  const controller = new AbortController(), video = {}
  let grant, releases = 0
  replaceGlobal(t,'window',new EventTarget())
  replaceGlobal(t,'navigator',{ mediaDevices:{ getUserMedia(options){
    assert.equal(options.audio,false)
    assert.deepEqual(options.video,{
      facingMode:{ideal:'user'},width:{ideal:640},height:{ideal:480},frameRate:{ideal:30}
    })
    return new Promise(resolve=>{ grant = resolve })
  } } })
  const pending = openCamera(video,()=>{},()=>{},controller.signal)
  controller.abort()
  grant({ getTracks:()=>[{stop(){releases++}}] })
  await assert.rejects(pending,{name:'AbortError'})
  assert.equal(releases,1)
  assert.equal(video.srcObject,undefined)
})

test('only sentences request HD and a rejected format falls back without retaining a late stream', async t => {
  const controller = new AbortController(), video = {}, calls = []
  let grant, releases = 0
  replaceGlobal(t,'window',new EventTarget())
  replaceGlobal(t,'navigator',{ mediaDevices:{ getUserMedia({video,audio}){
    calls.push([video.width.ideal,video.height.ideal,video.frameRate.ideal,video.facingMode.ideal,audio])
    if(calls.length===1)throw new DOMException('Unsupported resolution','OverconstrainedError')
    return new Promise(resolve=>{ grant = resolve })
  } } })
  const pending = openCamera(video,()=>{},()=>{},controller.signal,{sentence:true})
  controller.abort()
  grant({getTracks:()=>[{stop(){releases++}}]})
  await assert.rejects(pending,{name:'AbortError'})
  assert.deepEqual(calls,[[1280,720,30,'user',false],[640,480,30,'user',false]])
  assert.equal(releases,1)
  assert.equal(video.srcObject,undefined)
})

test('a second opinion asks for a larger 4:3 picture and falls back to the usual one', async t => {
  const controller = new AbortController(), calls = []
  let grant
  replaceGlobal(t,'window',new EventTarget())
  replaceGlobal(t,'navigator',{ mediaDevices:{ getUserMedia({video}){
    calls.push([video.width.ideal,video.height.ideal])
    if(calls.length===1)throw new DOMException('Unsupported resolution','OverconstrainedError')
    return new Promise(resolve=>{ grant = resolve })
  } } })
  const pending = openCamera({},()=>{},()=>{},controller.signal,{wide:true})
  controller.abort()
  grant({getTracks:()=>[]})
  await assert.rejects(pending,{name:'AbortError'})
  assert.deepEqual(calls,[[960,720],[640,480]])
})

test('exiting while the HD request is pending suppresses a late fallback', async t => {
  const controller = new AbortController()
  let reject, calls = 0
  replaceGlobal(t,'window',new EventTarget())
  replaceGlobal(t,'navigator',{ mediaDevices:{ getUserMedia(){
    calls++
    return new Promise((_,fail)=>{ reject=fail })
  } } })
  const pending = openCamera({},()=>{},()=>{},controller.signal,{sentence:true})
  controller.abort()
  reject(new DOMException('Unsupported resolution','OverconstrainedError'))
  await assert.rejects(pending,{name:'AbortError'})
  assert.equal(calls,1)
})

test('a hand with unset MediaPipe scores is counted, but not an edge or resting hand', () => {
  const pose = marks(33,.5,.5,1)
  pose[11].x = .40
  pose[12].x = .60
  pose[13].y = .6
  const active = y => handRaised({side:'left',points:marks(21,.5,y)},pose,4/3)
  assert.ok(active(.66))
  assert.ok(!active(.82))
  pose[13].visibility = .1
  assert.ok(active(.82))
  assert.ok(!active(.94))
  assert.ok(!active(NaN))
  assert.ok(!handRaised({side:'left',points:marks(21,-.1,.4)}))
  assert.ok(!handRaised({side:'right',points:marks(12)}))
})

test('video uses the anatomical sides, skips iris points and drops stale landmarks', () => {
  const next = createFrameReader()
  next({},0) // the camera is open before a hand comes up
  const frame = next({
    faceLandmarks:[marks(478,.125)], poseLandmarks:[marks(33,.50)],
    leftHandLandmarks:[marks(21,.25)], rightHandLandmarks:[marks(21,.75)]
  },750)
  assert.deepEqual(Object.keys(frame).sort(),['ended','face','hands','moving','points','seen','time','tone'])
  assert.equal(frame.points.length,1629)
  assert.equal(frame.time,750)
  assert.equal(frame.hands,true)
  for (const [i,x] of [[0,.125],[467,.125],[468,.25],[489,.5],[522,.75]]) {
    assert.equal(frame.points[i*3],x)
  }
  const blank = next({},800)
  assert.ok(blank.points.every(Number.isNaN))
  assert.equal(blank.hands,false)
  assert.equal(blank.tone,null)
  assert.equal(blank.face,null)
})

test('framing uses the normalized face mesh box and clears when tracking is lost', () => {
  const next = createFrameReader()
  const face = marks(478)
  face[475].x = 0 // Iris points do not set the width.
  assert.equal(next({faceLandmarks:[face]},0).face,null)
  face[234].x = .47
  face[454].x = .53
  assert.ok(Math.abs(next({faceLandmarks:[face]},50).face.width - .072) < 1e-6)
  face[234].x = .45
  face[454].x = .55
  face[10].y = .2
  face[152].y = .4
  for (let i=0;i<468;i++) if (i!==10) face[i].y = Math.max(.3,Math.min(.4,face[i].y))
  const box = next({faceLandmarks:[face]},100).face
  assert.ok(Math.abs(box.width - .12) < 1e-6 && Math.abs(box.x - .5) < 1e-6 && Math.abs(box.y - .3) < 1e-6)
  face[234].x = NaN
  assert.equal(next({faceLandmarks:[face]},150).face,null)
  assert.equal(next({},200).face,null)
})

test('stable face cues can suggest a tone without changing the sign input', () => {
  const next = createFrameReader()
  const face = { faceLandmarks:[marks(478)],leftHandLandmarks:[marks(21)] }
  const frame = (at, smile = 0, brow = 0) => next({ ...face,
    faceBlendshapes:[{categories:[
      { categoryName:'mouthSmileLeft', score:smile }, { categoryName:'mouthSmileRight', score:smile },
      { categoryName:'browInnerUp', score:brow }
    ]}]
  },at)
  for (let i=0;i<10;i++) frame(i*50)
  const grammar = frame(500,0,.9)
  assert.equal(grammar.tone,null)
  for (let i=11;i<18;i++) frame(i*50,.9)
  const smile = frame(900,.9)
  assert.equal(smile.tone,'happy')
  assert.deepEqual(smile.points,grammar.points)
  assert.equal(next({},950).tone,null)
})

function asResult(points) {
  function part(start, n, visibility = 0) {
    if (!Number.isFinite(points[start*3])) return []
    return [Array.from({ length:n }, (_,i) => {
      const a = (start+i)*3
      return { x:points[a], y:points[a+1], z:points[a+2], visibility }
    })]
  }
  return {
    faceLandmarks:part(0,468), leftHandLandmarks:part(468,21),
    poseLandmarks:part(489,33,1), rightHandLandmarks:part(522,21)
  }
}

test('recorded landmarks survive camera formatting, hands-down stop and real inference', async () => {
  const clips = await getClips()
  for (const label of ['hello','police','quiet']) {
    const {frames,fps} = clips.find(c=>c.label===label)
    const next = createFrameReader(), take = new Capture()
    next({},-400) // the camera is open before a hand comes up
    for (const raw of frames) {
      const item = next(asResult(raw.points), raw.time, 4/3)
      assert.deepEqual(item.points,raw.points)
      assert.equal(take.push(item),undefined)
    }
    let shot
    for (let i=1; i<=fps && !shot; i++) shot = take.push(next({},frames.at(-1).time+i*1000/fps))
    assert.ok(shot,label)
    const result = await recognize(shot.frames,shot.fps)
    assert.equal(result.choices[0].label,label)
  }
})
