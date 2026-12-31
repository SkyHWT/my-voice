import {test} from 'node:test'
import assert from 'node:assert/strict'
import {cameraRequest,cameraChoices,createCameraSource,watchCamera} from '../public/camera-source.mjs'

const tick=()=>new Promise(r=>setImmediate(r))
const usb={kind:'videoinput',deviceId:'usb-device',label:'External camera'}
const phone={kind:'videoinput',deviceId:'phone-device',label:'Back camera'}
const trackFor=id=>Object.assign(new EventTarget(),{
  id,stopped:false,muted:false,readyState:'live',stop(){this.stopped=true},
  getSettings(){return {deviceId:this.id}}
})

function environment(t,permission='granted'){
  const media=Object.assign(new EventTarget(),{
    requests:[],enumerations:0,devices:[usb,phone],
    async enumerateDevices(){this.enumerations++;return this.devices},
    async getUserMedia(request){
      this.requests.push(request)
      const track=this.track=trackFor(this.override||request.video.deviceId?.exact||'phone-device')
      return {getTracks:()=>[track],getVideoTracks:()=>[track]}
    }
  })
  const nav={mediaDevices:media,permissions:{query:async()=>({state:permission})}}
  const originals=['navigator','Option'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)])
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:nav})
  globalThis.Option=class{constructor(text,value){Object.assign(this,{text,value})}}
  t.after(()=>{for(const [key,descriptor] of originals){
    if(descriptor)Object.defineProperty(globalThis,key,descriptor)
    else delete globalThis[key]
  }})
  const dialog=new EventTarget()
  const select={closest:()=>dialog,isConnected:true,replaceChildren(...options){this.options=options}}
  const note={}
  let changes=0
  const source=createCameraSource(()=>changes++)
  const bind=async()=>{source.bind(select,note);await tick()}
  const choose=index=>{select.selectedIndex=index;select.onchange()}
  return {media,select,note,source,bind,choose,dialog,nav,changes:()=>changes}
}

test('No early camera or microphone requests, even when the permissions API is absent',async t=>{
  const e=environment(t,'prompt')
  await e.bind()
  assert.equal(e.select.disabled,true)
  delete e.nav.permissions
  await e.bind()
  assert.equal(e.media.enumerations,0)
  assert.deepEqual(e.media.requests,[])
  await e.source.request()
  await tick()
  assert.equal(e.media.requests.length,1)
  assert.equal(e.media.requests[0].audio,false)
  assert.equal(e.media.requests[0].video.facingMode,'user')
  assert.equal(e.select.options.length,3)
})

test('Only uniquely identifiable video inputs are listed, with no IDs as display labels',()=>{
  assert.deepEqual(cameraChoices([usb,{...usb},{kind:'audioinput',deviceId:'mic'},
    {kind:'videoinput',deviceId:''},{...phone,label:''}]),[
    {id:usb.deviceId,label:usb.label},{id:phone.deviceId,label:'Camera 2'}])
  assert.deepEqual(cameraRequest(usb.deviceId).video.deviceId,{exact:usb.deviceId})
  assert.equal(cameraRequest(usb.deviceId).video.facingMode,undefined)
})

test('Switching does not open a stream, ignores stale enumeration and never falls back silently',async t=>{
  const e=environment(t)
  await e.bind()
  e.choose(1)
  assert.equal(e.changes(),1)
  assert.equal(e.media.requests.length,0)
  assert.equal(e.select.options[1].value.includes(usb.deviceId),false)
  const late=Promise.withResolvers()
  e.media.devices=late.promise
  e.media.dispatchEvent(new Event('devicechange'))
  await tick()
  e.media.devices=[phone]
  e.media.dispatchEvent(new Event('devicechange'))
  await tick()
  late.resolve([usb,phone])
  await tick()
  assert.match(e.note.textContent,/Reconnect/)
  assert.match(e.select.options[e.select.selectedIndex].text,/unavailable/)
  e.media.override=phone.deviceId
  await assert.rejects(e.source.request(),{name:'OverconstrainedError'})
  assert.equal(e.media.track.stopped,true)
  assert.equal(e.media.requests.length,1)
  assert.deepEqual(e.media.requests[0].video.deviceId,{exact:usb.deviceId})
  e.choose(0)
  await e.source.request()
  assert.equal(e.media.requests[1].video.deviceId,undefined)
})

