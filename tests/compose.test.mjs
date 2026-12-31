import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Draft,Capture,FrameRate,changeRange} from '../public/compose.mjs'
import {SIGNS} from '../public/phrases.mjs'
import {decideBuiltin,getClips,recognize} from '../public/recognition.mjs'
import {LEFT_HAND_START,RIGHT_HAND_START} from '../public/asl/vendor/gesturesign/landmarks.js'
import {createExpressionTracker} from '../public/vision/expression.mjs'
const both=(key,n)=>({[key+'Left']:n,[key+'Right']:n})
for(const fps of [15,30]) test('held expressions at '+fps+' fps suggest tone without changing signs',()=>{
  const scenarios=[
    [{...both('mouthSmile',.70)},'happy'],
    [{...both('mouthSmile',.6),eyeBlinkLeft:.8,eyeBlinkRight:.05},'playful'],
    [{...both('mouthSmile',.5),browInnerUp:.5},'playful'],
    [{mouthSmileLeft:.45,mouthSmileRight:.12,browInnerUp:.45},'playful'],
    [{...both('mouthSmile',.76),browInnerUp:.45},'happy'],
    [{...both('mouthFrown',.5),browInnerUp:.6},'sad'],
    [{...both('mouthFrown',.3),browInnerUp:.3},'sad'],
    [{...both('mouthFrown',.4),browInnerUp:.22},'sad'],
    [{...both('browDown',.6),...both('mouthPress',.5),...both('eyeSquint',.5)},'angry']
  ]
  let baseline
  for(const [face,expected] of scenarios){
    const cue=createExpressionTracker({asl:true}),take=new Capture()
    let result
    for(let t=0;t<4000&&!result;t+=1000/fps) {
      const hands=t>=1200&&t<2400
      const data={_neutral:0,...(t>=1000?face:{})}
      const shapes=Object.entries(data).map(([categoryName,score])=>({categoryName,score}))
      const r=cue(shapes,t,{signing:hands})
      result=take.push({hands,time:t,tone:r.emotion,points:t})
    }
    assert.equal(result.tone,expected)
    baseline??=result.frames
    assert.deepEqual(result.frames,baseline)
    assert.ok(result.frames.at(-1)<2490)
  }
})
const hit = {confident:true,choices:[{label:'hello',score:.861}, {label:'water',score:.109}, {label:'hungry',score:.03}]}
function checkSpans(draft) {
  let cursor=0
  for(const {start,end,choices,index} of draft.blocks) {
    assert.ok(start>=cursor && end<=draft.text.length)
    assert.equal(draft.text.slice(start,end),choices[index].text)
    cursor=end
  }
  for (const p of draft.spaces) assert.equal(draft.text[p],' ')
}
test('throughput is measured from completed inference frames, not requested fps',()=>{
  for (const speed of [6,8,10,12,15,30]) {
    const meter=new FrameRate()
    assert.equal(meter.add(0),null)
    let fps
    for(let i=1;i<=50;i++) fps=meter.add(i*1000/speed)
    assert.ok(Math.abs(fps-speed)<1e-5)
    assert.equal(fps<10-1e-6,speed<10)
  }
})
test('all 250 model labels can be inserted, including individual alias spellings',()=>{
  assert.equal(SIGNS.length,250)
  let picked=0
  for (const {label,word,lookup} of SIGNS) {
    assert.ok(word && lookup)
    const draft=new Draft()
    const result=decideBuiltin(SIGNS.map(row=>({label:row.label,score:row.label===label?1:0})))
    assert.ok(draft.newGesture(result))
    const index=result.choices.findIndex(c=>c.label===label)
    if (index!==0) {
      assert.ok(draft.pick(index))
      picked++
    }
    assert.equal(draft.text,word,label)
    assert.equal(draft.parts()[0].choices[0].label,label)
    checkSpans(draft)
  }
  assert.equal(picked,4)
})
test('type, sign, add text, sign, change an earlier sign and delete a later one',()=>{
  const draft = new Draft()
  draft.edit('Good morning.')
  draft.newGesture(hit,[])
  const first=draft.active
  draft.edit(draft.text+' No coffee before 3:30.')
  draft.newGesture(hit,[])
  const second=draft.active
  draft.pick(2,first)
  assert.equal(draft.text,'Good morning. hungry No coffee before 3:30. hello')
  checkSpans(draft)
  assert.ok(draft.remove(second))
  assert.equal(draft.text,'Good morning. hungry No coffee before 3:30.')
  assert.ok(draft.detach(first))
  assert.equal(draft.blocks.length,0)
  assert.equal(draft.text,'Good morning. hungry No coffee before 3:30.')
})
test('taught phrases remain selectable, native signs insert words, tone is unchanged',()=>{
  const draft = new Draft()
  draft.tone='gentle'
  const custom='custom-abc123abc123'
  const saved=[{label:'water',text:'Water, please.',tone:'sad'},{label:custom,text:'Two cups, please.',tone:'happy'}]
  draft.edit('At 3:30, ')
  draft.newGesture({...hit,choices:[...hit.choices,{label:custom,score:.001}],embedding:[2,3],tone:'happy'},saved)
  draft.pick(1)
  assert.equal(draft.text,'At 3:30, water')
  draft.pick(3)
  assert.equal(draft.tone,'gentle')
  assert.equal(draft.text,'At 3:30, Two cups, please.')
  draft.edit(draft.text+'  No sugar. ')
  assert.deepEqual(draft.parts(),[{text:'At 3:30, '},{choices:[
    {label:custom,score:0},{label:'hello',score:.86},{label:'water',score:.11},{label:'hungry',score:.03}
  ]},{text:'  No sugar. '}])
  const clone=draft.clone()
  draft.blocks[0].embedding[0]=0
  draft.pick(0)
  assert.equal(clone.text,'At 3:30, Two cups, please.  No sugar. ')
  assert.equal(clone.blocks[0].index,3)
  assert.deepEqual(clone.blocks[0].embedding,[2,3])
  assert.equal(clone.tone,'gentle')
})
test('beforeinput offsets disambiguate pasted copies and repeated characters',()=>{
  const d=new Draft()
  d.newGesture(hit)
  d.edit('hello at 2, hello',{start:0,end:0})
  assert.ok(d.pick(1))
  assert.equal(d.text,'hello at 2, water')
  d.edit(d.text+' at 2, water',{start:d.text.length,end:d.text.length})
  assert.ok(d.pick(2))
  assert.equal(d.text,'hello at 2, hungry at 2, water')
  assert.deepEqual(changeRange('aa','a',{start:1,end:1,inputType:'deleteContentBackward'}),
    {start:0,end:1,inserted:0})
  assert.deepEqual(changeRange('aa','a',{start:1,end:1,inputType:'deleteContentForward'}),
    {start:1,end:2,inserted:0})
  const ambiguous=new Draft()
  ambiguous.newGesture(hit)
  ambiguous.edit('hello at 2, hello')
  assert.equal(ambiguous.pick(1),false)
  assert.equal(ambiguous.text,'hello at 2, hello')
})
test('manual edits release overlapping words only, including multiword range deletions',()=>{
  const d=new Draft()
  for(let i=0;i<4;i++) d.newGesture(hit)
  const [a,b,c,last]=d.blocks.map(v=>v.id)
  d.edit('hello heLo hello hello',{start:8,end:10})
  assert.deepEqual(d.blocks.map(v=>v.id),[a,c,last])
  assert.equal(d.pick(0,b),false)
  const str=d.text
  d.edit(str.slice(0,2)+'not 5'+str.slice(14),{start:2,end:14})
  assert.deepEqual(d.blocks.map(v=>v.id),[last])
  assert.equal(d.pick(1,last),true)
  assert.equal(d.text,'henot 5lo water')
  checkSpans(d)
})
test('late results insert before later typing, including Unicode, without swallowing letters',()=>{
  const d=new Draft()
  d.edit('I need')
  const at=d.text.length
  d.edit('I need at 8, please. 💧')
  assert.ok(d.newGesture({...hit,index:1},[],at))
  d.newGesture(hit)
  assert.equal(d.text,'I need water at 8, please. 💧 hello')
  assert.ok(d.remove(d.blocks[0].id))
  assert.equal(d.text,'I need at 8, please. 💧 hello')
  checkSpans(d)
  const first=new Draft()
  first.newGesture(hit)
  first.newGesture(hit)
  first.remove(first.blocks[0].id)
  assert.equal(first.text,'hello')
  first.edit('hello  ')
  first.newGesture(hit)
  first.remove()
  assert.equal(first.text,'hello  ')
})
test('low scores never add words until selected, merged high scores require review',()=>{
  const d=new Draft()
  d.edit('I cannot.')
  assert.equal(d.newGesture({...hit,uncertain:true,confident:false}),false)
  assert.equal(d.text,'I cannot.')
  assert.equal(d.blocks.length,0)
  assert.ok(d.newGesture({...hit,uncertain:true,confident:false,index:2}))
  assert.equal(d.text,'I cannot. hungry')
  assert.equal(d.blocks[0].question,false)
  assert.ok(d.newGesture({...hit,merged:true}))
  assert.ok(d.blocks[1].merged && d.blocks[1].question)
  d.pick(1)
  assert.equal(d.blocks[1].question,false)
  assert.ok(d.newGesture({...hit,confident:false}))
  assert.ok(d.blocks[2].question)
})
test('no truncation when a phrase will not fit',()=>{
  const d=new Draft()
  d.edit('x'.repeat(235))
  assert.equal(d.newGesture(hit,[]),false)
  assert.equal(d.text.length,235)
  const eight=new Draft()
  for(let i=0;i<8;i++) assert.ok(eight.newGesture(hit))
  assert.equal(eight.newGesture(hit),false)
  assert.equal(eight.blocks.length,8)
  eight.edit(eight.text.padEnd(240,'!'))
  const before=eight.clone()
  assert.equal(eight.pick(2),false)
  assert.equal(eight.edit(eight.text+'!'),false)
  assert.deepEqual(eight,before)
})
test('short interruptions do not end the gesture, long pauses do',()=>{
  const take = new Capture()
  let result
  for (let i=0;i<=26;i++) {
    const hands = i<15 && i!==8
    result = take.push({time:50*i,hands,points:i,tone:'happy'})
    if(i<26) assert.equal(result,undefined)
  }
  assert.equal(result.tone,'happy')
  assert.equal(result.fps,20)
  assert.ok(result.frames.length>=15)
})

