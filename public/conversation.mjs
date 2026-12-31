import {icon} from './icons.mjs'
import {setListening} from './speech.mjs'
import {Segmenter, openMicrophone, wav} from './listening.mjs'

const AGREED = {'Content-Type': 'audio/wav', 'X-My-Voice': '1', 'X-Listen-Consent': 'agreed-v1'}
const OFFLINE = 'No connection. This part is kept here until you try again.'
const TAIL = 400                   // ms to wait for the room to go quiet after our own voice
const KEPT = 200                   // turns on the page

// Captions for the other person, next to what you say. The draft in the editor is never touched.
export function mountConversation(nav, main) {
  const open = document.createElement('button')
  open.id = 'conversation-open'
  open.className = 'plain'
  open.setAttribute('aria-expanded', 'false')
  open.setAttribute('aria-controls', 'conversation')
  open.innerHTML = icon('chat', 20) + '<span>Conversation</span>'
  nav.append(open)

  const root = document.createElement('section')
  root.id = 'conversation'
  root.hidden = true
  root.setAttribute('aria-labelledby', 'conversation-title')
  root.innerHTML = `
    <div class="line"><h2 id="conversation-title">Conversation</h2>
      <span><button id="conversation-clear" class="lite" aria-label="Clear conversation" disabled>Clear</button>
      <button id="conversation-close" class="lite">Close</button></span></div>
    <div id="listen-agreement" hidden>
      <h3>Before you listen</h3>
      <p>While listening is on, each thing the other person says is recorded, sent through our server to Deepgram and turned into text. We don’t keep the recording. Ask the other person first.</p>
      <div class="bar"><button id="listen-agree" class="primary">They agreed. Start listening</button><button id="listen-decline" class="plain">Not now</button></div>
    </div>
    <ol id="turns" tabindex="0" aria-label="Conversation"></ol>
    <p id="turns-empty">Partner’s words appear here. What you speak with My Voice appears here too.</p>
    <div id="listen-bar"><button id="listen" class="plain"></button><p id="listen-status" role="status"></p></div>
    <p class="fine">Captions can be wrong. Ask again when a name, a number or a “not” matters. This text stays in this tab until you clear or close it.</p>`
  main.before(root)
  const privacy = document.createElement('p')
  privacy.textContent = 'Conversation is off until you start it. While it listens, each spoken part goes through our server to Deepgram and comes back as text. The recording is not saved here, and the text stays in this tab. Neither is sent to OpenRouter.'
  document.getElementById('privacy-info').append(privacy)
  const $ = id => root.querySelector('#' + id)
  const list = $('turns')

  let state, agreed = false, wanted = false, playing = false, session = null, timer
  const turns = new Map()
  const segmenter = new Segmenter({
    onStart: id => add(id),
    onDraft: (id, samples) => draft(turns.get(id), samples),
    onTurn: (id, samples) => finish(turns.get(id), samples),
    onDrop: id => remove(turns.get(id))
  })

  function show(next, message) {
    state = root.dataset.state = next
    const on = next === 'listening' || next === 'paused'
    $('listen-agreement').hidden = next !== 'asking'
    $('listen-bar').hidden = next === 'asking'
    $('listen').innerHTML = on || next === 'opening' ? '<i aria-hidden="true"></i>Stop listening' : 'Start listening'
    $('listen').setAttribute('aria-pressed', String(on))
    open.classList.toggle('recording', on)
    $('listen-status').textContent = message ?? {
      off: 'The microphone is off.', asking: '', opening: 'Opening the microphone…',
      listening: 'Microphone on. Listening to your partner.', paused: 'Paused while My Voice speaks.'}[next]
  }

  function row(who, stage) {
    const item = document.createElement('li')
    item.dataset.who = who
    item.innerHTML = `<strong>${who === 'you' ? 'You' : 'Partner'}<small></small></strong><p></p>`
    $('turns-empty').hidden = true
    $('conversation-clear').disabled = false
    // Follow the conversation, unless someone is reading further up.
    const follow = list.scrollHeight - list.scrollTop - list.clientHeight < 60
    list.append(item)
    while (list.children.length > KEPT) list.firstChild.remove()
    write(item, stage, '')
    if (follow) list.scrollTop = list.scrollHeight
    return item
  }
  function write(item, stage, text) {
    const follow = list.scrollHeight - list.scrollTop - list.clientHeight < 60
    item.dataset.state = stage
    item.querySelector('small').textContent = {hearing: 'Hearing…', draft: 'Draft', writing: 'Finishing…', failed: 'Not captioned'}[stage] ?? ''
    item.querySelector('p').textContent = text
    item.querySelector('.retry')?.remove()
    if (follow) list.scrollTop = list.scrollHeight
  }
  function add(id) { turns.set(id, {id, item: row('partner', 'hearing'), text: '', busy: false, done: false}) }
  function remove(turn) {
    if (!turn) return
    turn.done = true
    turn.item.remove()
    turns.delete(turn.id)
    if (!list.children.length) empty()
  }
  function empty() {
    $('turns-empty').hidden = false
    $('conversation-clear').disabled = true
  }
  async function caption(audio) {
    const abort = new AbortController(), limit = setTimeout(() => abort.abort(), 16000)
    try {
      const response = await fetch('/api/listen', {method: 'POST', headers: AGREED, body: audio, signal: abort.signal})
      const data = await response.json()
      if (!response.ok) throw Object.assign(Error(data.error), {told: true})
      return data
    } finally { clearTimeout(limit) }
  }
  // A longer turn gets a draft on the way. Drafts never replace a finished caption.
  async function draft(turn, samples) {
    if (!turn || turn.busy || turn.done) return
    turn.busy = true
    try {
      const {text} = await caption(wav(samples))
      if (text && !turn.done && turns.get(turn.id) === turn) write(turn.item, 'draft', turn.text = text)
    } catch { /* The finished turn is sent anyway. */ }
    finally { turn.busy = false }
  }
  async function finish(turn, samples) {
    if (!turn) return
    turn.done = true
    const audio = wav(samples), gone = () => turns.get(turn.id) !== turn
    write(turn.item, turn.text ? 'draft' : 'hearing', turn.text)
    turn.item.querySelector('small').textContent = 'Finishing…'
    try {
      const {text} = await caption(audio)
      if (gone()) return
      if (!text) return remove(turn)
      write(turn.item, 'final', text)
      turns.delete(turn.id)
    } catch (error) {
      if (gone()) return
      write(turn.item, 'failed', turn.text || (error.told ? error.message : OFFLINE))
      const again = document.createElement('button')
      again.className = 'retry lite'
      again.textContent = 'Try again'
      again.onclick = () => finish(turn, samples)
      turn.item.append(again)
    }
  }

  function closeMicrophone() {
    clearTimeout(timer)
    session?.abort.abort()
    session = null
    setListening(false)
  }
  function stop(message) {
    wanted = false
    // Keep what was already said, then turn the microphone off.
    segmenter.flush()
    segmenter.reset()
    closeMicrophone()
    show('off', message)
  }
  async function start() {
    wanted = true
    show('opening')
    const mine = session = {abort: new AbortController(), mic: null}
    segmenter.reset()
    try {
      setListening(true)
      mine.mic = await openMicrophone(samples => {
        if (session === mine && state === 'listening') segmenter.push(samples)
      }, () => { if (session === mine) stop('The microphone was disconnected.') }, mine.abort.signal)
      if (session !== mine) return
      if (playing) pause()
      else show('listening')
    } catch (error) {
      if (session !== mine) return
      wanted = false
      closeMicrophone()
      show('off', ['NotAllowedError', 'SecurityError'].includes(error?.name)
        ? 'The microphone is blocked. Allow it in the browser’s site settings. Signing, typing and speaking still work.'
        : error?.name === 'NotFoundError' ? 'No microphone was found.' : 'The microphone could not open. Try again.')
    }
  }
  function pause() {
    clearTimeout(timer)
    session.mic.mute(true)
    segmenter.flush()
    segmenter.reset()
    show('paused')
  }
  addEventListener('my-voice-playback', ({detail}) => {
    playing = detail
    clearTimeout(timer)
    if (!session?.mic) return
    if (playing) { if (state === 'listening') pause() }
    else if (state === 'paused') timer = setTimeout(() => {
      if (playing || !wanted || !session?.mic) return
      session.mic.mute(false)
      show('listening')
    }, TAIL)
  })
  addEventListener('my-voice-said', ({detail}) => {
    if (!root.hidden) write(row('you', 'final'), 'final', detail.text)
  })

  // The next conversation may be with someone else, so ask for agreement again.
  function clear(message) {
    segmenter.reset()
    closeMicrophone()
    wanted = agreed = false
    turns.clear()
    list.replaceChildren()
    empty()
    show('off', message)
  }
  function close() {
    clear()
    root.hidden = true
    open.setAttribute('aria-expanded', 'false')
  }
  open.onclick = () => {
    if (!root.hidden) { close(); return }
    root.hidden = false
    open.setAttribute('aria-expanded', 'true')
    show('off')
    $('listen').focus({preventScroll: true})
    root.scrollIntoView({block: 'nearest'})
  }
  $('listen').onclick = () => {
    if (state !== 'off') stop()
    else if (agreed) start()
    else show('asking')
  }
  $('listen-agree').onclick = () => { agreed = true; start() }
  $('listen-decline').onclick = () => show('off')
  $('conversation-clear').onclick = () => clear('Conversation cleared. The microphone is off.')
  $('conversation-close').onclick = () => { close(); open.focus() }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && session) stop('Listening stopped because you left this page.')
  })
  addEventListener('pagehide', closeMicrophone)
  show('off')
  return {close}
}
