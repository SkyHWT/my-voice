// A slow device may follow the hands faster on its graphics chip. Loaded only
// after someone asks for it, and used only if a live comparison goes well.

// A .task file is a plain zip archive. Keep only the face models from it.
export function faceModels(archive) {
  const view = new DataView(archive.buffer,archive.byteOffset,archive.byteLength), text = new TextDecoder()
  const end = archive.length-22
  if (end<0 || view.getUint32(end,true)!==0x06054b50) throw new Error('This is not a model archive.')
  const count = view.getUint16(end+10,true), files = [], entries = []
  let at = view.getUint32(end+16,true), size = 0
  for (let i=0;i<count;i++) {
    const name = view.getUint16(at+28,true)
    const next = at+46+name+view.getUint16(at+30,true)+view.getUint16(at+32,true)
    if (text.decode(archive.subarray(at+46,at+46+name)).startsWith('face_')) {
      const from = view.getUint32(at+42,true)
      const head = 30+view.getUint16(from+26,true)+view.getUint16(from+28,true)
      const file = archive.subarray(from,from+head+view.getUint32(at+20,true)), entry = archive.slice(at,next)
      new DataView(entry.buffer).setUint32(42,size,true)
      files.push(file)
      entries.push(entry)
      size += file.length
    }
    at = next
  }
  const list = entries.reduce((sum,entry)=>sum+entry.length,0), tail = archive.slice(end), last = new DataView(tail.buffer)
  last.setUint16(8,entries.length,true)
  last.setUint16(10,entries.length,true)
  last.setUint32(12,list,true)
  last.setUint32(16,size,true)
  const out = new Uint8Array(size+list+tail.length)
  let to = 0
  for (const part of [...files,...entries,tail]) {
    out.set(part,to)
    to += part.length
  }
  return out
}

// The graphics chip can follow the body, hands and face, but this tracker then
// has no facial expressions. A second, small one reads those.
export async function createGraphicsDetector({HolisticLandmarker,FaceLandmarker}, files, address) {
  const response = await fetch(address)
  if (!response.ok) throw new Error('The hand model did not load.')
  const model = new Uint8Array(await response.arrayBuffer()), face = faceModels(model), parts = []
  const options = data => ({ baseOptions:{ modelAssetBuffer:data, delegate:'GPU' }, runningMode:'VIDEO' })
  const close = () => parts.forEach(part => part.close())
  try {
    parts.push(await HolisticLandmarker.createFromOptions(files,options(model)))
    parts.push(await FaceLandmarker.createFromOptions(files,{ ...options(face), outputFaceBlendshapes:true }))
  } catch (error) {
    close()
    throw error
  }
  return { close, detectForVideo:(video,time) => ({
    ...parts[0].detectForVideo(video,time),
    faceBlendshapes:parts[1].detectForVideo(video,time).faceBlendshapes
  }) }
}

const middle = values => values.sort((a,b) => a-b)[values.length>>1]

// Do two trackers see the same person in one picture? Null if nobody is there.
export function sameView(usual, other) {
  let seen = null
  for (const part of ['poseLandmarks','faceLandmarks','leftHandLandmarks','rightHandLandmarks']) {
    const a = usual[part]?.[0], b = other[part]?.[0]
    if (part==='poseLandmarks' && a?.length && !b?.length) return false
    if (!a?.length || !b?.length) continue
    if (!(middle(a.map((p,i) => Math.hypot(p.x-b[i]?.x,p.y-b[i]?.y)))<.04)) return false
    seen = true
  }
  return seen
}

// Both trackers read the same live pictures for a moment. The usual one stays
// in charge. The other may take over if it sees the same and is clearly faster.
export function compareTrackers(other, {pictures=8, warm=3, patience=60, limit=12000}={}) {
  const gains = [], began = performance.now()
  let seen = 0, wrong = 0, waited = 0
  return (video, time, usual, took) => {
    if (++waited>patience || performance.now()-began>limit) return false
    try {
      const start = performance.now(), view = sameView(usual,other.detectForVideo(video,time))
      const gain = took/(performance.now()-start)
      if (view===false && ++wrong>2) return false
      // The first pictures also prepare the chip.
      if (view && ++seen>warm) gains.push(gain)
      return gains.length<pictures ? null : middle(gains)>1.3
    } catch {
      return false
    }
  }
}
