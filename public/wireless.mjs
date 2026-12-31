const headers={'X-My-Voice':'1'}
const local=globalThis.location?.origin==='http://127.0.0.1:8766'
let enabled=local
export const usingWireless=()=>enabled
export function setupWireless(change){
  if(!local)return
  const panel=document.getElementById('wireless-panel')
  const state=document.getElementById('wireless-status')
  const toggle=document.getElementById('wireless-toggle')
  const options=document.getElementById('camera-options')
  panel.hidden=false
  toggle.checked=true
  options.hidden=true
  toggle.onchange=()=>{
    enabled=toggle.checked
    options.hidden=enabled
    change()
  }
  async function refresh(){
    try{
      const response=await fetch('/wireless/status',{headers,cache:'no-store',signal:AbortSignal.timeout(2500)})
      if(!response.ok)throw Error()
      const info=await response.json()
      document.getElementById('wireless-url').textContent=info.url
      state.textContent=info.live?'Live signal · Open camera to sign':'Waiting for video · Start RTMP in Quik'
      panel.classList.toggle('connected',info.live)
    }catch{
      state.textContent='Receiver offline · Run Start-Wireless.cmd'
      panel.classList.remove('connected')
    }
    setTimeout(refresh,1400)
  }
  refresh()
}
export async function wirelessStream(signal,fail){
  const canvas=document.createElement('canvas')
  const ctx=canvas.getContext('2d',{alpha:false})
  const controller=new AbortController()
  let stream,seq='0',last=performance.now(),closed=false
  function stop(){
    closed=true
    controller.abort()
    signal?.removeEventListener('abort',stop)
    stream?.getTracks().forEach(track=>track.stop())
  }
  if(signal?.aborted)throw new DOMException('Cancelled','AbortError')
  signal?.addEventListener('abort',stop,{once:true})
  async function draw(){
    const response=await fetch('/wireless/frame/'+seq,{headers,cache:'no-store',
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(3000)])})
    if(response.status===204){
      if(performance.now()-last>3000)throw Error('No frames')
      return false
    }
    if(!response.ok)throw Error('Receiver offline')
    seq=response.headers.get('X-Frame')
    const image=await createImageBitmap(await response.blob())
    try{
      if(closed)throw new DOMException('Cancelled','AbortError')
      if(!stream){canvas.width=image.width;canvas.height=image.height}
      ctx.drawImage(image,0,0,canvas.width,canvas.height)
      last=performance.now()
      return true
    }finally{image.close()}
  }
  async function pump(){
    try{
      while(!closed)await draw()
    }catch(e){
      if(!closed){stop();fail(new Error('Wireless signal lost. Check Quik and reopen the camera.'))}
    }
  }
  try{
    while(!await draw()){}
    stream=canvas.captureStream(24)
    void pump()
    return {stream,stop}
  }catch(e){stop();throw e}
}