test('Changing device order keeps the selected camera and closing settings removes listeners',async t=>{
  const e=environment(t)
  await e.bind()
  e.choose(2)
  e.media.devices=[phone,usb]
  e.media.dispatchEvent(new Event('devicechange'))
  await tick()
  assert.equal(e.select.selectedIndex,1)
  e.dialog.dispatchEvent(new Event('close'))
  const count=e.media.enumerations
  e.media.dispatchEvent(new Event('devicechange'))
  await e.source.request()
  assert.equal(e.media.enumerations,count)
  assert.equal(e.media.track.id,phone.deviceId)
  assert.equal(e.media.track.stopped,false)
})

test('Ended track, replacement device or sustained mute stops capture once, without reopening',t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for(const cause of ['ended','replaced','mute','teardown']){
    let calls=0
    const track=trackFor('first'),devices=new EventTarget()
    const stop=watchCamera(track,devices,()=>calls++)
    devices.dispatchEvent(new Event('devicechange'))
    track.muted=true
    track.dispatchEvent(new Event('mute'))
    t.mock.timers.tick(2800)
    track.muted=false
    track.dispatchEvent(new Event('unmute'))
    t.mock.timers.tick(3000)
    assert.equal(calls,0)
    if(cause==='ended')track.dispatchEvent(new Event('ended'))
    if(cause==='replaced'){
      track.id='other'
      devices.dispatchEvent(new Event('devicechange'))
    }
    if(cause==='mute'||cause==='teardown'){
      track.muted=true
      track.dispatchEvent(new Event('mute'))
      if(cause==='teardown')stop()
      t.mock.timers.tick(3000)
    }
    assert.equal(calls,cause==='teardown'?0:1)
    stop()
    track.dispatchEvent(new Event('ended'))
    assert.equal(calls,cause==='teardown'?0:1)
  }
})

test('Denied permission does not enumerate hardware or trigger permission prompts',async t=>{
  const e=environment(t,'denied')
  await e.bind()
  assert.equal(e.media.enumerations,0)
  assert.equal(e.media.requests.length,0)
  assert.equal(e.select.disabled,true)
  assert.match(e.note.textContent,/blocked/)
})

for(const count of [0,1,2])test('GoPro shortcut with '+count+' matching sources',async t=>{
  const e=environment(t),quick={},reload={}
  for(let i=0;i<count;i++)e.media.devices.push({...usb,label:'GoPro Webcam',deviceId:'gp'+i})
  e.source.bind(e.select,e.note,quick,reload)
  await tick()
  await quick.onclick()
  assert.equal(e.media.requests.length,0)
  assert.equal(e.source.selected,count===1)
  if(count===1){
    await e.source.request()
    assert.equal(e.media.requests[0].video.deviceId.exact,'gp0')
    assert.equal(e.media.requests[0].video.width.ideal,1280)
    assert.equal(e.media.requests[0].audio,false)
  }else assert.match(e.note.textContent,/not listed|Multiple/)
  await reload.onclick()
  e.dialog.dispatchEvent(new Event('close'))
  assert.equal(quick.onclick,null)
})
test('openCamera uses the selected GoPro for signs, sentences and speech, including a late grant', async t=>{
  const e=environment(t)
  const {cameraSource}=await import('../public/camera-source.mjs')
  const {openCamera}=await import('../public/camera.mjs')
  const previous=globalThis.window
  globalThis.window=new EventTarget()
  t.after(()=>{globalThis.window=previous})
  e.media.devices.push({...usb,label:'GoPro Webcam',deviceId:'gp'})
  const quick={}
  cameraSource.bind(e.select,e.note,quick)
  await quick.onclick()
  for(const mode of [{},{sentence:true},{speech:true}]){
    let grant
    e.media.getUserMedia=options=>{
      assert.deepEqual(options.video.deviceId,{exact:'gp'})
      assert.equal(options.video.width.ideal,1280)
      assert.equal(options.audio,false)
      return new Promise(resolve=>{grant=resolve})
    }
    const c=new AbortController(), track=trackFor('gp')
    const pending=openCamera({},()=>{},()=>{},c.signal,mode)
    c.abort()
    grant({getTracks:()=>[track],getVideoTracks:()=>[track]})
    await assert.rejects(pending,{name:'AbortError'})
    await tick()
    assert.equal(track.stopped,true)
  }
  e.choose(0)
  e.dialog.dispatchEvent(new Event('close'))
})

