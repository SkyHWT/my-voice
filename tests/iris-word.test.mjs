import test from 'node:test'
import assert from 'node:assert/strict'
import {SignClips,oneWord,sameChoice} from '../public/iris-word.mjs'

test('one sign gives a word. A sentence is never offered as one',()=>{
  for(const [said,word] of [['Hello.','Hello'],['  Thank   you! ','Thank you'],['“Water.”','Water'],['I don’t know.','I don’t know'],['It\'s 10.','It\'s 10'],
    ['','' ],['...',''],[null,''],[undefined,''],['We are going to the store now.',''],['a'.repeat(41),'']])assert.equal(oneWord(said),word)
})

test('the same meaning is found among our own choices and a "not" is never lost',()=>{
  const choices=[['sad','I feel sad.'],['thirsty','I\'m thirsty.'],['water','water'],['custom-1','See you at the café']]
  assert.equal(sameChoice('Water',choices),2)
  assert.equal(sameChoice('The water',choices),2)
  assert.equal(sameChoice('I’m thirsty',choices),1)
  assert.equal(sameChoice('Thirsty',choices),1)
  for(const other of ['Not thirsty','I\'m not sad','waters','help','','I am'])assert.equal(sameChoice(other,choices),-1,other)
  assert.equal(sameChoice('no',[['no',undefined],['not','not']]),0)
})

function recorders(mime='video/mp4'){
  const made=[]
  class Recorder{
    static isTypeSupported(type){return type===mime}
    constructor(stream,options){Object.assign(this,{stream,options,state:'inactive'});made.push(this)}
    start(){this.state='recording'}
    stop(){
      assert.equal(this.state,'recording')
      this.state='inactive'
      queueMicrotask(()=>{this.ondataavailable({data:new Blob(['clip '+made.indexOf(this)])});this.onstop()})
    }
  }
  return {made,Recorder}
}

test('a clip holds the pause before the sign, ends with it, and quiet moments are dropped',async()=>{
  const {made,Recorder}=recorders(), track={readyState:'live'}
  let time=0
  const clips=new SignClips({getVideoTracks:()=>[track]},{Recorder,Stream:class{constructor(tracks){this.tracks=tracks}},now:()=>time})
  const running=()=>made.filter(recorder=>recorder.state==='recording').map(recorder=>made.indexOf(recorder))
  assert.deepEqual(made[0].stream.tracks,[track])
  for(time=100;time<1500;time+=100)clips.frame(false)
  assert.deepEqual(running(),[0])
  for(;time<6100;time+=100)clips.frame(false)
  // Started at 4500 and 6000. The older one has the pause.
  assert.deepEqual(running(),[3,4])
  for(;time<=8000;time+=100)clips.frame(true)
  assert.deepEqual(running(),[3])
  time=8600
  const first=await clips.cut()
  assert.equal(first.ms,4100)
  assert.equal(await first.blob.text(),'clip 3')
  assert.equal(first.blob.type,'video/mp4')
  assert.deepEqual(running(),[5])
  time=8900
  assert.equal(await clips.cut(),null,'under half a second is never sent')
  // The camera closes straight after the last sign.
  time=10000
  const last=clips.cut()
  clips.stop()
  assert.equal((await last).ms,1100)
  assert.deepEqual(running(),[])
  assert.equal(clips.cut(),null)
  clips.frame(false)
})

test('a browser that cannot record leaves single signs as they were',()=>{
  const {made,Recorder}=recorders('none'), clips=new SignClips({getVideoTracks:()=>[{readyState:'live'}]},{Recorder,Stream:class{}})
  clips.frame(true)
  assert.equal(clips.cut(),null)
  clips.stop()
  assert.equal(made.length,0)
})
