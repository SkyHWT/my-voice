import test from 'node:test'
import assert from 'node:assert/strict'
import { getClips } from '../public/recognition.mjs'
import { track, vary, measure, candidate, evaluate } from './gesture-stress.mjs'

test('stress needs two clean signs and a clear winner, independent of order',()=>{
  const plain = {ms:500,span:.25}, long = {...plain,ms:800}, big = {...plain,span:.5}
  assert.equal(candidate([long]),null)
  assert.equal(candidate([long,null]),null)
  assert.equal(candidate([plain,plain]),null)
  assert.equal(candidate([long,big]),null)
  assert.equal(candidate([plain,{...long,ms:799}]),null)
  assert.equal(candidate([plain,long]),1)
  assert.equal(candidate([big,plain,plain]),0)
  assert.equal(candidate([plain,plain,big]),2)
  assert.equal(candidate([long,plain],true),null)
})

test('wrist excursion is invariant to camera zoom and follows synthetic movement only',async()=>{
  for (const {frames} of await getClips()) {
    const path = frames.map(track)
    const base = measure(path)
    const zoom = frames.map(({time,points})=>track({time,points:points.map(x=>.8*x+.1)}))
    assert.ok(Math.abs(measure(zoom).span-base.span)<1e-5)
    for (const f of [1.3,1.6,2]) {
      const big = measure(vary(path,1,f))
      assert.ok(Math.abs(big.span/base.span-f)<1e-10)
      assert.equal(big.ms,base.ms)
      const long = measure(vary(path,f,1))
      if (!long) {
        assert.equal(f,2) // some doubled clips require a merged-sign review
        continue
      }
      assert.ok(Math.abs(long.ms/base.ms-f)<1e-10)
      assert.equal(long.span,base.span)
    }
  }
})

test('all six examples, all unique pairs and all nine variations stay in the audit',async()=>{
  const {gate,samples,primary,omitOne,triples,requireBoth} = await evaluate()
  assert.equal(new Set(samples.map(s=>s.label)).size,6)
  assert.equal(primary.negativeCount,15)
  assert.equal(primary.falsePrompts,9)
  assert.equal(gate,'reject')
  assert.ok(omitOne.every(s=>s.negativeCount===10 && s.falsePrompts>1))
  assert.equal(triples.negativeCount,20)
  assert.equal(triples.falsePrompts,15)
  assert.equal(requireBoth.falsePrompts,1)
  for (const result of [primary,triples,requireBoth]) {
    assert.equal(Object.keys(result.positives).length,9)
    for (const {correct,wrong,silent} of Object.values(result.positives))
      assert.equal(correct+wrong+silent,result.trialsPerChange)
  }
  assert.deepEqual(Object.values(primary.positives).map(p=>p.correct),[12,13,18,15,14,21,12,15,17])
})
