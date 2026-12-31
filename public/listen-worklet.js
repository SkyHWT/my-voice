// Hand microphone samples to the page in pieces of about 20 to 40 ms. No processing here.
class Tap extends AudioWorkletProcessor {
  constructor() {
    super()
    this.parts = []
    this.length = 0
  }
  process([input]) {
    if (input[0]?.length) {
      this.parts.push(input[0].slice())
      this.length += input[0].length
      if (this.length >= 1024) {
        const all = new Float32Array(this.length)
        let at = 0
        for (const part of this.parts) { all.set(part, at); at += part.length }
        this.port.postMessage(all, [all.buffer])
        this.parts = []
        this.length = 0
      }
    }
    return true
  }
}
registerProcessor('tap', Tap)
