import {test} from 'node:test'
import assert from 'node:assert/strict'
import {analyze,draw} from '../public/prosody.mjs'

// Continuous calibration signals only. Frequency changes linearly over time.
const sweep=(start,end=start,rate=24000,ms=500,level=.25)=>{
  const seconds=ms/1000
  return Float32Array.from({length:Math.round(seconds*rate)},(_,i)=>{
    const t=i/rate
    return level*Math.sin(2*Math.PI*(start*t+(end-start)*t*t/(2*seconds)))
  })
}
function near(value,target,tolerance=2){
  assert.ok(Math.abs(value-target)<=tolerance, value+' differs from '+target)
}

test('pitch and RMS level are measured at speech and browser sample rates',()=>{
  for(const rate of [8000,16000,24000,44100,48000]){
    const samples=sweep(215,215,rate)
    const result=analyze(samples,rate)
    const voiced=result.points.filter(p=>p.hz!==null)
    assert.ok(voiced.length>80)
    for(const p of voiced)near(p.hz,215)
    near(voiced[20].db,20*Math.log10(.25/Math.sqrt(2)),.4)
    assert.equal(result.durationMs,500)
    assert.equal(result.ending.direction,'level')
    assert.equal(result.focusMs,null)
  }
})

test('last word direction comes from audio, including opposite sweeps at identical lengths',()=>{
  for(const [a,b,direction] of [[185,300,'rising'],[300,185,'falling']]){
    const timing={words:[[0,125],[125,500]],focus:1}
    const result=analyze(sweep(a,b),24000,timing)
    assert.equal(result.focusMs,375)
    assert.equal(result.ending.direction,direction)
    near(result.ending.startHz,a+.37*(b-a),5)
    near(result.ending.endHz,a+.84*(b-a),5)
  }
})

test('a measured pause splits two voiced words and does not invent pitch',()=>{
  const audio=new Float32Array(24000*1.55)
  audio.set(sweep(240))
  audio.set(sweep(200),24000*1.05)
  const result=analyze(audio,24000,{words:[[0,500],[1050,1550]],focus:0})
  assert.equal(result.pauses.length,1)
  near(result.pauses[0].durationMs,550,12)
  assert.ok(result.points.filter(p=>p.ms>510 && p.ms<1040).every(p=>p.hz===null))
  assert.equal(result.ending.direction,'level')
  assert.equal(result.focusMs,500)
  near(result.ending.endHz,200)
})

test('unknown timings, silence and unvoiced frames stay unmarked',()=>{
  const blank=analyze(new Float32Array(24000),24000,{words:[null,[100,10],[10,2000]],focus:1})
  assert.equal(blank.ending.direction,'unknown')
  assert.ok(blank.points.every(p=>p.hz===null))
  assert.deepEqual(blank.words,[null,null,null])
  assert.deepEqual(blank.pauses,[])
  assert.equal(blank.focus,null)
  let seed=17
  const noise=Float32Array.from({length:12000},()=>((seed=seed*16807%2147483647)/2147483647)-.5)
  assert.ok(analyze(noise,24000).points.every(p=>p.hz===null))
  assert.equal(analyze(sweep(180),24000,{words:[null,[100,350]],focus:1}).focusMs,250)
  assert.throws(()=>analyze(noise,0),RangeError)
})

class Element {
  constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.attrs={}}
  append(...nodes){this.children.push(...nodes)}
  replaceChildren(...nodes){this.children=nodes}
  setAttribute(k,v){this.attrs[k]=v}
}
test('comparison uses shared axes, marks the measured word and highlights only playback',t=>{
  const original=globalThis.document
  t.after(()=>{if(original===undefined)delete globalThis.document; else globalThis.document=original})
  globalThis.document={createElement:tag=>new Element(tag),createElementNS:(_,tag)=>new Element(tag)}
  const container=new Element('div')
  const items=['happy','playful','sad'].map((tone,i)=>({
    tone,text:'Test again.',analysis:analyze(sweep(210,210,24000,500+250*i,.05*(i+1)),
      24000,{words:[[0,200],[200,500+250*i]],focus:0})
  }))
  draw(container,items,'playful')
  assert.deepEqual(container.children.map(f=>f.dataset.tone),['happy','playful','sad'])
  assert.deepEqual(container.children.map(f=>f.className==='playing'),[false,true,false])
  const widths=[]
  for(const fig of container.children){
    const [cap,svg]=fig.children
    assert.equal(cap.tag,'figcaption')
    assert.ok(cap.children.some(el=>el.textContent.includes('200 ms')))
    assert.equal(svg.attrs.role,'img')
    assert.match(svg.attrs['aria-label'],/Emphasis on Test lasts 200 milliseconds/)
    assert.match(svg.attrs['aria-label'],/210 to 210 hertz/)
    const band=svg.children.find(el=>el.attrs.class==='focus-band')
    near(Number(band.attrs.width),472*.2,.1)
    const path=svg.children.find(el=>el.tag==='path')
    assert.match(path.attrs.d,/^M[\d.]+ [\d.]+L/)
    widths.push(Number(path.attrs['stroke-width']))
  }
  assert.ok(widths[2]>widths[0])
  draw(container,items)
  assert.ok(container.children.every(f=>f.className!=='playing'))
  draw(container,[])
  assert.equal(container.children.length,0)
})
