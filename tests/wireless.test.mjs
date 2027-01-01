import {test} from 'node:test'
import assert from 'node:assert/strict'
import {wirelessStream,usingWireless} from '../public/wireless.mjs'
function mock(t){
  const result={stops:0,draws:0}
  const track={stop(){result.stops++}}
  const canvas={captureStream:()=>({getTracks:()=>[track]}),getContext:()=>({drawImage(){result.draws++}})}
  const original=globalThis.fetch
  globalThis.document={createElement:()=>canvas}
  globalThis.createImageBitmap=async()=>({width:960,height:540,close(){}})
  t.after(()=>{globalThis.fetch=original;delete globalThis.document;delete globalThis.createImageBitmap})
  return result
}
test('non-local sessions leave wireless off',()=>assert.equal(usingWireless(),false))
test('wireless fetch is cancelled after closing',async t=>{
  const result=mock(t), calls=[]
  globalThis.fetch=async(url,opts)=>{
    calls.push(url)
    if(calls.length===1)return new Response('jpeg',{headers:{'X-Frame':'42'}})
    return new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(Error())))
  }
  const c=new AbortController()
  await wirelessStream(c.signal,assert.fail)
  c.abort()
  assert.deepEqual(calls,['/wireless/frame/0','/wireless/frame/42'])
  assert.deepEqual(result,{stops:1,draws:1})
})
test('cancelled start requests no frames',async t=>{
  mock(t)
  globalThis.fetch=assert.fail
  await assert.rejects(wirelessStream(AbortSignal.abort(),assert.fail),{name:'AbortError'})
})
