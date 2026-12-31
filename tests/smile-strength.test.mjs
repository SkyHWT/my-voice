import test from 'node:test'
import assert from 'node:assert/strict'
import {smileStrength, SMILE_BANDS} from '../public/vision/smile-strength.mjs'
import {createExpressionTracker} from '../public/vision/expression.mjs'
import {createFrameReader} from '../public/camera.mjs'
import {Capture} from '../public/compose.mjs'
import {messageReading} from '../public/reading.mjs'

const smile = v => ({mouthSmileLeft:v, mouthSmileRight:v})
const categories = scores => Object.entries(scores).map(([categoryName, score])=>({categoryName,score}))

test('manual edits after a hint take precedence and repeated hints never change the profile',()=>{
  const player={sound:{strength:35,speed:1}}, draft={tone:'calm'}
  const controls={undo:{hidden:true},note:{}}
  const reading=messageReading(player,controls)
  reading.apply(draft,'happy',100)
  reading.apply(draft,'gentle',50)
  assert.equal(reading.preferences().strength,35)
  reading.manual({tone:'playful'})
  draft.tone='playful'
  assert.ok(reading.restore(draft))
  assert.equal(draft.tone,'playful')
  assert.equal(player.sound.strength,35)
  reading.apply(draft,'sad',75)
  reading.manual({strength:60})
  player.sound.strength=60
  assert.equal(reading.preferences().strength,60)
  assert.ok(reading.restore(draft))
  assert.equal(draft.tone,'playful')
  assert.equal(player.sound.strength,60)
  assert.equal(controls.undo.hidden,true)
  assert.equal(reading.restore(draft),false)
})

test('new smile uses the calibrated bands and invalid input returns normal',()=>{
  assert.deepEqual([.30,.739,.74,.879,.88,1].map(x=>smileStrength(x)),[50,50,75,75,100,100])
  for (const bad of [null,undefined,NaN,-1,1.2,Infinity,'1']) assert.equal(smileStrength(bad,100),75)
})

test('near both boundaries, retain the earlier level until a clear crossing',()=>{
  for (const [i,b] of SMILE_BANDS.entries()) {
    const low=[50,75][i], high=low+25
    for (let n=0;n<60;n++) {
      const score=b+(n%2?-.015:.015)
      assert.equal(smileStrength(score,low),low)
      assert.equal(smileStrength(score,high),high)
    }
    assert.equal(smileStrength(b+.03,low),high)
    assert.equal(smileStrength(b-.03,high),low)
  }
  assert.equal(smileStrength(1,50),100)
  assert.equal(smileStrength(.3,100),50)
})

test('only plain smiles are graded, including when display intensity saturates',()=>{
  const observe = (shape,baseline=0,signing=false) => {
    const track=createExpressionTracker({asl:true})
    let result
    for(let i=0;i<50;i++) result=track(categories(i<20?smile(baseline):shape),i*50,{signing:signing && i>=20})
    assert.equal(track(undefined,2500).strength,undefined)
    return result
  }
  const usual=observe(smile(.87)), stronger=observe(smile(.92))
  assert.equal(usual.intensity,stronger.intensity)
  assert.equal(usual.strength,75)
  assert.equal(stronger.strength,100)
  assert.equal(observe(smile(.77),.20).strength,50) // corrected score .7125
  assert.equal(observe(smile(.77)).strength,75)
  for (const [scores,tone] of [
    [{_neutral:1},'calm'], [{...smile(.99),eyeBlinkLeft:.9},'playful'],
    [{mouthFrownLeft:.8,mouthFrownRight:.8,browInnerUp:.5},'sad'],
    [{browDownLeft:.7,browDownRight:.7,mouthPressLeft:.5,mouthPressRight:.5,eyeSquintLeft:.4,eyeSquintRight:.4},'angry']
  ]) {
    const observed=observe(scores)
    assert.equal(observed.emotion,tone)
    assert.equal(observed.strength,75)
  }
  const grammar=observe({browInnerUp:.9},0,true)
  assert.equal(grammar.grammar,true)
  assert.equal(grammar.strength,undefined)
})

test('camera through capture preserves landmarks and forwards all three smile levels',()=>{
  const marks=n=>Array.from({length:n},()=>({x:.4,y:.5,z:0}))
  let original
  for (const [score,tone,level] of [[.34,'gentle',50],[.65,'happy',50],[.80,'happy',75],[.99,'happy',100]]) {
    const next=createFrameReader(), take=new Capture()
    let result
    for(let i=0;i<60&&!result;i++) {
      const frame=next({faceLandmarks:[marks(478)],
        leftHandLandmarks:i>=20&&i<40?[marks(21)]:[],
        faceBlendshapes:[{categories:categories(smile(i<20?0:score))}]},i*50)
      result=take.push(frame)
    }
    assert.equal(result.tone,tone)
    assert.equal(result.strength,level)
    original??=result.frames
    assert.deepEqual(result.frames,original)
  }
})

test('use the winning window and tone only, default tied or missing levels to normal',()=>{
  const replay = after => {
    const take=new Capture()
    for (let i=0;i<=10;i++) {
      const [tone,strength]=i<=4 ? ['happy',100] : after[i-6]||[]
      const result=take.push({time:i*100,hands:i<=4,points:i,tone,strength})
      if (result) return result.strength
    }
    assert.fail('capture did not finish')
  }
  const low=['happy',50],high=['happy',100],other=['gentle',100]
  assert.equal(replay([low,low]),100)
  assert.equal(replay([low,high,low,other,other]),50)
  assert.equal(replay([low,high,low,high]),75)
  assert.equal(replay([['happy'],['happy'],['happy']]),75)
})
