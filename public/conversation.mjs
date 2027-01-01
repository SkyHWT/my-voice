import {icon} from './icons.mjs'
import {setListening} from './speech.mjs'
import {Segmenter, openMicrophone, wav} from './listening.mjs'
import {TALKS, RATE, samples} from './talks.mjs'

const AGREED = {'Content-Type': 'audio/wav', 'X-My-Voice': '1', 'X-Listen-Consent': 'agreed-v1'}
const OFFLINE = 'No connection. This part is kept here until you try again.'
const TAIL = 400                   // ms to wait for the room to go quiet after our own voice
const KEPT = 200                   // turns on the page
const LATE = 5000                  // ms a sample waits for its caption after the desk stops talking
const BEAT = 700                   // ms before the desk answers

const tell = name => dispatchEvent(new CustomEvent(name))

// Captions for the other person, next to what you say. The draft in the editor is never touched.
// `use` puts a sample reply in the editor. Only Speak says it.
export function mountConversation(nav, main, use = () => {}) {
  const open = document.createElement('button')
  open.id = 'conversation-open'
  open.className = 'plain'
  open.setAttribute('aria-expanded', 'false')
  open.setAttribute('aria-controls', 'conversation')
  open.innerHTML = icon('chat', 20) + '<span>Conversation</span>'
  nav.append(open)
  // One tap from anywhere on the page to the other half of the conversation.
  const jump = document.createElement('button')
  jump.id = 'conversation-jump'
  jump.type = 'button'
  jump.hidden = true
  main.after(jump)
  const paper = main.querySelector('.paper'), words = main.querySelector('.editor')
  paper.tabIndex = -1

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
      <p id="listen-agent" hidden>Your agent is on. The text also goes to OpenRouter’s free AI models, whose providers may keep it and train on it. Tell the other person that too.</p>
      <div class="bar"><button id="listen-agree" class="primary">They agreed. Start listening</button><button id="listen-decline" class="plain">Not now</button></div>
    </div>
    <ol id="turns" tabindex="0" aria-label="Conversation"></ol>
    <p id="turns-empty">Partner’s words appear here. What you speak with My Voice appears here too.</p>
    <div id="answer" role="group" aria-label="Your answer"><button id="answer-sign">${icon('hand', 20)}Sign your answer</button><button id="answer-type" class="plain">${icon('keyboard', 20)}Type it</button></div>
    <div id="replies" role="group" aria-label="Sample replies" hidden></div>
    <div id="listen-bar"><button id="listen" class="plain"></button><p id="listen-status" role="status"></p></div>
    <div id="conversation-samples" class="bar"><small>No partner? Try a sample:</small></div>
    <p class="fine">Captions can be wrong. Ask again when a name, a number or a “not” matters. This text stays in this tab until you clear or close it.</p>`
  main.before(root)
  const privacy = document.createElement('p')
  privacy.textContent = 'Conversation is off until you start it. While it listens, each spoken part goes through our server to Deepgram and comes back as text. The recording is not saved here, and the text stays in this tab. Neither is sent to OpenRouter unless you give your agent a goal.'
  document.getElementById('privacy-info').append(privacy)
  const $ = id => root.querySelector('#' + id)
  const list = $('turns')

  let state, agreed = false, wanted = false, playing = false, session = null, timer
  let talk = null                  // the sample conversation, while one is running
  const turns = new Map()
  const segmenter = new Segmenter({
    onStart: id => add(id),
    onDraft: (id, samples) => draft(turns.get(id), samples),
    onTurn: (id, samples) => finish(turns.get(id), samples),
    onDrop: id => remove(turns.get(id))
  })

  const inView = element => {
    const {top, bottom, height} = element.getBoundingClientRect()
    return height > 0 && bottom > 90 && top < innerHeight - 90
  }
  const calm = matchMedia('(prefers-reduced-motion: reduce)')
  function go(element, focus = element) {
    element.scrollIntoView({block: 'start', behavior: calm.matches ? 'auto' : 'smooth'})
    focus.focus({preventScroll: true})
  }
  let fresh = false                // a finished caption nobody has seen yet
  function guide() {
    const talking = !root.hidden
    if (talking && inView(root)) fresh = false
    const header = open.getBoundingClientRect().bottom > 0
    const target = talking ? !inView(root) ? 'talk' : !inView(words) ? 'words' : '' : header ? '' : 'open'
    const face = target + fresh
    if (jump.dataset.face === face) return
    jump.dataset.face = face
    jump.dataset.to = target
    jump.hidden = !target
    jump.classList.toggle('fresh', fresh)
    jump.innerHTML = target === 'words' ? icon('down', 20) + '<span>Your words</span>'
      : icon('chat', 20) + `<span>${fresh ? 'New reply' : 'Conversation'}</span>`
  }
  // Both ways to answer, right under what the other person said.
  $('answer-sign').onclick = () => document.getElementById('add-sign').click()
  $('answer-type').onclick = () => go(paper, document.getElementById('words'))
  let waiting = false
  const look = () => {
    if (waiting) return
    waiting = true
    requestAnimationFrame(() => { waiting = false; guide() })
  }
  for (const event of ['scroll', 'resize']) addEventListener(event, look, {passive: true})
  new ResizeObserver(look).observe(document.body)
  jump.onclick = () => {
    if (root.hidden) reveal()
    else if (jump.dataset.to === 'words') go(paper)
    else go(root, $('listen'))
  }
  function reveal(smooth = true) {
    root.hidden = false
    document.body.classList.add('talking')
    open.setAttribute('aria-expanded', 'true')
    if (smooth) go(root, $('listen'))
    look()
  }

  function show(next, message) {
    state = root.dataset.state = next
    root.classList.remove('ended')
    const on = next === 'listening' || next === 'paused'
    $('listen-agreement').hidden = next !== 'asking'
    $('listen-bar').hidden = next === 'asking'
    $('conversation-samples').hidden = next !== 'off'
    $('listen').innerHTML = on || next === 'opening' ? '<i aria-hidden="true"></i>Stop listening' : 'Start listening'
    $('listen').setAttribute('aria-pressed', String(on))
    open.classList.toggle('recording', on)
    $('listen-status').textContent = message ?? {
      off: 'The microphone is off.', asking: '', opening: 'Opening the microphone…',
      listening: 'Microphone on. Listening to your partner.',
      sample: 'A made-up person with a computer voice and live captions. The microphone is off.', paused: 'Paused while My Voice speaks.'}[next]
  }

  // The talk is over. Your agent takes a last look at the plan.
  function ended(message) {
    show('off', message)
    // With a question still open, the way to your words stays.
    root.classList.toggle('ended', list.lastElementChild?.dataset.who === 'you')
    tell('my-voice-ended')
  }

  function row(who, stage, name = who === 'you' ? 'You' : 'Partner') {
    const item = document.createElement('li')
    item.dataset.who = who
    item.innerHTML = `<strong>${name}<small></small></strong><p></p>`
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
    item.querySelector('small').textContent = {hearing: 'Hearing…', draft: 'Draft', writing: 'Finishing…', failed: 'Not captioned', script: 'No caption. This is the script.'}[stage] ?? ''
    item.querySelector('p').textContent = text
    item.querySelector('.retry')?.remove()
    if (stage === 'final' && item.dataset.who === 'partner' && !inView(root)) { fresh = true; look() }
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
      tell('my-voice-heard')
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
    if (playing) talk?.quiet()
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
    if (root.hidden) return
    write(row('you', 'final'), 'final', detail.text)
    // The answer appears up here, so come back to it. Someone typing already is left alone.
    if (!inView(list) && document.activeElement?.id !== 'words') root.scrollIntoView({block: 'start'})
    if (!talk?.waiting) return
    talk.waiting = false
    $('replies').hidden = true
    talk.step++
    const {lines, over} = talk.script
    if (talk.step < lines.length) talk.timer = setTimeout(desk, BEAT, talk)
    else { endSample(); ended(over) }
  })

  // A sample conversation. The other person's recorded line is played and captioned like a real partner's.
  function endSample() {
    if (!talk) return
    clearTimeout(talk.timer)
    talk.quiet()
    talk.context.close().catch(() => {})
    talk = null
    $('replies').hidden = true
  }
  function sample(id) {
    clear()
    reveal(false)
    talk = {script: TALKS[id], step: 0, waiting: false, quiet() {}, context: new (globalThis.AudioContext || globalThis.webkitAudioContext)()}
    talk.context.resume().catch(() => {})
    show('sample')
    desk(talk)
  }
  function play(mine, sound) {
    return new Promise(done => {
      const buffer = mine.context.createBuffer(1, sound.length, RATE), source = mine.context.createBufferSource()
      buffer.getChannelData(0).set(sound)
      source.buffer = buffer
      source.connect(mine.context.destination)
      // A browser that blocks sound must not hold up the captions.
      const limit = setTimeout(done, sound.length / RATE * 1000 + 500)
      source.onended = () => { clearTimeout(limit); done() }
      mine.quiet = () => { try { source.stop() } catch { /* It already ended. */ } }
      source.start()
    })
  }
  async function desk(mine) {
    const {audio, text, replies} = mine.script.lines[mine.step], item = row('partner', 'hearing', mine.script.who)
    root.scrollIntoView({block: 'nearest'})
    let heard = ''
    try {
      const sound = samples(await (await fetch(audio)).arrayBuffer())
      if (talk !== mine) return
      const words = caption(wav(sound)).then(data => data.text, () => '')
      await play(mine, sound)
      heard = await Promise.race([words, new Promise(late => setTimeout(late, LATE, ''))])
    } catch { /* The script stands in for the caption. */ }
    if (talk !== mine) return
    write(item, heard ? 'final' : 'script', heard || text)
    mine.waiting = true
    tell('my-voice-heard')
    if (!replies) return
    const box = $('replies'), title = document.createElement('p')
    title.className = 'fine'
    title.textContent = 'Or tap a reply, choose how it should feel and press Speak.'
    box.replaceChildren(title, ...replies.map(line => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'quick'
      const words = document.createElement('span'), tone = document.createElement('small')
      words.textContent = line.text
      tone.textContent = 'Suggested tone: ' + line.tone[0].toUpperCase() + line.tone.slice(1)
      words.append(tone)
      button.append(words)
      button.onclick = () => use(line)
      return button
    }))
    box.hidden = false
    root.scrollIntoView({block: 'nearest'})
  }

  // The next conversation may be with someone else, so ask for agreement again.
  function clear(message) {
    endSample()
    segmenter.reset()
    closeMicrophone()
    wanted = agreed = false
    turns.clear()
    list.replaceChildren()
    empty()
    show('off', message)
    tell('my-voice-cleared')
  }
  function close() {
    clear()
    root.hidden = true
    fresh = false
    document.body.classList.remove('talking')
    open.setAttribute('aria-expanded', 'false')
    look()
  }
  // Pressing it again goes back to the conversation. Only Close and Clear remove words.
  open.onclick = () => {
    if (!root.hidden) { go(root, $('listen')); return }
    reveal(false)
    show('off')
    $('listen').focus({preventScroll: true})
    root.scrollIntoView({block: 'nearest'})
  }
  $('listen').onclick = () => {
    if (state === 'sample') { endSample(); show('asking') }
    else if (state !== 'off') { stop(); ended() }
    else if (agreed) start()
    else show('asking')
  }
  for (const [id, {title, agent}] of Object.entries(TALKS)) {
    if (agent) continue
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.talk = id
    button.textContent = title
    button.onclick = () => sample(id)
    $('conversation-samples').append(button)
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
  look()
  // A link that ends in #conversation opens this page here.
  if (location.hash === '#conversation') open.click()
  return {
    close, sample, root,
    open: () => root.hidden ? open.click() : go(root, $('listen')),
    // Someone is still talking, or their caption is on its way.
    hearing: () => [...turns.values()].some(({item}) => item.dataset.state !== 'failed'),
    // The last finished words on both sides, for the agent.
    turns: () => [...list.children].filter(({dataset}) => dataset.state === 'final' || dataset.state === 'script').slice(-8)
      .map(item => ({who: item.dataset.who, text: item.querySelector('p').textContent.slice(0, 600)})),
    // The agreement was for captions only. Ask again when an agent will read them too.
    agent(on) {
      if (on && $('listen-agent').hidden) {
        agreed = false
        if (session) stop('Your agent will read the captions now. Ask the other person again before you listen.')
      }
      $('listen-agent').hidden = !on
    }
  }
}
