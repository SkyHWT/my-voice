import {usingWireless,wirelessStream} from './wireless.mjs'
import {cameraSource,watchCamera,onSourceChange} from './camera-source.mjs'
// Holistic sees the unmirrored video. Mirror only the preview with CSS.
import { createRestTracker } from './resting.mjs'
import { assembleFrame } from './recognition.mjs'
import { createExpressionTracker } from './vision/expression.mjs'

const asset = name => new URL('./vision/' + name, import.meta.url).href
const located = p => Number.isFinite(p?.x) && Number.isFinite(p.y)
const visible = p => located(p) && (p.visibility ?? 1) > .3 && (p.presence ?? 1) > .3

// Image y grows downwards. Ignore hands clamped to the bottom of the image
// and wrists hanging well below a visible elbow. Distances use image height.
export function handRaised(hand, pose, aspect = 1) {
  const { side, points } = hand
  // Unset visibility is decoded as zero for hand landmarks. Pose supplies scores.
  if (points?.length !== 21 || !located(points[0])) return false
  if (!points.some(p => located(p) && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y < .93)) return false
  const elbow = pose?.[side === 'left' ? 13 : 14]
  if (!visible(elbow)) return true
  const a = pose[11], b = pose[12]
  const span = visible(a) && visible(b) ? Math.hypot((a.x - b.x) * aspect, a.y - b.y) : aspect / 4
  return points[0].y < elbow.y + .6 * span
}

// A mesh spans the inner facial outline, excluding the ears. Estimate the
// outer face box with a 10% margin on each side. This local framing help
// uses normalized coordinates and never changes the recognition features.
function faceBox(face) {
  if (!face || face.length < 468) return null
  let left=Infinity, right=-Infinity, top=Infinity, bottom=-Infinity
  for (let i=0;i<468;i++) {
    if (!located(face[i])) return null
    left=Math.min(left,face[i].x)
    right=Math.max(right,face[i].x)
    top=Math.min(top,face[i].y)
    bottom=Math.max(bottom,face[i].y)
  }
  return right>left ? {x:(left+right)/2,y:(top+bottom)/2,width:Math.min(1,(right-left)*1.2)} : null
}

export function createFrameReader({sentence=false,speech=false}={}) {
  const cue = createExpressionTracker({ asl:true })
  // Someone signing a whole sentence may pause to think with the hands up. In
  // a speech, a hand held up must never count as lowered.
  const rest = createRestTracker(speech ? Infinity : sentence ? 4000 : 1500)
  return (result, time, aspect = 1) => {
    const pose = result.poseLandmarks?.[0], face = result.faceLandmarks?.[0]
    const hands = []
    for (const side of ['left', 'right']) {
      const points = result[side + 'HandLandmarks']?.[0]
      if (points?.length === 21) hands.push({ side, points })
    }
    const {moving,ended} = rest(hands,{pose,aspect,time})
    for (const hand of hands) if (!handRaised(hand, pose, aspect)) delete moving[hand.side]
    // In a speech only a real lift counts, not a hand reaching for the mouse.
    const raised = Object.values(moving).some(({height})=>!speech || height>0)
    const shapes = face && result.faceBlendshapes?.[0]?.categories
    // A face cue may suggest a reading style. It never selects a voice or edits text.
    const {emotion:tone, strength, intensity} = cue(shapes, time, { signing:raised })
    const frame = { points:assembleFrame({ face, pose, hands }), hands:raised, seen:hands.length>0, moving, ended, face:faceBox(face), tone, time,
      ...(tone ? {strength} : {}) }
    if (speech) frame.intensity = intensity
    return frame
  }
}

// Each picture reaches the tracker through WebGL, even though the processor reads it.
// Some browsers switch WebGL off. Say so instead of blaming the camera.
let drawable = false, chip
function checkGraphics() {
  const canvas = drawable ? null : globalThis.document?.createElement('canvas')
  if (!canvas) return
  drawable = Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'))
  if (!drawable) throw Object.assign(new Error('Reading signs needs graphics acceleration, and it is off in this browser. Turn it on in the browser settings or try another browser.'),{name:'GraphicsError'})
}

// Some computers only pretend to have a graphics chip. That would be slower. In
// Safari's engine the page froze for 17 seconds at first and gained little.
function hasGraphicsChip() {
  if (globalThis.navigator?.vendor?.startsWith('Apple')) return false
  if (chip!==undefined) return chip
  const gl = globalThis.document?.createElement('canvas').getContext('webgl2',{failIfMajorPerformanceCaveat:true})
  const info = gl?.getExtension('WEBGL_debug_renderer_info')
  const name = gl?.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)
  return chip = Boolean(gl) && !/swiftshader|llvmpipe|softpipe|basic render|software/i.test(name)
}

// The MediaPipe runtime uses a shared loader during startup. Serialize only
// construction, including when someone closes and reopens the camera quickly.
let opening = Promise.resolve()
export async function createDetector({graphics=false}={}) {
  const vision = await import('./vision/vision_bundle.mjs')
  const files = await vision.FilesetResolver.forVisionTasks(asset('wasm')), model = asset('holistic_landmarker.task')
  if (graphics) return (await import('./graphics.mjs')).createGraphicsDetector(vision,files,model)
  return vision.HolisticLandmarker.createFromOptions(files, {
    baseOptions:{ modelAssetPath:model, delegate:'CPU' },
    runningMode:'VIDEO',
    outputFaceBlendshapes:true
  })
}

