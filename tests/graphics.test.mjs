import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {compareTrackers, faceModels, sameView} from '../public/graphics.mjs'

// Read a plain zip archive the ordinary way, by its list of files.
function contents(zip) {
  const view=new DataView(zip.buffer,zip.byteOffset,zip.byteLength), end=zip.length-22, files={}
  assert.equal(view.getUint32(end,true),0x06054b50)
  let at=view.getUint32(end+16,true)
  assert.equal(at+view.getUint32(end+12,true),end)
  for (let i=0;i<view.getUint16(end+10,true);i++) {
    assert.equal(view.getUint32(at,true),0x02014b50)
    assert.equal(view.getUint16(at+10,true),0,'compressed')
    const name=view.getUint16(at+28,true), from=view.getUint32(at+42,true), size=view.getUint32(at+24,true)
    assert.equal(view.getUint32(from,true),0x04034b50)
    const start=from+30+view.getUint16(from+26,true)+view.getUint16(from+28,true)
    files[new TextDecoder().decode(zip.subarray(at+46,at+46+name))]=Buffer.from(zip.subarray(start,start+size))
    at+=46+name+view.getUint16(at+30,true)+view.getUint16(at+32,true)
  }
  return files
}

test('the face models are taken out of the hand tracker unchanged',async ()=>{
  const whole=new Uint8Array(await readFile(new URL('../public/vision/holistic_landmarker.task',import.meta.url))), before=whole.slice()
  const all=contents(whole), face=contents(faceModels(whole))
  assert.equal(Object.keys(all).length,7)
  assert.deepEqual(Object.keys(face).sort(),['face_blendshapes.tflite','face_detector.tflite','face_landmarks_detector.tflite'])
  for (const [name,data] of Object.entries(face)) assert.ok(data.equals(all[name]),name)
  assert.ok(Buffer.from(whole).equals(Buffer.from(before)),'the model itself was changed')
  assert.throws(()=>faceModels(new Uint8Array(100)),/not a model archive/)
  assert.throws(()=>faceModels(new Uint8Array(4)),/not a model archive/)
})

const points=(n,x,y)=>Array.from({length:n},(_,i)=>({x:x+i*.002,y}))
const person=(shift=0)=>({poseLandmarks:[points(33,.3+shift,.5)],faceLandmarks:[points(468,.4+shift,.2)],leftHandLandmarks:[points(21,.6+shift,.5)],rightHandLandmarks:[]})
const nobody={poseLandmarks:[],faceLandmarks:[],leftHandLandmarks:[],rightHandLandmarks:[]}

test('two trackers are compared point by point',()=>{
  assert.equal(sameView(person(),person(.01)),true)
  assert.equal(sameView(person(),person(.08)),false)
  assert.equal(sameView(person(),{...person(),leftHandLandmarks:[points(21,.2,.9)]}),false)
  // Only one of them may see a hand for a moment. A missing person is something else.
  assert.equal(sameView(person(),{...person(),leftHandLandmarks:[]}),true)
  assert.equal(sameView(person(),nobody),false)
  assert.equal(sameView(nobody,nobody),null)
  assert.equal(sameView(nobody,person()),null)
  assert.equal(sameView(person(),{...person(),poseLandmarks:[points(33,NaN,NaN)]}),false)
})

function trial(view,busy,took,usual=person(),options) {
  const compare=compareTrackers({detectForVideo(){ const end=performance.now()+busy; while(performance.now()<end); if(view instanceof Error)throw view; return view }},options)
  for (let i=1;i<=100;i++) { const answer=compare({},i*50,usual,took); if(answer!==null)return [answer,i] }
}

test('the graphics chip takes over only when it is faster and sees the same',()=>{
  assert.deepEqual(trial(person(.002),1,20),[true,11])
  assert.deepEqual(trial(person(.002),4,4),[false,11])
  assert.deepEqual(trial(person(.2),0,20),[false,3])
  assert.deepEqual(trial(Error('no support'),0,20),[false,1])
  // Nobody in the picture: nothing to compare, so give up after a while.
  assert.deepEqual(trial(nobody,0,20,nobody),[false,61])
  // A very slow one is stopped by the clock.
  assert.deepEqual(trial(person(),12,1,person(),{limit:20}),[false,3])
})
