import test from 'node:test'
import assert from 'node:assert/strict'
import {formatFor,tooFar} from '../public/iris.mjs'
import {insertion} from '../public/compose.mjs'
import {LIVE_SIZE,fitFrame} from '../public/iris-live.mjs'

const area=(w,h,face)=>{
  const {x,y,width,height,scale}=fitFrame(w,h,face)
  return [x,y,width,height,scale]
}

test('live video is cut to 4:3 or 3:4 and keeps the middle without a face',()=>{
  assert.deepEqual(LIVE_SIZE,{width:960,height:720})
  assert.deepEqual(area(1280,720),[160,0,960,720,1])
  assert.deepEqual(area(1920,1080),[240,0,1440,1080,2/3])
  assert.deepEqual(area(720,1280),[0,160,720,960,.75])
  assert.deepEqual(area(640,480),[0,0,640,480,1.5])
  assert.deepEqual(area(480,640),[0,0,480,640,1.125])
  assert.deepEqual(area(1280,1024),[0,32,1280,960,.75])
  assert.deepEqual(area(1024,1280),[32,0,960,1280,.5625])
  assert.deepEqual(area(1000,1000),[0,0,1000,1000,.72])
  for(const missing of [[0,0],[0,720],[NaN,720],[undefined,undefined]])assert.equal(fitFrame(...missing),null)
})

test('the live picture follows the face, stays inside the camera picture and keeps proportions',()=>{
  assert.deepEqual(area(1280,720,{x:.4,y:.3}),[32,0,960,720,1])
  assert.deepEqual(area(1280,720,{x:.1,y:.3}),[0,0,960,720,1])
  assert.deepEqual(area(1280,720,{x:.95,y:.9}),[320,0,960,720,1])
  assert.deepEqual(area(720,1280,{x:.2,y:.3}),[0,96,720,960,.75])
  assert.deepEqual(area(720,1280,{x:.2,y:.05}),[0,0,720,960,.75])
  assert.deepEqual(area(720,1280,{x:.2,y:.8}),[0,320,720,960,.75])
  for(const [w,h] of [[1280,720],[720,1280],[640,360],[1920,1080],[352,288],[288,352],[1280,718],[718,1280]])for(let i=0;i<=20;i++){
    const part=fitFrame(w,h,{x:i/20,y:1-i/20})
    assert.ok(Math.abs(part.width/part.height-(w>h ? 4/3 : 3/4))<1e-9)
    assert.ok(part.x>=0 && part.y>=0 && part.x+part.width<=w && part.y+part.height<=h)
    assert.ok(part.width*part.scale<=960.001 && part.height*part.scale<=720.001)
    assert.ok(Math.abs(Math.max(part.width*part.scale/960,part.height*part.scale/720)-1)<1e-9)
  }
})

test('the framing hint uses the pixels that are sent and does not blink at the limit',()=>{
  for(const width of [540,640,720,960,1280]){
    assert.equal(tooFar(74.99/width,width),true)
    assert.equal(tooFar(75.01/width,width),false)
    assert.equal(tooFar(79/width,width,true),true)
    assert.equal(tooFar(80.01/width,width,true),false)
    for(const unknown of [null,undefined,NaN,0])for(const shown of [false,true])assert.equal(tooFar(unknown,width,shown),false)
  }
  // Upright, a face loses a quarter of its width on the way to live video.
  assert.equal(tooFar(.12,720),false)
  assert.equal(tooFar(.12,720*fitFrame(720,1280).scale),true)
  assert.equal(tooFar(.06,1280*fitFrame(1280,720).scale),false)
  assert.equal(tooFar(.05,0),false)
})

test('all browsers prefer MP4 and fall back to WebM only when needed',()=>{
  const safari='AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15'
  const chrome='AppleWebKit/537.36 Chrome/133.0.0.0 Safari/537.36'
  for (const ua of [safari,chrome,'Firefox','unknown']) {
    const tried=[]
    assert.equal(formatFor(ua,mime=>{tried.push(mime);return true}),'video/mp4')
    assert.deepEqual(tried,['video/mp4'])
    assert.equal(formatFor(ua,type=>type==='video/webm'),'video/webm')
    assert.equal(formatFor(ua,()=>false),undefined)
  }
})

test('inserts at the caret, refuses overflow and keeps punctuation',()=>{
  assert.equal(insertion('Hi!',2,'there').value,'Hi there!')
  assert.equal(insertion('at noon',0,'See you').value,'See you at noon')
  assert.equal(insertion('x'.repeat(239),2,'hello'),null)
  assert.equal(insertion('',0,'x'.repeat(240)).caret,240)
  assert.equal(insertion('Two  spaces',4,'kept').value,'Two kept spaces')
})

test('a retake replaces just the preceding machine insertion',()=>{
  const line=insertion('See you.',3,'both of')
  const range={start:line.range.start,end:line.caret}
  const again=insertion(line.value,0,'all of',240,range)
  assert.equal(again.value,'See all of you.')
  assert.equal(again.caret,10)
})
