// A second opinion on one sign, for the private link. The model on this device
// answers first. IRIS looks at the same moment when that model is unsure, or
// when you ask. It never changes your words by itself.
const common = {'X-My-Voice':'1', 'X-Iris-Consent':'agreed-v1'}
const unavailable = 'IRIS can’t answer right now.'
const STEP = 1500
const FILLER = new Set(['a','an','the','to','i','i\'m','am','is','it','it\'s','its','my','be','are'])

export const wordPrivacy = 'My Voice reads each sign on this device first. If it isn’t sure, or you tap Ask IRIS, this server forwards that short clip to Sign-Speak. Other clips stay in this tab until you start over or close it.'

const tokens = text => text.toLowerCase().replaceAll('’','\'').match(/[a-z0-9']+/g) || []
const core = text => {
  const all = tokens(text), kept = all.filter(word => !FILLER.has(word))
  return (kept.length ? kept : all).join(' ')
}

// What IRIS wrote for one sign, without the full stop. A longer answer is a
// phrase. It is offered as IRIS wrote it, never as the name of one sign.
export function oneWord(text) {
  const clean = String(text ?? '').replace(/\s+/g,' ').trim().replace(/^["“']+|["”'.!?,;:…]+$/g,'').trim()
  const count = tokens(clean).length
  return count && count<=4 && clean.length<=40 ? clean : ''
}

// Which of our own choices says the same. Each choice is [label, its words].
export function sameChoice(word, choices) {
  const wanted = core(word)
  return wanted ? choices.findIndex(names => names.some(name => name && core(name)===wanted)) : -1
}

// Keeps the last moments of the camera. IRIS reads a sign better when it also
// sees the pause before it, so two recordings overlap while nothing happens:
// the older one always holds at least STEP ms before the hands come up.
export class SignClips {
  constructor(stream, {Recorder=globalThis.MediaRecorder, Stream=globalThis.MediaStream, now=()=>performance.now()}={}) {
    this.mime = ['video/mp4','video/webm'].find(type => Recorder.isTypeSupported(type))
    Object.assign(this,{tracks:stream.getVideoTracks(),Recorder,Stream,now,takes:[]})
    this.begin()
  }
  begin() {
    if (!this.mime || !this.tracks.some(track => track.readyState==='live')) return
    try {
      const recorder = new this.Recorder(new this.Stream(this.tracks),{mimeType:this.mime,videoBitsPerSecond:2500000})
      const parts = [], started = this.now()
      const done = new Promise(resolve => {
        recorder.ondataavailable = event => {if(event.data.size) parts.push(event.data)}
        recorder.onerror = () => resolve(null)
        recorder.onstop = () => resolve(parts.length ? new Blob(parts,{type:this.mime}) : null)
      })
      recorder.start()
      this.takes.push({recorder,started,done})
    } catch {}
  }
  end(takes) {
    for (const {recorder} of takes) if (recorder.state==='recording') recorder.stop()
  }
  // Call once per camera frame.
  frame(signing) {
    if (!this.takes.length) return
    if (signing) this.end(this.takes.splice(1))
    else if (this.now()-this.takes.at(-1).started>=STEP) {
      this.end(this.takes.splice(0,this.takes.length-1))
      this.begin()
    }
  }
  // The sign that just ended, and a fresh start for the next one.
  cut() {
    const [take,...rest] = this.takes.splice(0)
    if (!take) return null
    const ms = this.now()-take.started
    this.end([take,...rest])
    this.begin()
    return take.done.then(blob => blob && ms>=500 && ms<=20000 ? {blob,ms} : null, () => null)
  }
  stop() {
    this.end(this.takes.splice(0))
    this.tracks = []
  }
}

export function mountWordCheck(after, {changed, toggled}) {
  const box = document.createElement('section')
  box.className = 'word-check'
  box.setAttribute('aria-label','Second opinion on single signs')
  box.innerHTML = `
    <label><input type="checkbox" role="switch" id="word-iris"><span>Double-check signs with IRIS<small></small></span></label>
    <div id="word-agreement" hidden>
      <p>${wordPrivacy}</p>
      <p>Sign-Speak may keep your video and use it to improve their AI. Only film people who agreed. Not for medical, emergency or police use.</p>
      <p>By continuing, you agree to Sign-Speak’s <a target="_blank" rel="noopener noreferrer" href="https://develop.sign-speak.com/eula">End User License Agreement</a> and <a target="_blank" rel="noopener noreferrer" href="https://develop.sign-speak.com/privacy">Privacy Policy</a>.</p>
      <div class="bar"><button id="word-agree">Agree and turn on</button><button class="lite" id="word-decline">Not now</button></div>
    </div>`
  after.after(box)
  const q = s => box.querySelector(s)
  let on = false, agreed = false, session = '', number = 0, queue = [], running = null

  function draw(asking=false) {
    q('#word-iris').checked = on || asking
    q('#word-agreement').hidden = !asking
    q('small').textContent = on ? 'On. Unsure signs also go to Sign-Speak.' : 'Off. Signs stay on your device.'
  }
  function turn(next) {
    on = next
    if (!on) clear()
    draw()
    toggled(on)
  }
  q('#word-iris').onchange = event => {
    if (!event.target.checked) {
      if (on) turn(false)
      else draw()
    } else if (agreed) turn(true)
    else draw(true)
  }
  q('#word-agree').onclick = () => {agreed = true; turn(true)}
  q('#word-decline').onclick = () => draw()

  function ask(item) {
    if (!on || !item?.clip || ['waiting','done'].includes(item.state)) return
    item.state = 'waiting'
    queue.push(item)
    next()
  }
  async function next() {
    if (running || !queue.length) return
    const item = queue.shift(), request = new AbortController()
    running = {item,request,headers:null}
    const mine = running
    let timer
    try {
      const clip = await item.clip
      if (!clip) throw Error('That clip was too short for IRIS. Redo the sign.')
      if (running!==mine) return
      if (!session) {
        const response = await fetch('/api/iris/consent',{method:'POST',headers:common,signal:request.signal})
        const data = await response.json()
        if (!response.ok || !data.session) throw Error(unavailable)
        session = data.session
      }
      if (running!==mine) return
      mine.headers = {...common,'X-Iris-Session':session,'X-Iris-Clip':String(++number)}
      timer = setTimeout(()=>request.abort(),77000)
      const response = await fetch('/api/iris',{method:'POST',signal:request.signal,body:clip.blob,
        headers:{...mine.headers,'Content-Type':clip.blob.type,'X-Iris-Seconds':(clip.ms/1000).toFixed(3)}})
      const data = await response.json()
      mine.headers = null
      if (running!==mine) return
      if (response.status===403) session = ''
      // These two carry a reason worth showing. It is the server's own text.
      if (!response.ok || typeof data.text!=='string') throw Error([422,429].includes(response.status) && data.error || unavailable)
      Object.assign(item,{state:'done',said:data.text.trim(),word:oneWord(data.text),sure:!(data.confidence<.9)})
    } catch (error) {
      if (running!==mine) return
      Object.assign(item,{state:'failed',note:error?.constructor===Error ? error.message : unavailable})
    } finally {
      clearTimeout(timer)
      if (running===mine) {
        running = null
        changed(item)
        next()
      }
    }
  }
  function drop() {
    const old = running
    running = null
    if (!old) return
    old.item.state = 'ready'
    if (old.headers) fetch('/api/iris/cancel',{method:'POST',headers:old.headers,keepalive:true}).catch(()=>{})
    old.request.abort()
  }
  function cancel(item) {
    queue = queue.filter(other => other!==item)
    if (item && running?.item===item) {drop(); next()}
  }
  function clear() {
    for (const item of queue) item.state = 'ready'
    queue = []
    drop()
  }

  // One line under a sign. `index` is the choice IRIS agrees with.
  function note(item, {index, chosen=-1, use}) {
    const line = document.createElement('div')
    line.className = 'iris-note'
    const text = document.createElement('p')
    line.append(text)
    const button = (label,fn) => {
      const b = document.createElement('button')
      b.textContent = label
      b.onclick = fn
      line.append(b)
    }
    const again = label => button(label,()=>{ask(item); changed()})
    const {state,word,said,sure} = item
    if (state==='waiting') text.textContent = 'IRIS is looking at this sign. Up to 30 seconds.'
    else if (state==='failed') {text.textContent = item.note; if(on) again('Ask again')}
    else if (state!=='done') {
      text.remove()
      if (on) again('Ask IRIS')
      else return null
    }
    else if (!said) text.textContent = 'IRIS saw no words. Choose one, or redo the sign.'
    else if (!word) {
      text.textContent = (sure ? 'IRIS read a phrase: “' : 'IRIS isn’t sure, but read a phrase: “')+said+'”'
      button('Use this phrase',()=>use(said))
    }
    else {
      const read = (sure ? 'IRIS read “' : 'IRIS isn’t sure, but read “')+word+'”.'
      if (index>=0 && index===chosen) text.textContent = sure ? 'IRIS agrees: “'+word+'”.' : read
      else if (index>=0) text.textContent = read+' It is marked above.'
      else {text.textContent = read; button('Use “'+word+'”',()=>use(word))}
    }
    return line
  }

  window.addEventListener('pagehide',()=>{session = ''; clear()})
  draw()
  return {ask,cancel,clear,note, get on(){return on}, show(yes){box.hidden = !yes},
    record:stream => on && globalThis.MediaRecorder ? new SignClips(stream) : null}
}
