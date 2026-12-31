// Served only by tests/browser.py. The browser still formats landmarks,
// finds the end of the motion and runs the actual gesture model.
import { createFrameReader } from './camera.mjs?production'
import { getClips } from './recognition.mjs'

function holistic(points) {
  function landmarks(first, count, visibility = 0) {
    if (!Number.isFinite(points[first*3])) return []
    return [Array.from({length:count}, (_,i) => {
      const j = (first+i)*3
      return {x:points[j], y:points[j+1], z:points[j+2], visibility}
    })]
  }
  return {
    leftHandLandmarks:landmarks(468,21), rightHandLandmarks:landmarks(522,21),
    poseLandmarks:landmarks(489,33,1), faceLandmarks:landmarks(0,468)
  }
}

export async function openCamera(video,onFrame,onError,signal) {
  const clips = await getClips()
  const read = createFrameReader()
  const {speed=1, scale=1} = window.testVariation || {}
  let stopped = false, time = 400
  window.testSessions=(window.testSessions||0)+1
  read({},0) // The camera is open before a hand comes up.
  function stop() {
    stopped = true
    if (window.feedSign===feed) window.feedSign=null
    clearTimeout(timer)
  }
  // Additional clips can arrive after a real touch/keyboard event and without
  // reopening the camera. For a short gap no extra playback controls are used.
  function feed(names,gap=700) {
    if (stopped) throw Error('Camera already stopped.')
    const queue=Array.isArray(names) ? names : [names]
    for (const [index,name] of queue.entries()) {
      const clip=clips.find(item=>item.label===name)
      if (!clip) throw Error('Choose a test motion first.')
      const base=time
      for (const frame of clip.frames) {
        if (stopped) return
        // Inject an optional expression suggestion independently of the sign.
        const points = frame.points.map((v,i)=>i%3===2 ? v*scale : (v-.5)*scale+.5)
        time=base+frame.time/speed
        const result = read(holistic(points),time,4/3)
        onFrame({...result, tone:window.testTone || null})
      }
      // A slow camera stays slow after the hands go down.
      const slow=Math.min(1,speed), end=time+(index===queue.length-1?640:gap)/slow
      for (time+=33/slow;time<end && !stopped;time+=33/slow) onFrame(read({},time))
    }
  }
  const timer = setTimeout(() => {
    try {
      window.feedSign=feed
      feed(window.testClip,window.testGap)
    } catch (error) {
      onError(error)
    }
  },50)
  if (signal?.aborted) stop()
  else signal?.addEventListener('abort',stop,{once:true})
  return {stop}
}
