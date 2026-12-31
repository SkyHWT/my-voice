import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assembleFrame, confidentMatch, decideBuiltin, getClips, makePrototype, recognize, signingFrames, withTaught } from '../public/recognition.mjs'
import { LEFT_HAND_START as left, RIGHT_HAND_START as right, N_HAND } from '../public/asl/vendor/gesturesign/landmarks.js'
import { PHRASES, SCENES, SIGNS, TONES, lookup } from '../public/phrases.mjs'
import { GUIDE, band, dictionary } from '../public/guide.mjs'
import words from '../public/asl/words.json' with { type:'json' }

const aliases = new Map([['shh','quiet'],['nap','sleep'],['kitty','cat'],['wake','awake']])

test('the five practice signs end with the three-expression exercise',()=>{
  assert.deepEqual(GUIDE.map(([word,,page])=>[word,page]),[
    ['thirsty','t/thirsty'],['sad','s/sad'],['where','w/where'],
    ['water','w/water'],['thank you','t/thankyou']])
  assert.ok(GUIDE.every(([word,text])=>words.includes(word) && text.trim()))
  assert.match(GUIDE.at(-1)[1],/Try it with three different faces\./)
})

test('each of 250 classes can become an editable word with a dictionary link',()=>{
  assert.deepEqual(SIGNS.map(x=>x.label),words)
  assert.equal(new Set(words).size,250)
  const exceptions={'we / us':'we','mine / my':'my','he / she / it':'he',
    'call (on phone)':'call','glass / window':'window',owie:'hurt',potty:'bathroom',shh:'quiet'}
  const counts={high:0,mid:0,low:0}
  for(const sign of SIGNS){
    const {label,word,top1}=sign
    assert.ok(label.trim() && word.trim() && sign.lookup.trim())
    assert.equal(lookup(label),exceptions[label] ?? label)
    assert.equal(word,lookup(label))
    assert.equal(sign.lookup,label==='potty' ? label : word)
    assert.equal(dictionary(sign.lookup),'https://www.signingsavvy.com/search/'+encodeURIComponent(sign.lookup))
    assert.ok(top1>=0 && top1<=1)
    counts[band(top1)[0]]++
    const result=decideBuiltin(words.map(w=>({label:w,score:w===label?1:0})))
    assert.equal(result.choices[0].label,aliases.get(label) ?? label)
    assert.ok(result.choices.some(c=>c.label===label))
    assert.ok(result.confident && !result.uncertain && !result.outside)
  }
  assert.deepEqual(counts,{high:100,mid:90,low:60})
  assert.deepEqual([.8,.6,.5999].map(v=>band(v)[1]),['Reads well','Check it','Often confused'])
})

test('three confidence bands use inclusive thresholds and preserve the top three',()=>{
  function check(a,b){
    const result=decideBuiltin(['hello','smile','water','green','blue'].map((label,i)=>
      ({label,score:[a,b][i] ?? (1-a-b)/3})))
    assert.equal(result.choices.length,3)
    return [result.confident,result.uncertain]
  }
  assert.deepEqual(check(.5,.3),[true,false])
  assert.deepEqual(check(.5,.301),[false,false])
  assert.deepEqual(check(.49,.27),[false,false])
  assert.deepEqual(check(.29,.27),[false,false])
  assert.deepEqual(check(.2899,.27),[false,true])
})

test('aliases combine before ranking but stay individually selectable',()=>{
  for(const [label,main] of aliases){
    const result=decideBuiltin([{label:'water',score:.31},{label,score:.28},
      {label:main,score:.24},{label:'police',score:.17}])
    assert.equal(result.confident,true)
    assert.deepEqual(result.choices.map(c=>c.label),[main,'water','police',label])
    assert.equal(result.choices[0].score,.52)
    assert.equal(result.choices[3].score,.28)
  }
})

test('all sixteen confusion directions add a fourth option only when missing',()=>{
  const pairs={snack:'lamp',wait:'finger',cheek:'cry',lips:'mouth',boy:'brother',duck:'goose',
    bed:'grass',ear:'hear',please:'mine / my',chin:'say',rain:'alligator',alligator:'cloud',
    pen:'pencil',pencil:'pen',stay:'that',that:'stay'}
  for(const [label,partner] of Object.entries(pairs)){
    const check=(p)=>decideBuiltin([{label,score:.56},{label:'water',score:.23},
      {label:'green',score:.21-p},{label:partner,score:p}]).choices
    assert.deepEqual(check(.04).map(c=>c.label),[label,'water','green',partner])
    assert.equal(check(.04)[3].score,.04)
    assert.deepEqual(check(.15).map(c=>c.label),[label,'water',partner])
  }
})
test('personal cosine thresholds are inclusive', () => {
  assert.equal(confidentMatch([]), false)
  assert.equal(confidentMatch([{ score: 0.6999 }, { score: 0.1 }]), false)
  assert.equal(confidentMatch([{ score: 0.7 }, { score: 0.5 }]), true)
  assert.equal(confidentMatch([{ score: 0.7 }, { score: 0.501 }]), false)
  assert.equal(Object.keys(PHRASES).length, 20)
})

