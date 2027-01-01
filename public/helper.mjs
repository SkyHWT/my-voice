import {icon, face} from './icons.mjs'

// The agent inside a conversation. It plans from one goal, follows the captions and proposes the
// next line by itself. It cannot speak: a line only goes to the editor, and only Speak says it.
const SAMPLE = {talk: 'repair', answer: 'Alex Kim', goal: "Pick up my bike from the repair shop. It's a week late and I'm a little upset, but I want to stay polite. I'm deaf, so please text me, don't call."}
const OFF = 'Your agent can’t answer right now. Sign or type as usual.'
const PAUSE = 900                  // ms to wait for more from the other person
const PATIENCE = 6000              // ms after which it answers what was said so far
// The suggested tone first, then two others for the same words.
const WAYS = {calm: ['calm', 'gentle', 'happy'], happy: ['happy', 'playful', 'calm'], gentle: ['gentle', 'calm', 'sad'],
  playful: ['playful', 'happy', 'gentle'], sad: ['sad', 'gentle', 'calm'], angry: ['angry', 'calm', 'sad']}
const title = word => word[0].toUpperCase() + word.slice(1)

// What the checks did, in a few words.
export function checks({tries, dropped, kept}) {
  const text = dropped.length ? 'Left out a line with ' + dropped.join(' and ') + '.'
    : tries > 1 ? 'Asked twice for a usable line.' : 'Checked: no new names, numbers or days.'
  return text + (kept ? ' Saved from an earlier run of this sample.' : '')
}