export async function openCamera(video, onFrame, onError, signal, {sentence=false,speech=false,graphics=false,wide=false}={}) {
  const devices = globalThis.navigator?.mediaDevices
  if (!devices?.getUserMedia) throw new Error('Camera access needs HTTPS or localhost.')
  if (signal?.aborted) throw new DOMException('Camera closed.', 'AbortError')
  checkGraphics()
  const read = createFrameReader({sentence,speech})
  let detector, stream, raf, ready = false, stopped = false, lastVideo = -1, lastTime = -Infinity
  let cancelOpening, trial = null
  const cancelled = new Promise((_, reject) => { cancelOpening = reject })
  let unwatch, closeWireless
  const unsubscribe = onSourceChange(() => fail(Object.assign(new Error('Camera source changed. Open the camera when you’re ready.'),{name:'CameraChanged'})))
  function stop() {
    if (stopped) return
    stopped = true
    unsubscribe()
    closeWireless?.()
    unwatch?.()
    signal?.removeEventListener('abort', stop)
    window.removeEventListener('pagehide', stop)
    if (raf !== undefined) cancelAnimationFrame(raf)
    for (const track of stream?.getTracks() || []) {
      track.stop()
    }
    if (stream && video.srcObject === stream) {
      video.pause()
      video.srcObject = null
    }
    if (!ready) cancelOpening(new DOMException('Camera closed.', 'AbortError'))
    detector?.close()
    trial?.end(false)
  }
  function fail(error) {
    if (stopped) return
    if (!ready) cancelOpening(error)
    stop()
    if (ready) onError?.(error)
  }
  function ended() {
    fail(new Error('Camera disconnected. Please try again.'))
  }
  function tick() {
    if (stopped) return
    const time = performance.now()
    if (video.readyState >= 2 && video.currentTime !== lastVideo && time - lastTime >= 30) {
      lastVideo = video.currentTime
      lastTime = time
      try {
        const result = detector.detectForVideo(video, time), took = performance.now() - time
        onFrame(read(result, time, video.videoWidth / video.videoHeight))
        const better = stopped || !trial ? null : trial.compare(video, time, result, took)
        if (better !== null) trial?.end(better)
      } catch (error) {
        fail(error)
        return
      }
    }
    if (!stopped) raf = requestAnimationFrame(tick)
  }
  // Let the graphics chip try. Resolves to true if it took over.
  async function faster() {
    const construction = opening.then(() => createDetector({graphics:true}))
    opening = construction.catch(() => {})
    const [other, {compareTrackers}] = await Promise.all([construction, import('./graphics.mjs')])
    if (stopped) {
      other.close()
      return false
    }
    return new Promise(resolve => {
      trial = { compare:compareTrackers(other), end(better) {
        trial = null
        const loser = better ? detector : other
        if (better) detector = other
        loser.close()
        resolve(better)
      } }
    })
  }
  async function preview() {
    // Each mode owns a fresh stream. Keep the original single-sign constraints
    // intact and accept the camera's actual dimensions in either orientation.
    const local = { facingMode:{ ideal:'user' }, width:{ ideal:640 }, height:{ ideal:480 }, frameRate:{ ideal:30 } }
    const desired = sentence ? {
      ...local, width:{ ideal:1280 }, height:{ ideal:720 }, resizeMode:{ ideal:'none' }
    } : wide ? { ...local, width:{ ideal:960 }, height:{ ideal:720 } } : local
    let media
    if (usingWireless()) {
      const source = await wirelessStream(signal,fail)
      closeWireless = source.stop
      if (stopped) return closeWireless()
      media = source.stream
    } else try {
      media = await cameraSource.request(desired,signal)
    } catch (error) {
      // Some older drivers reject even ideal formats. Never retry a denial,
      // or start another request after the user has switched away.
      if (stopped || cameraSource.goPro || desired===local || !['OverconstrainedError','ConstraintNotSatisfiedError','NotFoundError'].includes(error.name)) throw error
      media = await cameraSource.request(local,signal)
    }
    if (stopped) {
      media.getTracks().forEach(track => track.stop())
      return
    }
    stream = media
    const track = media.getVideoTracks()[0]
    if (!track || track.readyState === 'ended') throw new Error('Camera disconnected.')
    if (!closeWireless) unwatch = watchCamera(track, devices, ended)
    video.muted = true
    video.playsInline = true
    video.srcObject = media
    await video.play()
  }
  signal?.addEventListener('abort', stop, { once:true })
  window.addEventListener('pagehide', stop, { once:true })
  const load = opening.then(async () => {
    if (stopped) return
    const model = await (graphics ? createDetector({graphics}).catch(() => createDetector()) : createDetector())
    if (stopped) model.close()
    else detector = model
  })
  opening = load.catch(() => {})
  try {
    await Promise.race([cancelled, Promise.all([preview(), load])])
    if (stopped) throw new DOMException('Camera closed.', 'AbortError')
    ready = true
    raf = requestAnimationFrame(tick)
    return { stop, ...(!graphics && hasGraphicsChip() ? { faster } : {}) }
  } catch (error) {
    stop()
    throw error
  }
}
