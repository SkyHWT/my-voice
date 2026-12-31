// The camera and sign models are about 23 MB. Start downloading them when
// someone opens a camera screen, so they are ready by the time they have read
// the instructions. The sign model alone (9 MB) starts with the page, because
// the samples use it. This only fills the browser cache. It never opens a camera
// and sends nothing about the visitor. The real loaders still check each file.
const CAMERA = ['vision/holistic_landmarker.task','vision/wasm/vision_wasm_internal.wasm']
const SIGNS = ['asl/vendor/gesturesign/model.onnx','asl/vendor/ort/ort-wasm-simd-threaded.wasm']

export function createPreloader(get, connection = globalThis.navigator?.connection) {
  const started = new Set()
  async function one(file) {
    if (started.has(file)) return
    started.add(file)
    // A failure here is silent. Opening the camera tries again and reports it.
    try { await get(file) } catch { started.delete(file) }
  }
  return async function preload({camera = true, signs = true} = {}) {
    if (connection?.saveData || /2g/.test(connection?.effectiveType || '')) return
    if (camera) await Promise.all(CAMERA.map(one))
    if (signs) await Promise.all(SIGNS.map(one))
  }
}

export const preload = createPreloader(async file => {
  const response = await fetch(new URL('./' + file, import.meta.url))
  if (!response.ok) throw new Error('Not available')
  await response.arrayBuffer()
})