const gp={...usb,label:'GoPro Webcam',deviceId:'hero'}
test('Auto prefers GoPro, recovers a changed ID on reopen and respects a manual override',async t=>{
  const e=environment(t)
  e.media.devices=[usb,gp]
  await e.bind()
  await e.source.request()
  assert.equal(e.media.track.id,'hero')
  await tick()
  e.media.devices=[usb,{...gp,deviceId:'reconnected'}]
  e.media.dispatchEvent(new Event('devicechange'))
  await tick()
  assert.equal(e.media.requests.length,1)
  await e.source.request()
  assert.equal(e.media.track.id,'reconnected')
  await tick()
  e.choose(1)
  await e.source.request()
  assert.equal(e.media.track.id,usb.deviceId)
})
test('first permission reveals GoPro and releases the temporary camera',async t=>{
  const e=environment(t,'prompt')
  let first
  e.media.enumerateDevices=async()=>{
    if(!e.media.track)return [{kind:'videoinput',label:'',deviceId:''}]
    first=e.media.track
    return [usb,gp]
  }
  await e.source.request()
  assert.equal(first.stopped,true)
  assert.equal(e.media.track.id,'hero')
})
test('cancel during enumeration must not open a camera',async t=>{
  const e=environment(t),c=new AbortController()
  const pending=e.source.request(undefined,c.signal)
  c.abort()
  await assert.rejects(pending,{name:'AbortError'})
  assert.equal(e.media.requests.length,0)
})

test('Auto returns to the usual camera after a GoPro is unplugged',async t=>{
  const format={facingMode:{ideal:'user'},width:{ideal:640}}
  for(const seen of [true,false]){
    const e=environment(t)
    e.media.devices=[usb,gp]
    await e.bind()
    await e.source.request(format)
    assert.equal(e.media.track.id,'hero')
    await tick()
    e.media.devices=[usb]
    // The page may miss the event. Opening the camera checks again.
    if(seen){
      e.media.dispatchEvent(new Event('devicechange'))
      await tick()
      assert.equal(e.source.selected,false)
      assert.equal(e.select.selectedIndex,0)
      assert.equal(e.media.requests.length,1)
    }
    await e.source.request(format)
    assert.deepEqual(e.media.requests[1].video,format)
    await tick()
    e.media.devices=[usb,gp]
    await e.source.request(format)
    assert.equal(e.media.track.id,'hero')
  }
})
test('A GoPro picked by hand is not replaced after it is unplugged',async t=>{
  const e=environment(t),quick={}
  e.media.devices=[usb,gp]
  e.source.bind(e.select,e.note,quick)
  await tick()
  await quick.onclick()
  e.media.devices=[usb]
  e.media.dispatchEvent(new Event('devicechange'))
  await tick()
  assert.match(e.select.options[e.select.selectedIndex].text,/unavailable/)
  e.media.override=usb.deviceId
  await assert.rejects(e.source.request(),{name:'OverconstrainedError'})
  assert.equal(e.media.track.stopped,true)
})
test('An empty device list does not drop the chosen GoPro',async t=>{
  const e=environment(t)
  e.media.devices=[usb,gp]
  await e.source.request()
  e.media.devices=[]
  await e.source.request()
  assert.deepEqual(e.media.requests[1].video.deviceId,{exact:'hero'})
})
test('Changing the source while a camera opens is reported as a change, not a fault',async t=>{
  const e=environment(t)
  const {cameraSource}=await import('../public/camera-source.mjs')
  const {openCamera}=await import('../public/camera.mjs')
  const previous=globalThis.window
  globalThis.window=new EventTarget()
  t.after(()=>{globalThis.window=previous})
  cameraSource.bind(e.select,e.note)
  await tick()
  await cameraSource.request()
  await tick()
  const pending=openCamera({},()=>{},()=>{},new AbortController().signal)
  e.choose(1)
  await assert.rejects(pending,{name:'CameraChanged'})
  e.choose(0)
  e.dialog.dispatchEvent(new Event('close'))
})