test('a taught gesture is listed, put first or trusted by how close it is', () => {
  const mine='custom-000000000001', other='custom-000000000002'
  const words=(change={})=>({outside:false,confident:true,uncertain:false,source:'GestureSign',...change,
    choices:[{label:'water',score:.6},{label:'drink',score:.2},{label:'milk',score:.1}]})
  // `word` is how close the best word is, on the same scale.
  const place=(personal,word,builtin=words())=>{
    const r=withTaught(builtin,personal.map(([label,score])=>({label,score})),word)
    return {...r,order:r.choices.map(c=>c.label)}
  }
  assert.deepEqual(withTaught(words(),[],.3),words())
  assert.deepEqual(withTaught(words(),[{label:mine,score:.39}],0),words())

  const listed=place([[mine,.4]],.35)
  assert.deepEqual(listed.order,['water',mine,'drink','milk'])
  assert.equal(listed.confident,true)
  assert.equal(listed.source,'GestureSign')
  assert.deepEqual(place([[mine,.6]],.51).order,['water',mine,'drink','milk'],'a word almost as close stays first')

  const review=place([[mine,.5]],.4)
  assert.deepEqual(review.order,[mine,'water','drink'])
  assert.equal(review.confident,false)
  assert.equal(review.source,'personal')
  assert.equal(place([[mine,.64]],.4).confident,false)
  assert.equal(place([[mine,.65]],.4).confident,true)
  assert.equal(place([[mine,.7],[other,.49]],.4).confident,true)
  const rival=place([[mine,.7],[other,.52]],.4)
  assert.equal(rival.confident,false)
  assert.deepEqual(rival.order,[mine,other,'water'])

  // Arms on their way up or down count only when they are very close to a taught gesture.
  assert.equal(place([[mine,.69]],.4).matched,false)
  assert.equal(place([[mine,.7]],.4).matched,true)
  assert.equal(place([[mine,.7]],.65).matched,false)

  // An unsure word is not in the message yet, so the closest option comes first.
  const guess=words({confident:false,uncertain:true})
  assert.deepEqual(place([[mine,.45]],.42,guess).order,[mine,'water','drink','milk'])
  assert.deepEqual(place([[mine,.45]],.46,guess).order,['water',mine,'drink','milk'])
  assert.equal(place([[mine,.45]],.42,guess).uncertain,true)
  assert.equal(place([[mine,.55]],.42,guess).uncertain,false)

  // How someone signs a word can be learned too. It is never listed twice.
  const learned=place([['water',.7]],.5,words({confident:false}))
  assert.deepEqual(learned.order,['water','drink','milk'])
  assert.equal(learned.confident,true)
  assert.deepEqual(place([['milk',.45]],.4).order,['water','milk','drink'])
})

test('empty, malformed, too brief and handless clips cannot trigger a phrase', async () => {
  const blank = assembleFrame({ hands: [] })
  assert.equal(blank.length, 543 * 3)
  await assert.rejects(recognize([]))
  await assert.rejects(recognize(Array(30).fill(blank)), /hands/)
  await assert.rejects(recognize(Array(30).fill(new Float32Array(9))), /read/)
  const frames = Array(30).fill(new Float32Array(543 * 3))
  for (const fps of [0, NaN, Infinity, -10, 500, 1]) await assert.rejects(recognize(frames, fps))
  await assert.rejects(recognize(frames.slice(0, 4)), /slowly/)
})

