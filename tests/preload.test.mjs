import {test} from 'node:test'
import assert from 'node:assert/strict'
import {access} from 'node:fs/promises'
import {createPreloader} from '../public/preload.mjs'

test('Camera files come first, each file is fetched once and exists', async () => {
  const seen=[]
  const preload=createPreloader(async file=>{seen.push(file)},{})
  await Promise.all([preload(),preload()])
  await preload()
  assert.equal(seen.length,4)
  assert.ok(seen.slice(0,2).every(file=>file.startsWith('vision/')))
  for(const file of seen) await access(new URL('../public/'+file,import.meta.url))
})
test('Whole sentences need the camera files only', async () => {
  const seen=[]
  await createPreloader(async file=>{seen.push(file)},{})({signs:false})
  assert.equal(seen.length,2)
  assert.ok(seen.every(file=>file.startsWith('vision/')))
})
test('The samples need the sign files only, and opening a camera later adds the rest', async () => {
  const seen=[]
  const preload=createPreloader(async file=>{seen.push(file)},{})
  await preload({camera:false})
  assert.equal(seen.length,2)
  assert.ok(seen.every(file=>file.startsWith('asl/')))
  await preload()
  assert.equal(seen.length,4)
})
test('Nothing is fetched early on a very slow connection or with Data Saver', async () => {
  for(const connection of [{saveData:true},{effectiveType:'2g'},{effectiveType:'slow-2g'}]){
    let calls=0
    await createPreloader(async ()=>{calls++},connection)()
    assert.equal(calls,0)
  }
})
test('A failed download stays quiet and can be tried again', async () => {
  let calls=0
  const preload=createPreloader(async ()=>{if(++calls<=2)throw new Error('offline')},{})
  await preload({signs:false})
  await preload({signs:false})
  assert.equal(calls,4)
})