export function mountHelper(talk, use, start) {
  const {root} = talk
  const panel = document.createElement('section'), next = document.createElement('div')
  panel.id = 'helper'
  panel.setAttribute('aria-label', 'Your agent')
  panel.innerHTML = `
    <form id="helper-form">
      <label for="helper-goal">What do you need to get done?</label>
      <p class="fine">Tell your agent once. It makes a plan, follows the captions and suggests your next line. You choose what is spoken.</p>
      <textarea id="helper-goal" rows="2" maxlength="240" required placeholder="Return a jacket. I have the receipt. Please write prices down for me."></textarea>
      <div class="bar"><button id="helper-start" class="primary">Make a plan</button>
        <button type="button" id="helper-mine" class="plain" hidden>Use what I signed</button>
        <button type="button" id="helper-sample" class="plain">Watch it at a repair shop</button></div>
      <small>Your goal, your answers, the captions and what you speak here go to OpenRouter’s free AI models. Their providers may keep them and train on them. Leave out private details.</small>
    </form>
    <div id="helper-plan" hidden>
      <div class="line"><h3>${icon('star', 18)}Your agent’s plan</h3><button id="helper-forget" class="lite">New goal</button></div>
      <p id="helper-what"></p>
      <ul id="helper-todo"></ul>
      <details id="helper-more"><summary></summary><div id="helper-asks"></div><ul id="helper-facts"></ul></details>
      <div id="helper-lines" role="group" aria-label="Lines to start with"></div>
    </div>
    <p id="helper-status" role="status"></p>`
  root.querySelector('.line').after(panel)
  next.id = 'helper-next'
  next.hidden = true
  next.setAttribute('aria-live', 'polite')
  root.querySelector('#turns-empty').after(next)
  const $ = id => root.querySelector('#' + id)
  const say = text => { $('helper-status').textContent = text }

  let visit = null, asking = null, timer, since = 0, sample = false, leaving = false
  async function call(data, method = data ? 'POST' : 'GET') {
    asking?.abort()
    const mine = asking = new AbortController(), limit = setTimeout(() => mine.abort(), 27000)
    try {
      const response = await fetch('/api/agent', {method, signal: mine.signal, ...(data && {body: JSON.stringify(data)}),
        headers: {'Content-Type': 'application/json', 'X-My-Voice': '1'}})
      const body = await response.json()
      if (asking !== mine) return null
      if (!response.ok) throw Error(body.error || OFF)
      return body
    } catch (error) {
      if (asking !== mine) return null
      throw Error(error.name === 'AbortError' || error instanceof TypeError || error instanceof SyntaxError ? OFF : error.message)
    } finally { clearTimeout(limit) }
  }

  function button(line) {
    const b = document.createElement('button'), words = document.createElement('span'), tone = document.createElement('small')
    b.type = 'button'
    b.className = 'quick'
    words.textContent = line.text
    tone.insertAdjacentHTML('afterbegin', face(line.tone))
    tone.append(title(line.tone))
    words.append(tone)
    b.append(words)
    b.onclick = () => use({...line, ways: WAYS[line.tone]})
    return b
  }
  function note(text, name = 'fine') {
    const p = document.createElement('p')
    p.className = name
    p.textContent = text
    return p
  }
  // One question to the person, here or ahead of time in the plan.
  function question(text, done) {
    const form = document.createElement('form'), label = document.createElement('label'), input = document.createElement('input'), b = document.createElement('button')
    label.textContent = text
    input.maxLength = 120
    input.required = true
    input.autocomplete = 'off'
    if (sample) input.value = SAMPLE.answer
    b.className = 'plain'
    b.textContent = 'Tell my agent'
    label.append(input)
    form.append(label, b)
    form.onsubmit = async event => {
      event.preventDefault()
      b.disabled = true
      try {
        const body = await call({question: text, answer: input.value})
        if (body) { show(body); done() }
      } catch (error) { b.disabled = false; say(error.message) }
    }
    return form
  }

  function show(body) {
    visit = body
    talk.agent(Boolean(visit))
    $('helper-form').hidden = Boolean(visit)
    $('helper-plan').hidden = !visit
    if (!visit) return
    $('helper-what').textContent = visit.goal
    $('helper-todo').replaceChildren(...visit.todo.map((item, i) => {
      const row = document.createElement('li'), label = document.createElement('label'), box = document.createElement('input')
      box.type = 'checkbox'
      box.checked = item.done
      box.onchange = async () => {
        visit.todo[i].done = box.checked
        if (leaving) lastLook()
        try { await call({done: visit.todo.flatMap(({done}, n) => done ? [n] : [])}) } catch (error) { say(error.message) }
      }
      label.append(box, item.text)
      row.append(label)
      return row
    }))
    const {questions, facts} = visit
    $('helper-more').hidden = !questions.length && !facts.length
    $('helper-more').firstChild.textContent = questions.length ? 'They may ask you something. Answer ahead' : 'What your agent knows'
    $('helper-asks').replaceChildren(...questions.map(text => question(text, () => say('Your agent will use that.'))))
    $('helper-facts').replaceChildren(...facts.map(fact => Object.assign(document.createElement('li'), {textContent: fact.question + ' ' + fact.answer})))
    // Lines to open with. Once the other person has spoken, the next step takes their place.
    const begun = talk.turns().length > 0
    panel.classList.toggle('begun', begun)
    $('helper-lines').replaceChildren(...(begun ? [] : [note('Start with one of these, or sign and type your own.'), ...visit.lines.map(button)]))
  }

  // Your agent ticks only what it is sure of, and the last line comes after its last step.
  // So when the talk ends, the person settles the rest. No model is asked.
  function lastLook() {
    if (!visit || !talk.turns().some(({who}) => who === 'you')) return
    leaving = true
    const open = visit.todo.filter(({done}) => !done).length
    say(!open ? 'Everything on your list is done.'
      : `Before you go: ${open === 1 ? '1 thing is' : open + ' things are'} still open. Tick what you got done.`)
  }

  async function plan(goal) {
    leaving = false
    $('helper-start').disabled = $('helper-sample').disabled = true
    say('Your agent is making a plan… This can take up to 25 seconds.')
    try {
      const body = await call({goal})
      if (!body) return false
      show(body)
      say(checks(body))
      return true
    } catch (error) { say(error.message); return false }
    finally { $('helper-start').disabled = $('helper-sample').disabled = false }
  }

  // The other person finished a sentence. Nobody has to press anything.
  function heard() {
    if (!visit) return
    leaving = false
    clearTimeout(timer)
    asking?.abort()
    asking = null
    since ||= Date.now()
    $('helper-lines').replaceChildren()
    next.replaceChildren(note('Your agent is reading that…'))
    next.hidden = false
    timer = setTimeout(listen, PAUSE)
  }
  function listen() {
    if (talk.hearing() && Date.now() - since < PATIENCE) timer = setTimeout(listen, PAUSE / 3)
    else { since = 0; step() }
  }
  async function step() {
    let body
    try { body = await call({turns: talk.turns()}) }
    catch (error) {
      const again = document.createElement('button')
      again.className = 'plain'
      again.textContent = 'Try again'
      again.onclick = heard
      return next.replaceChildren(note(error.message), again)
    }
    if (!body) return
    show(body)
    say('')
    const parts = []
    if (body.read) parts.push(note(body.read, 'helper-read'))
    if (body.action === 'ask_user') parts.push(note('You haven’t told your agent this, so it won’t guess.'), question(body.question, heard))
    else if (body.action === 'private') parts.push(note('They may want something private. Type it yourself. Your agent doesn’t need to know it.'))
    else if (body.action === 'wait') parts.push(note('Nothing to answer yet.'))
    else parts.push(...body.replies.map(button), note(checks(body)))
    next.replaceChildren(...parts)
    next.scrollIntoView({block: 'nearest'})
  }
  function quiet() {
    clearTimeout(timer)
    since = 0
    asking?.abort()
    asking = null
    next.hidden = true
    next.replaceChildren()
  }

  $('helper-form').onsubmit = event => {
    event.preventDefault()
    sample = false
    plan($('helper-goal').value)
  }
  const words = document.getElementById('words')
  const mine = () => { $('helper-mine').hidden = !words.value.trim() }
  $('helper-mine').onclick = () => { $('helper-goal').value = words.value.trim(); $('helper-goal').focus() }
  words.addEventListener('input', mine)
  new MutationObserver(mine).observe(root, {attributes: true, attributeFilter: ['hidden']})
  $('helper-sample').onclick = async () => {
    sample = true
    $('helper-goal').value = SAMPLE.goal
    if (await plan(SAMPLE.goal)) talk.sample(SAMPLE.talk)
  }
  $('helper-forget').onclick = async () => {
    quiet()
    sample = false
    try { await call({}, 'DELETE') } catch (error) { return say(error.message) }
    show(null)
    $('helper-goal').value = ''
    say('Forgotten. Your agent has no goal now.')
    $('helper-goal').focus()
  }
  addEventListener('my-voice-heard', heard)
  addEventListener('my-voice-said', quiet)
  addEventListener('my-voice-ended', lastLook)
  addEventListener('my-voice-cleared', () => { quiet(); if (leaving) say(''); leaving = false; if (visit) show(visit) })

  const privacy = document.createElement('p')
  privacy.textContent = 'Your agent works only after you give it a goal. Then your goal, your answers to its questions, the captions and what you speak in this conversation go through our server to OpenRouter’s free AI models. Their providers may keep them and train on them. Phone, card and account numbers are taken out first. Your goal, its plan and your answers stay on this server for one day or until you press New goal. The other person’s words are not saved here.'
  document.getElementById('privacy-info').append(privacy)
  if (start) {
    start.hidden = false
    start.onclick = () => { talk.open(); $('helper-goal').focus({preventScroll: true}) }
  }
  // It remembers an unfinished visit after a reload or a nap.
  call().then(body => {
    if (!body?.visit) return
    sample = body.visit.goal === SAMPLE.goal
    show(body.visit)
    const left = body.visit.todo.filter(({done}) => !done).length
    say(left ? `Your agent remembers this visit. ${left} still to do.` : 'Your agent remembers this visit.')
  }).catch(() => {})
}