test('real WASM session reads six landmark samples using the full vocabulary', async t => {
  const previousFetch = globalThis.fetch
  globalThis.fetch = () => { throw new Error('Unexpected network access') }
  t.after(() => { globalThis.fetch = previousFetch })
  const replays = await getClips()
  const predict = label => {
    const { frames, fps } = replays.find(c => c.label === label)
    return recognize(frames.map(f => f.points), fps)
  }
  const [hello, police, quiet] = await Promise.all(['hello', 'police', 'quiet'].map(predict))
  for (const [label, result] of [['hello', hello], ['police', police]]) {
    assert.equal(result.raw.label, label)
    assert.equal(result.choices[0].label, label)
    assert.equal(result.outside, false)
    assert.equal(result.confident, true)
    assert.equal(result.choices.length, 3)
    assert.equal(new Set(result.choices.map(c => c.label)).size, 3)
    assert.ok(result.choices.every(({ label, score }, i, list) =>
      words.includes(label) && score > 0 && score <= (i ? list[i - 1].score : 1)))
    assert.equal(result.choices[0].score, result.raw.score)
    assert.equal(result.embedding.length, 128)
    assert.ok(result.embedding.every(Number.isFinite))
    t.diagnostic(label + ' • full ' + result.raw.score.toFixed(4) +
      ' • list ' + result.choices[0].score.toFixed(4))
  }
  assert.notDeepEqual(hello.embedding, police.embedding)
  assert.equal(quiet.raw.label, 'shh')
  assert.ok(quiet.raw.score >= 0.7)
  assert.equal(quiet.outside, false)
  assert.equal(quiet.choices[0].label,'quiet')
  assert.ok(quiet.choices.some(c=>c.label==='shh'))
  assert.equal(quiet.confident, true)
  for(const name of ['blue','giraffe','smile']){
    const r=await predict(name)
    assert.deepEqual([r.outside,r.confident,r.uncertain,r.choices[0].label],[false,name!=='smile',false,name])
    assert.equal(r.source,'GestureSign')
    t.diagnostic(name+' · full '+r.raw.score.toFixed(4))
  }
  t.diagnostic('quiet • full ' + quiet.raw.label + ' ' + quiet.raw.score.toFixed(4) + ' • merged '+quiet.choices[0].score.toFixed(4))
})

test('every sample scene is read with confidence, even with fewer frames or a cut end', async () => {
  const clips = await getClips()
  assert.equal(SCENES.length, 7)
  assert.equal(new Set(SCENES.map(s => s.scene)).size, 7)
  assert.equal(new Set(SCENES.map(s => s.text)).size, 7)
  for (const { label, scene, text, tone, ways, mood } of SCENES) {
    // The button must not give away the word before the model reads it.
    assert.ok(!scene.toLowerCase().includes(label), scene)
    // The suggested tone is one of three different feelings.
    assert.ok(ways.length === 3 && new Set(ways).size === 3 && ways.includes(tone) && ways.every(way => TONES.includes(way)))
    assert.ok(mood.endsWith('?'))
    assert.ok(text.length <= 240)
    const { frames, fps } = clips.find(c => c.label === label), points = frames.map(f => f.points)
    for (const [data, rate] of [[points, fps], [points.filter((_, i) => i % 2 === 0), fps / 2],
      [points.slice(0, Math.round(points.length * .88)), fps]]) {
      const result = await recognize(data, rate)
      assert.deepEqual([result.choices[0].label, result.confident], [label, true])
    }
  }
})

test('three recordings contribute equally to a single normalized prototype', () => {
  const axis = i => Array.from({ length: 128 }, (_, j) => i === j ? i+1 : 0)
  const takes = [axis(0), axis(1), Float32Array.from(axis(2))]
  const vector = makePrototype(takes)
  assert.ok(Array.isArray(vector))
  assert.equal(vector.length, 128)
  assert.ok(Math.abs(Math.hypot(...vector) - 1) < 1e-10)
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(vector[i] - 1 / Math.sqrt(3)) < 1e-10)
  assert.deepEqual(takes[1], axis(1))
  assert.throws(() => makePrototype(takes.slice(1)), /three/)
  for (const invalid of [null, [], axis(-1), Array(128), Array(128).fill('2'), Array(128).fill(NaN)]) {
    assert.throws(() => makePrototype([takes[0], takes[1], invalid]), /take/)
  }
})

// Change playback speed through the source FPS and move the signer closer or
// farther from the lens. These are transformations of the same recordings,
// not independent trials or a test of generalization to new people.
function variant(clip, speed, scale, saved = []) {
  const frames = clip.frames.map(({ points }) =>
    points.map((x, i) => i % 3 === 2 ? x : 0.5 + (x - 0.5) * scale))
  return recognize(frames, clip.fps * speed, saved)
}

test('teaching replay wiring: three signs, changed speed and scale, then mixed recognition', async t => {
  const clips = Object.fromEntries((await getClips()).map(c => [c.label, c]))
  const sources = ['blue', 'quiet', 'giraffe']
  const personal = []
  for (const name of sources) {
    const takes = await Promise.all([[1, 1], [0.85, 0.9], [1.15, 1.1]].map(([speed, scale]) =>
      variant(clips[name], speed, scale)))
    assert.equal(takes[0].choices[0].label,name)
    personal.push({
      label: 'custom-' + personal.length.toString(16).padStart(12, '0'),
      text: 'My message ' + personal.length, tone: 'calm',
      vector: makePrototype(takes.map(r => r.embedding))
    })
  }
  const saved = JSON.parse(JSON.stringify([{ label: 'hello', text: 'Hi!', tone: 'happy' }, ...personal]))
  for (const [i, name] of sources.entries()) {
    const result = await variant(clips[name], 1.05, 0.95, saved)
    assert.equal(result.outside, false)
    assert.equal(result.confident, true)
    assert.equal(result.choices.length, 3)
    assert.equal(result.choices[0].label, personal[i].label)
    assert.equal(result.source,'personal')
    t.diagnostic(name + ' • custom similarity ' + result.choices[0].score.toFixed(4))
  }
  for (const name of ['hello', 'police']) {
    const result = await variant(clips[name], 1, 1, saved)
    assert.equal(result.confident, true)
    assert.equal(result.choices[0].label, name)
  }
  const stranger = await variant(clips.smile, 1, 1, saved)
  assert.ok(stranger.choices.every(c => words.includes(c.label)))
  // Removing one personal gesture must restore the built-in result.
  const removed = await variant(clips.quiet, 1, 1, saved.filter(x => x.label !== personal[1].label))
  assert.equal(removed.choices[0].label,'quiet')
  assert.equal(removed.source,'GestureSign')
})

