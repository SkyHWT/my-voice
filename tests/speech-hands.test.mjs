import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createFrameReader} from '../public/camera.mjs'
import {HandCue} from '../public/speech-hands.mjs'

// Synthetic Holistic landmarks and blendshapes through the real frame reader.
const points = (count,y) => Array.from({length:count},()=>({x:.5,y,z:0,visibility:1}))
function session() {
  const pose = points(33,.6)
  pose[11].x = .4
  pose[12].x = .6
  const read = createFrameReader({speech:true}), cue = new HandCue()
  let time = 0
  return (count,y,smile=0,brow=0)=>{
    const result = {
      poseLandmarks:[pose], leftHandLandmarks:y == null ? [] : [points(21,y)],
      faceLandmarks:[points(478,.3)],
      faceBlendshapes:[{categories:[
        {categoryName:'mouthSmileLeft', score:smile},
        {categoryName:'mouthSmileRight', score:smile},
        {categoryName:'browInnerUp', score:brow}
      ]}]
    }
    const hits = []
    for (let i=0;i<count;i++,time+=50) {
      const hit = cue.push(read(result,time,4/3))
      if (hit) hits.push({time,...hit})
    }
    return hits
  }
}
const up = .45, down = .85

test('no hand, a hanging hand and rapid jitter never trigger a line',()=>{
  const feed = session()
  assert.deepEqual(feed(60,null,.95),[])
  assert.deepEqual(feed(40,down),[])
  for (let i=0;i<10;i++) {
    assert.deepEqual(feed(6,up),[]) // 250 ms between first and last observations
    assert.deepEqual(feed(1,down),[])
  }
})

test('one line per sustained lift, with a full half-second down between lifts',()=>{
  const feed = session()
  assert.deepEqual(feed(8,down),[])
  assert.deepEqual(feed(40,up),[{time:750,stronger:false}])
  assert.deepEqual(feed(9,down),[]) // 450 ms until the hand is up again, too short
  assert.deepEqual(feed(24,up),[])
  assert.deepEqual(feed(11,down),[])
  assert.deepEqual(feed(10,up),[{time:4950,stronger:false}])
})

test('a clear smile boosts one delivery only, without returning a new tone',()=>{
  const feed = session()
  feed(16,down) // allow the local expression tracker to calibrate
  assert.deepEqual(feed(12,up,.95),[{time:1150,stronger:true}])
  feed(16,down)
  assert.deepEqual(feed(12,up,.33),[{time:2550,stronger:false}])
  feed(16,down)
  assert.deepEqual(feed(12,up,0,.95),[{time:3950,stronger:false}])
})

test('a hand resting in view, or moving low, never starts a line',()=>{
  const feed = session(), desk = .74 // high enough to pass for a raised hand
  assert.deepEqual(feed(60,desk),[])
  assert.deepEqual(feed(20,up).length,1)
  assert.deepEqual(feed(20,desk),[])
  assert.deepEqual(feed(20,up).length,1)
  assert.deepEqual(feed(200,up),[]) // held up for ten seconds
})

test('stale frames and camera stalls count toward neither lift nor release',()=>{
  const cue = new HandCue()
  const push = (time,hands=true)=>cue.push({time,hands})
  for (const t of [0,100,200,NaN,900,950,850,1050,1150]) assert.equal(push(t),null)
  assert.deepEqual(push(1200),{stronger:false})
  for (const t of [1300,1400,1500,2200,2300]) assert.equal(push(t,false),null)
  for (const t of [2400,2500,2600,2700,2800]) assert.equal(push(t),null)
})