test('flag a 300 ms gap only with 200 ms on both sides, or a motion over 2.2 seconds',()=>{
  function take(end,pause=Infinity,returnAt=Infinity) {
    const cap=new Capture()
    let result
    for (let time=0;time<=end+600;time+=10) {
      const hands=time<=end && (time<pause || time>=returnAt)
      result=cap.push({time,hands,points:time})
      if (time<end+600) assert.equal(result,undefined)
    }
    assert.equal(result.frames.at(-1),end+90)
    return result.merged
  }
  assert.equal(take(710,210,510),true)
  assert.equal(take(710,210,500),false)
  assert.equal(take(710,200,510),false)
  assert.equal(take(700,210,510),false)
  assert.equal(take(2200),false)
  assert.equal(take(2210),true)
})

// Stitch the same six landmark recordings into repeated, deliberately synthetic
// streams. Counts below test boundary handling, not generalization to signers.
function stream(order,gap) {
  const hands=[LEFT_HAND_START,RIGHT_HAND_START]
  const pieces=[]
  let cap=new Capture(),time=0
  const push=(points,at)=>{
    const up=hands.some(s=>Number.isFinite(points[s*3]) && Number.isFinite(points[s*3+1]))
    const result=cap.push({points,time:at+1,hands:up})
    if (result) {
      pieces.push(result)
      cap=new Capture()
    }
  }
  for (const [i,c] of order.entries()) {
    const start=time
    for (const frame of c.frames) {
      time=start+frame.time
      push(frame.points,time)
    }
    const idle=(order[i+1]??c).frames[0].points.slice()
    for (const s of hands) idle.fill(NaN,s*3,(s+21)*3)
    const stop=time+gap
    for (time+=33;time<stop;time+=33) push(idle,time)
  }
  if (cap.start!==null) {
    const last=cap.finish()
    if (last) pieces.push(last)
  }
  return pieces
}
test('96 well-separated signs stay separate, every 450 ms mix prompts review',async t=>{
  const clips=await getClips()
  let seed=11,normal=0,quiet=0,mixed=0,high=0,withheld=0
  const rnd=()=>(seed=seed*16807%2147483647)/2147483647
  for (const gap of [700,1200,450]) {
    for (let row=0;row<8;row++) {
      const order=clips.slice().sort(()=>rnd()-.5)
      const pieces=stream(order,gap)
      if (gap>600) {
        assert.equal(pieces.length,order.length)
        normal+=pieces.length
        assert.ok(pieces.every(p=>!p.merged))
        const p=pieces[order.findIndex(c=>c.label==='quiet')]
        const r=await recognize(p.frames,p.fps)
        assert.equal(r.choices[0].label,'quiet')
        quiet++
      } else {
        assert.ok(pieces.length>0 && pieces.length<order.length)
        for (const p of pieces) {
          assert.ok(p.merged)
          mixed++
          const r=await recognize(p.frames,p.fps)
          if (r.confident) high++
          const d=new Draft()
          assert.equal(d.newGesture({...r,merged:p.merged}),!r.uncertain)
          if (r.uncertain) {
            withheld++
            assert.equal(d.text,'')
          } else assert.ok(d.blocks[0].question)
        }
      }
    }
  }
  assert.equal(normal,96)
  assert.equal(quiet,16)
  assert.ok(high>0)
  t.diagnostic(normal+' separate, '+quiet+' quiet, '+mixed+' mixed flagged ('+high+
    ' initially high, '+withheld+' withheld)')
})