test('taught gestures are compared by the middle of a recording, words by all of it', async () => {
  const hand=j=>[left,right].some(start=>j>=3*start && j<3*(start+N_HAND))
  for(const clip of await getClips()){
    const frames=clip.frames.map(f=>f.points), edge=Math.floor(frames.length/10)
    // The same sign, with the hands coming up from and going back to a lower place.
    const moved=frames.map((f,i)=>i<edge || i>=frames.length-edge ? f.map((v,j)=>hand(j) && j%3===1 ? v+.3 : v) : f)
    const [before,after]=await Promise.all([frames,moved].map(f=>recognize(f,clip.fps)))
    assert.deepEqual(after.embedding,before.embedding,clip.label)
    assert.notEqual(after.raw.score,before.raw.score,clip.label)
    assert.ok(Math.abs(Math.hypot(...after.embedding)-1)<1e-9)
  }
})

test('close prototypes prompt review, malformed or unrelated records cannot hijack a sign', async () => {
  const clip = (await getClips()).find(c => c.label === 'quiet')
  const { embedding: vector } = await variant(clip, 1, 1)
  const a = 'custom-1f2030405060', b = 'custom-aabbccddeeff'
  const result = await variant(clip, 1, 1, [{ label: a, vector }, { label: b, vector }])
  assert.equal(result.outside, false)
  assert.equal(result.confident, false)
  assert.deepEqual(result.choices.slice(0, 2).map(c => c.label), [a, b])
  const learned=await variant(clip,1,1,[{label:'snack',vector}])
  assert.equal(learned.choices[0].label,'snack')
  assert.equal(learned.choices[3].label,'lamp')
  assert.equal(learned.source,'personal')
  const invalid = [null, { label: 'unknown', vector }, { label: 'custom-xyz', vector },
    { label: a, vector: vector.slice(1) }, { label: a, vector: Array(128).fill(Infinity) },
    { label: b, vector: vector.map(x => -x) }]
  assert.equal((await variant(clip, 1, 1, invalid)).choices[0].label,'quiet')
})


test('a separated stationary hand cannot steal a gesture when the active wrist drops out',async()=>{
  for(const clip of await getClips()) {
    const original=clip.frames.map(f=>f.points)
    const rest=original.some(f=>Number.isFinite(f[3*left]))?right:left
    const two=original.map((frame,i)=>{
      const copy=frame.slice()
      for(let k=0;k<N_HAND;k++)copy.set([rest===left ? .91 : .09,.90+(i%3)*.001,0],3*(rest+k))
      return copy
    })
    const untouched=two.map(f=>f.slice())
    assert.equal(signingFrames(original),original)
    const cleaned=signingFrames(two)
    assert.notEqual(cleaned,two)
    assert.deepEqual(two,untouched)
    assert.deepEqual(await recognize(two,clip.fps),await recognize(original,clip.fps))
  }
})

test('keep two tracks for contact, active fingers, unreliable motion and insufficient overlap',()=>{
  function pair(change){
    const frames=Array.from({length:16},(_,i)=>{
      const f=assembleFrame({hands:[]})
      for(let k=0;k<N_HAND;k++){
        f.set([.25,.6,0],3*(left+k))
        f.set([.52+i*.01,.5,0],3*(right+k))
      }
      change(f,i)
      return f
    })
    assert.equal(signingFrames(frames),frames)
  }
  pair((f,i)=>{if(i===5||i===7)f.set([.25,.60,0],3*(right+8))})
  pair((f,i)=>{f[3*(left+8)]+=.008*i})
  pair((f,i)=>{f.fill(.25,3*right,3*(right+N_HAND));if(i===7)f[3*right]=.9})
  pair((f,i)=>{if(i<12)f.fill(NaN,3*right,3*(right+N_HAND))})
  pair(f=>{f[3*(left+4)]=NaN})
})
