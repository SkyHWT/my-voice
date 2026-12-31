// Lines written ahead of time, kept and compared only in this browser. A draft
// from signing is rarely word for word, so compare shared words and letter
// triples, each weighted by how rare it is in the list. Nothing is replaced
// here: the page offers close lines and the user picks one.
import {PHRASES,TONES} from './phrases.mjs'

export const MAX_LINES = 100
export const MAX_CHARS = 240
export const KEY = 'my-voice-lines-1'
// The longer a signed sentence, the less of it a right line has to share.
export const least = size => size<8 ? .3 : size<16 ? .25 : .2
// A word typed next to a signed sentence is certain, unlike the translation.
const TYPED = .3

const LIGHT = new Set(`a an the of to in on at by for from with and or but as is are was were be been being am it its this
  that these those i you he she we they me him her us them my your his our their do does did have has had will would can
  could should may might must not no so if then than there here about into over under up down out very just also please`.split(/\s+/))
// The first word of each group stands for the others.
const SAME = new Map(`zero 0|one 1|two 2|three 3|four 4|five 5|six 6|seven 7|eight 8|nine 9|ten 10|eleven 11|twelve 12|
  mom mother mommy mum|dad father daddy|grandma grandmother|grandpa grandfather|bathroom toilet restroom potty washroom|
  sick ill unwell|happy glad|big large|small little|start begin began|finish finished done end|child kid kids children|
  go goes went gone going|eat ate eaten food|drink drank thirsty|buy bought|bring brought|say said|tell told|see saw seen|get got|
  phone telephone cellphone|doctor physician|thanks thank|bye goodbye|hi hello hey|hurt pain ache|car automobile|home house|
  tv television|fast quick quickly|angry mad|people persons person|come came coming|take took taken|give gave given|think thought|
  know knew known|sleep slept asleep|write wrote written|sit sat|meet met|leave left|speak spoke talk|movie film|afraid scared|
  quiet silent|pretty beautiful`.split('|').flatMap(group=>{
    const all=group.trim().split(/\s+/)
    return all.map(word=>[word,all[0]])
  }))
const VALUES = new Map([...`zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen
  sixteen seventeen eighteen nineteen`.split(/\s+/).entries()].map(([value,word])=>[word,value]))
const TENS = new Map('twenty thirty forty fifty sixty seventy eighty ninety'.split(' ').map((word,i)=>[word,20+10*i]))
const NOT = /^(?:no|not|never|none|nothing|nobody|nowhere|neither|nor|without|cannot)$|n't$/
// Stems that lost a silent e with -ing or -ed. "cut" and "cute" stay two words.
const SILENT = /^[^aeiouy]*[aeiouy][^aeiouywxs]$|[^s]s$|[^z]z$|[vcu]$|dg$/

export function words(text) {
  return text.toLowerCase().replaceAll('’',"'").normalize('NFKD').replace(/[^\x00-\x7f]/g,'')
    .replace(/(\d),(?=\d)/g,'$1').match(/[a-z0-9]+(?:'[a-z]+)?/g) ?? []
}

export function stem(word) {
  if (SAME.has(word)) return SAME.get(word)
  if (word.endsWith("n't")) return 'not'
  let w=word.replace(/'(?:s|m|re|ve|ll|d)$/,'')
  if (w.length>4 && w.endsWith('ies')) w=w.slice(0,-3)+'y'
  else if (/(?:ss|x|z|ch|sh)es$/.test(w)) w=w.slice(0,-2)
  else if (w.length>3 && w.endsWith('s') && !'sui'.includes(w.at(-2))) w=w.slice(0,-1)
  for (const end of ['ing','ed']) {
    const cut=w.slice(0,-end.length)
    if (!w.endsWith(end) || cut.length<3 || !/[aeiouy]/.test(cut)) continue
    w=cut
    if (w.at(-1)===w.at(-2) && !'lsz'.includes(w.at(-1))) w=w.slice(0,-1)
    else if (SILENT.test(w)) w+='e'
    break
  }
  if (w.length>6 && w.endsWith('ly')) w=w.slice(0,-2)
  return SAME.get(w) ?? w
}

const common = word => LIGHT.has(word) || word.endsWith("n't") || LIGHT.has(word.replace(/'.*/,''))

function count(items) {
  const counts=new Map()
  for (const item of items) counts.set(item,(counts.get(item) ?? 0)+1)
  return counts
}

function terms(text) {
  const raw=words(text), stems=raw.map(stem), joined=' '+stems.join(' ')+' '
  const triples=[]
  for (let i=0;i+3<=joined.length;i++) triples.push(joined.slice(i,i+3))
  return {counts:[count(stems),count(triples)], light:raw.filter(common).map(stem)}
}

// A few Han characters can find a line without spaces or a word dictionary.
// Keep this literal search out of the word and trigram weights.
const hanQuery = text => text.trim().match(/^\p{Script=Han}{1,3}$/u)?.[0]

export class Finder {
  constructor(lines) {
    this.lines=lines
    this.size=lines.length
    const rows=lines.map(terms)
    this.light=new Set([...Array.from(LIGHT,stem),...rows.flatMap(row=>row.light)])
    this.seen=[0,1].map(kind=>count(rows.flatMap(row=>[...row.counts[kind].keys()])))
    this.rows=rows.map(row=>this.vectors(row.counts))
    this.values=lines.map(line=>read(line).flatMap(({value})=>value ?? []))
  }

  vectors(counts) {
    return counts.map((group,kind)=>{
      const weights=new Map()
      let sum=0
      for (const [key,times] of group) {
        const light=kind===0 && this.light.has(key) ? .25 : 1, known=this.seen[kind].get(key)
        // A word that no line contains still counts against every line.
        const weight=known ? (1+Math.log(times))*light*Math.log(1+this.size/known) : light*Math.log(1+this.size)
        sum+=weight*weight
        if (known) weights.set(key,weight)
      }
      return {weights,norm:Math.sqrt(sum) || 1}
    })
  }

  scores(text,typed='') {
    const han=hanQuery(text)
    if (han) return this.lines.map(line=>Number(line.includes(han)))
    const query=this.vectors(terms(text).counts), asked=read(typed)
    // A typed number counts whole. The 8 in 8:52 says nothing for 8:25.
    const told=(row,i)=>asked.filter(({word,value})=>value ? this.values[i].some(b=>within(value,b)) : row[0].weights.has(stem(word))).length
    return this.rows.map((row,i)=>[.6,.4].reduce((total,share,kind)=>{
      let dot=0
      for (const [key,weight] of query[kind].weights) dot+=weight*(row[kind].weights.get(key) ?? 0)
      return total+share*dot/query[kind].norm/row[kind].norm
    },asked.length ? TYPED*told(row,i)/asked.length : 0))
  }

  offer(text,typed,most=3) {
    const size=words(text).length
    if (!size && !hanQuery(text)) return []
    return this.scores(text,typed).map((score,index)=>({index,score})).filter(row=>row.score>=least(size))
      .sort((a,b)=>b.score-a.score || a.index-b.index).slice(0,most)
  }
}

// A close line can still say the opposite. Name a "not" or a number that only
// one side has. Skip "one", which is usually not a number.
const number = word => /\d/.test(word) || word!=='one' && VALUES.has(word) || TENS.has(word)

// An amount with everything that changes its meaning: sign, currency, cents,
// time, range, percent, degrees and place. Kept as text, so long numbers never round.
const quantity = /(?:[+\-−–]\s*)?(?:\p{Sc}\s*(?:[+\-−–]\s*)?)?(?:\d+(?:,\d{3})*(?:\.\d+|(?::\d+)+)?|\.\d+)(?:\s?[-−–/]\s?\p{Sc}?\d+(?:,\d{3})*(?:\.\d+|(?::\d+)+)?)?(?:(?:st|nd|rd|th)\b|\s?(?:[%‰]|\p{Sc}(?!\s?\d)|°(?:\s?[CF]\b)?))?/giu
// Keep all three groups together. Otherwise a different number or year can
// pass by finding the individual groups in unrelated parts of a saved line.
const phone = /(?:\+?1[-. ]?)?(?:\(\d{3}\)\s*\d{3}[-. ]?\d{4}|\d{3}[-. ]\d{3}[-. ]\d{4}|\d{10})(?!\d|[.,:]\d|[%‰°])/
const date = /(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{4})(?!\d)/
const numeric = new RegExp([phone,date,quantity].map(re=>re.source).join('|'),'giu')
const tokens = new RegExp(numeric.source+String.raw`|[ap]\.\s?m\b\.?|(?:km/h|m/s|mg/ml)\b|[a-zμ]+(?:'[a-z]+)?`,'giu')
const MONTH = new Map('january february march april may june july august september october november december'
  .split(' ').flatMap((word,i)=>[[word,i+1],[word.slice(0,3),i+1]]))
MONTH.set('sept',9)
// Spellings of one unit. The first word of each group stands for the others.
const UNITS = new Map(`$ dollar dollars usd|€ euro euros eur|£ gbp|¥ yen jpy|% percent|° degree degrees|cent cents|pound pounds|
  lb lbs|oz ounce ounces|kg kilo kilos kilogram kilograms|g gram grams|mg milligram milligrams|μg mcg microgram micrograms|
  km kilometer kilometers kilometre kilometres|m meter meters metre metres|cm centimeter centimeters centimetre centimetres|
  mm millimeter millimeters millimetre millimetres|mile miles|yard yards|foot feet ft|inch inches|l liter liters litre litres|
  ml milliliter milliliters millilitre millilitres|cl|hour hours hr hrs|minute minutes min mins|second seconds sec secs|
  day days|week weeks|month months|year years yr yrs|o'clock|am|pm|°c c celsius|°f f fahrenheit|mph|km/h|m/s|mg/ml|kwh|kw|hz|mb|gb|tb|
  cad|aud|cny yuan rmb|inr|chf|hkd|nzd|krw`.split('|').flatMap(group=>{
    const all=group.trim().split(/\s+/)
    return all.map(word=>[word,all[0]])
  }))
const CODE = /^(?:usd|eur|gbp|jpy|cad|aud|cny|inr|chf|hkd|nzd|krw)$/

// 08:30 is 8:30 and .50 is 0.5, but 7:05 is not 7:5.
const plain = text => text.includes(':') ? text.replace(/^0+(?=\d)/,'') :
  text.replace(/^\./,'0.').replace(/^0+(?=\d)/,'').replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'')
function amount(shown) {
  const text=shown.toLowerCase().replace(/[\s,]/g,'').replace(/[−–]/g,'-')
  const base={sign:'',money:'',mark:'',unit:''}
  if (shown.match(phone)?.[0]===shown) {
    const digits=shown.replace(/\D/g,'')
    return {...base,digits,phone:digits.slice(-10)}
  }
  if (shown.match(date)?.[0]===shown) {
    const parts=shown.split(/[-/]/)
    if (parts[0].length===4) parts.push(parts.shift())
    return {...base,digits:parts.map(plain).join('/')}
  }
  const mark=/[%‰]|°[cf]?|(?:st|nd|rd|th)$/
  return {sign:/^\p{Sc}?-/u.test(text) ? '-' : '', money:text.match(/\p{Sc}/u)?.[0] ?? '', raw:text,
    mark:text.match(mark)?.[0].replace(/^(?:st|nd|rd)$/,'th') ?? '', unit:'',
    digits:text.replace(/\p{Sc}/gu,'').replace(mark,'').replace(/^[+-]+/,'').replace(/[\d.:]+/g,plain)}
}
function measure(value,word) {
  const unit=UNITS.get(word)
  if (unit==="o'clock") value.digits+=value.digits.includes(':') ? '' : ':00'
  else if (/\p{Sc}/u.test(unit)) value.money ||= unit
  else if (/[%°]/.test(unit)) {
    if (!value.mark || value.mark==='°') value.mark=unit
  }
  else value.unit=unit
}

// The words and complete amounts of a text, in order, each as written there.
// "$25", "25 USD" and "twenty-five dollars" are the same amount.
const clock = text => text.replace(/(^|[^a-z])([ap])\.\s?m\b\.?/gi,'$1$2m')
function read(text,keepOffsets=false) {
  const raw=text.replaceAll('’',"'").replaceAll('µ','μ')
  const flat=keepOffsets ? raw : raw.replace(/(\d)(?=\p{No})/gu,'$1 ').normalize('NFKD').replace(/\p{M}/gu,'')
    .replaceAll('⁄','/')
  const items=Array.from(flat.matchAll(tokens),({0:text,index})=>{
    // The dash in COVID-19 joins two words. It is not a minus.
    const joined=/^[+\-−–]\D?\d/.test(text) && /[\p{L}\p{N}]/u.test(flat[index-1] ?? '')
    const pause=/\S\s+$/.test(flat.slice(0,index)) ? text.match(/^–\s+/)?.[0].length : 0
    const start=index+(joined ? 1 : pause || 0), end=index+text.length
    return {start,end,text:clock(flat.slice(start,end).toLowerCase())}
  })
  const found=[]
  for (let i=0;i<items.length;i++) {
    const word=items[i].text, tens=TENS.get(word)
    let {start}=items[i], value=null
    if (/\d/.test(word)) value=amount(word)
    else if (tens || VALUES.has(word)) {
      const next=tens && VALUES.get(items[i+1]?.text), whole=next>0 && next<10
      if (whole) i++
      value={sign:'',money:'',mark:'',unit:'',digits:String(tens ? tens+(whole ? next : 0) : VALUES.get(word))}
    }
    if (value) {
      const month=MONTH.get(found.at(-1)?.word)
      if (month && /^\d{1,2}(?:st|nd|rd|th)?$/.test(word) && +value.digits>=1 && +value.digits<=31 &&
          /^\.?\s*$/.test(flat.slice(items[i-1].end,start))) {
        start=found.pop().start
        value.digits=month+'/'+value.digits
        value.mark=''
        if (/^\d{4}$/.test(items[i+1]?.text) && /^,?\s+$/.test(flat.slice(items[i].end,items[i+1].start)))
          value.digits+='/'+items[++i].text
      }
      if (CODE.test(found.at(-1)?.word) && !value.money) {
        const code=found.pop()
        measure(value,code.word)
        start=code.start
      }
      const suffix=items[i+1]
      const letter=suffix?.start===items[i].end && /^[a-z]$/.test(suffix.text)
      if (letter && !value.mark && /^[cf]$/.test(suffix.text)) value.letter=suffix.text
      if (letter && found.slice(-2).some(item=>/^(?:apt|apartment|suite|room|unit|locker|gate|flat)$/.test(item.word)))
        value.unit='#'+items[++i].text
      else if (UNITS.has(suffix?.text)) measure(value,items[++i].text)
      else if (letter) value.unit='#'+items[++i].text
      if (value.mark==='°' && /^°[cf]$/.test(UNITS.get(items[i+1]?.text))) measure(value,items[++i].text)
    }
    found.push({word:value ? value.sign+value.money+value.digits+value.mark+(value.unit && '|'+value.unit) : word,
      value,one:word==='one',spoken:/^[a-z]/.test(word),start,end:items[i].end,shown:flat.slice(start,items[i].end)})
  }
  return found
}

// Does b say all that a says? "15 minutes" covers 15, and 8 pm covers 8:00.
// "-15", "1.5" and "$15" do not cover "15 kg".
const hour = ({digits,unit}) => /^(?:[ap]m)?$/.test(unit) ? digits.replace(/^(\d\d?):00$/,'$1') : digits
const covered = (a,b) => a.sign===b.sign && (a.digits===b.digits ||
  !a.money && !b.money && !a.mark && !b.mark && (!b.unit || /^[ap]m$/.test(b.unit)) && hour(a)===hour(b)) && (!a.money || a.money===b.money) &&
  b.mark.startsWith(a.mark) && (!a.unit || a.unit===b.unit)
// A search may also give one part of a time, a range or a date, as 8 does for 8:25.
const partOf = (a,b) => a.sign===b.sign && !a.money && !a.mark && !a.unit &&
  b.digits.split(/[-/:]/).includes(a.digits)
const within = (a,b) => covered(a,b) || partOf(a,b)

// More ways to find a line, never to authorize replacing a typed passage.
function clockTime({digits,unit}) {
  const match=digits.match(/^(\d\d?)(?::([0-5]\d))?$/)
  if (!match) return null
  const h=Number(match[1]), m=Number(match[2] ?? 0)
  if (!unit && match[2] && h<24) return h*60+m
  if (/^[ap]m$/.test(unit) && h>=1 && h<=12) return (h%12+(unit==='pm' ? 12 : 0))*60+m
  return null
}
function cents(a,b) {
  // Dollar amounts and unqualified cents. Never round or exchange currencies.
  if (a.money!=='$' || a.unit || b.money || b.unit!=='cent' || !/^\d+(?:\.\d{1,2})?$/.test(a.digits)) return false
  const [whole,fraction='']=a.digits.split('.')
  return plain(whole+fraction.padEnd(2,'0'))===b.digits
}
function searchAmount(a,b) {
  if (within(a,b)) return true
  if (!a.sign && !b.sign && !a.money && !b.money) {
    if (a.letter && b.unit==='#'+a.letter && a.digits===b.digits) return true
    if (a.mark==='th' && /^\d{1,2}\/\d{1,2}(?:\/\d{4})?$/.test(b.digits)) return b.digits.split('/')[1]===a.digits
  }
  if (a.sign!==b.sign || a.mark || b.mark) return false
  if (a.money || b.money) return cents(a,b) || cents(b,a)
  if (a.unit || b.unit) return clockTime(a)!==null && clockTime(a)===clockTime(b)
  if (b.phone) return b.phone===a.phone || b.phone.slice(-4)===a.raw ||
    b.phone.slice(-7)===a.raw?.replace('-','')
  return /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(b.digits) && b.digits.startsWith(a.digits+'/')
}

function claims(text) {
  const items=read(text), numbers=new Map()
  for (let i=0;i<items.length;i++) {
    let {word,shown,value,one,spoken}=items[i]
    if (!value) continue
    // The spoken clock: "at eight twenty-five" is 8:25.
    const next=items[i+1]
    if (items[i-1]?.word==='at' && spoken && Number(value.digits)<25 && next?.value && next.spoken && /^[1-5]\d$/.test(next.value.digits)) {
      value={...next.value,digits:value.digits+':'+next.value.digits}
      word=value.digits+(value.unit && '|'+value.unit)
      shown+=' '+next.shown
      one=false
      i++
    }
    numbers.set(word,{shown,value,one})
  }
  return {not:items.find(({word})=>NOT.test(word))?.shown,numbers}
}
// A line that only names the unit, "15 minutes" for 15, changes no amount.
const known = (a,b) => covered(b.unit ? a : {...a,unit:''},b)
const only = (x,y,has) => [...new Set([...(x.not && !y.not ? ['“'+x.not+'”'] : []),
  ...[...x.numbers.values()].filter(({value,one})=>!one && ![...y.numbers.values()].some(b=>has(value,b.value))).map(({shown})=>shown)])]
const list = items => items.length>2 ? items.slice(0,-1).join(', ')+' and '+items.at(-1) : items.join(' and ')

// What would be lost: a "not", a number, or a word the user typed.
export function leavesOut(line,draft,typed='',search=typed===draft && !longSearch(typed)) {
  // Only a stand-alone query may name part of a date or telephone number.
  // A replacement still has to account for the complete original message.
  if (search && matchQuery(line,read(typed),true)) return ''
  const known=new Set(words(line).map(stem)), shown=read(draft)
  const own=[...new Set(read(typed).filter(item=>!item.value).map(item=>item.word))].filter(w=>!known.has(stem(w)) && !common(w) && !number(w) && !NOT.test(w))
    .map(w=>'“'+(shown.find(({word})=>word===w)?.shown ?? w)+'”')
  const drops=[...only(claims(draft),claims(line),covered),...own]
  return drops.length ? 'This line leaves out '+list(drops)+'.' : ''
}

// Each clause with its content words, its numbers, and whether it is denied.
function clauses(text) {
  const plain=text.replaceAll('’',"'").toLowerCase().replace(/(\d),(?=\d)/g,'$1').replace(/\b(?:rather than|instead of)\b/g,', not')
  return plain.split(/[,;.!?…]+(?=\s|$)|\b(?:and|but|then)\b/).map(part=>{
    const words=part.match(/\d+(?:[:.]\d+)+|[a-z0-9]+(?:'[a-z]+)?/g) ?? []
    const facts=new Map([...claims(part).numbers].map(([value,{shown}])=>[value,shown]))
    return {facts,names:new Set(words.filter(w=>!number(w) && !NOT.test(w) && !common(w)).map(stem)),denied:words.some(w=>NOT.test(w))}
  })
}

// Both texts can hold the same words and still say something else. Point out a
// "not" or two numbers that seem to belong to another part of the sentence now.
export function swapped(text,draft) {
  const [now,was]=[text,draft].map(clauses)
  const home=(parts,key,kind)=>{
    const found=parts.filter(part=>part[kind].has(key))
    return found.length===1 ? found[0] : null
  }
  const moves={}
  for (const kind of ['names','facts']) for (const part of was) for (const key of part[kind].keys()) {
    const a=home(was,key,kind), b=home(now,key,kind)
    if (a && b && a.denied!==b.denied) moves[a.denied]=true
  }
  if (moves.true && moves.false) return 'Check “not”. It may be about something else now.'
  if (/\brespectively\b/i.test(text+' '+draft)) return ''
  const shared=(a,b)=>[...a.names].filter(name=>b.names.has(name)).length
  const numbers=was.flatMap(part=>[...part.facts.keys()]).filter(key=>home(was,key,'facts') && home(now,key,'facts'))
  for (const [i,a] of numbers.entries()) for (const b of numbers.slice(i+1)) {
    const [a0,b0]=[a,b].map(key=>home(was,key,'facts')), [a1,b1]=[a,b].map(key=>home(now,key,'facts'))
    // "At 8, not at 9" keeps its meaning as long as the "not" stays with the 9.
    if (a0.denied!==b0.denied && a0.denied===a1.denied && b0.denied===b1.denied) continue
    if (a0!==b0 && a1!==b1 && shared(a0,b1)+shared(b0,a1)>shared(a0,a1)+shared(b0,b1))
      return 'Check '+a0.facts.get(a)+' and '+b0.facts.get(b)+'. They may have changed places.'
  }
  return ''
}

// A wrong number, "not" or name still reads well, so a translation lists where
// they are. Every sentence starts with a capital. That alone is not a name.
const SCALE = /^(?:hundred|thousand|million|billion)$/
export function checks(text) {
  const plain=text.replaceAll('’',"'"), found=[]
  let last=null
  for (const {0:word,index:start} of plain.matchAll(/\d+(?:[:.,]\d+)*[a-z]*|(?:\p{L}\.){2,}|\p{L}+(?:['-]\p{L}+)*/gu)) {
    const low=word.toLowerCase(), end=start+word.length, gap=last ? plain.slice(last.end,start) : ''
    const opens=!last || /["“(]|[.!?…:]/.test(gap) && !(gap==='. ' && /^(?:dr|mrs?|ms|st)$/.test(last.low))
    const kind=low.split('-').some(part=>number(part) || SCALE.test(part)) ? 'number' : NOT.test(low) ? 'not' :
      /^\p{Lu}/u.test(word) && !/^(?:i(?:'.*)?|ok|tv)$/.test(low) ? 'name' : ''
    if (kind && kind!=='not' && kind===last?.kind && gap===' ') Object.assign(last,{end,low,alone:false})
    else found.push(last={start,end,low,kind,alone:opens && kind==='name'})
  }
  const spots=found.filter(({kind,alone})=>kind && !alone).map(({start,end,kind})=>({start,end,kind,text:text.slice(start,end)}))
  return spots.filter((spot,i)=>spot.kind!=='name' || spots.findIndex(({text})=>text===spot.text)===i)
}

// A line that adds who said it, a doubt or another person no longer says the same.
const DOUBT = /\b(?:maybe|perhaps|possibly|probably|apparently|allegedly|supposedly|might|unsure|uncertain)\b/i
const HEDGED = /\b(?:may|could|likely|seems?|not sure|(?:think|guess|suppose|doubt)s?)\b/i
const STATES = /(?:([a-z']+)\s+)?\b([a-z']+)\s+(?:(said|says|told|asked|reported|thinks|thought|believes|believed|doubts|doubted|heard|claims|claimed|suspects|guesses|wonders)|(?:say|think|believe|doubt|suspect|guess))\b/gi
function statements(text) {
  const found=new Map()
  for (const {0:shown,1:before='',2:who,3:verb} of text.replaceAll('’',"'").matchAll(STATES)) {
    const person=who.toLowerCase(), noun=/^(?:the|a|an|my|your|his|her|our|their|this|some)$/i.test(before)
    // "Did she say so?" and "Please say it" tell nothing about a third person.
    if (verb ? /^(?:who|what|which|that|it|this|there|i'?ve|you'?ve|we'?ve|they'?ve)$/.test(person) || !(noun || /^[A-Z]/.test(who) || /^(?:i|you|he|she|we|they|people)$/.test(person)) :
        !/^(?:i|you|we|they|people)$/.test(person) || /^(?:do|did|does|don't|didn't|doesn't)$/i.test(before)) continue
    found.set(person+(/doubt\w*$/i.test(shown) ? ' doubt' : ''),noun ? shown : shown.slice(before && before.length+1).trim())
  }
  return found
}
// Signs do not tell he from she, and a translation often mixes up I and we.
const PERSON = {i:'I',we:'I',you:'you',he:'they',she:'they',they:'they'}
const people = text => new Map(words(text).flatMap(word=>{
  const who=word.replace(/'.*/,'')
  return Object.hasOwn(PERSON,who) ? [[PERSON[who],who==='i' ? 'I' : who]] : []
}))
function qualifiers(line,draft) {
  const before=statements(draft), added=[...statements(line)].filter(([who])=>!before.has(who)).map(([,shown])=>shown)
  const doubt=line.match(DOUBT)?.[0]
  if (doubt && !DOUBT.test(draft) && !HEDGED.test(draft)) added.push(doubt)
  const now=people(line), was=people(draft), other=[...now.keys()].find(who=>!was.has(who))
  if (!added.length && other && [...was.keys()].some(who=>!now.has(who))) added.push(now.get(other))
  return [...new Set(added)].map(phrase=>'“'+phrase+'”')
}

export function difference(line,draft,typed) {
  const adds=[...only(claims(line),claims(draft),known),...qualifiers(line,draft)]
  return [adds.length && 'This line says '+list(adds)+'.',leavesOut(line,draft,typed,false),swapped(line,draft)].filter(Boolean).join(' ')
}

export const STARTER = Object.freeze([...Object.values(PHRASES),
  'Could you write that down for me?',
  "I'm deaf. Please look at me when you talk.",
  'How much does this cost?',
  'Where is the train station?',
  "I'm running late. Please wait for me.",
  'Can we sit outside?',
  "I'm allergic to nuts.",
  'What time does the store close?',
  'Happy birthday! I brought you a gift.',
  'You did that all by yourself!',
  'I really like your jacket.',
  "Let's meet tomorrow morning.",
  "Please don't tell anyone yet.",
  "I didn't understand. Could you say it again?"
])

// Every word of the request occurs in the line, in any form.
export function covers(line,request) {
  const known=new Set(words(line).map(stem))
  return words(request).every(word=>known.has(stem(word)))
}

// Only the spelling may differ: "can't" is "cannot", "two" is 2, 08 is 8.
const ENDINGS = {"n't":'not',"'m":'am',"'re":'are',"'ve":'have',"'ll":'will',"'d":'would'}
const WHOLE = {"can't":'can not',cannot:'can not',"won't":'will not',"shan't":'shall not',"let's":'let us'}
function literal(text) {
  return read(text).flatMap(item=>{
    const {word,value}=item, end=Object.keys(ENDINGS).find(part=>word.endsWith(part))
    if (value) return [item]
    return (Object.hasOwn(WHOLE,word) ? WHOLE[word].split(' ') : end ? [word.slice(0,-end.length),ENDINGS[end]] :
      /^(?:it|he|she|that|there|here|what|where|who|how)'s$/.test(word) ? [word.slice(0,-2),'is'] : [word]).map(part=>({word:part}))
  })
}

// Letters the word search cannot see, such as Chinese.
const unseen = text => /[\p{L}\p{N}]/u.test(text.normalize('NFKD').replace(/μg\b/gi,'').replace(/[\x00-\x7f]/g,''))
export const written = text => /[\p{L}\p{N}]/u.test(text)
// Up to three typed words are a search. More is a message of its own.
export const protectedText = text => /\p{N}/u.test(text) || words(text).some(word=>number(word) || NOT.test(word))
export const message = text => words(clock(text)).length>3 || unseen(text)
// A formatted date or phone number can contain three groups on its own.
const longSearch = text => message(text.replace(phone,'0').replace(date,'0'))

// The part of an edited sentence that is new, in whole words.
export function edited(old,now) {
  const size=Math.min(old.length,now.length), inWord=/[\p{L}\p{N}'’]/u
  let start=0, tail=0
  while (start<size && old[start]===now[start]) start++
  while (tail<size-start && old.at(-1-tail)===now.at(-1-tail)) tail++
  let end=now.length-tail
  // A correction may touch just the minus sign, currency or fractional digits.
  // Include the whole new amount in the protected portion, including its unit.
  for (const item of read(now,true)) {
    if (!item.value || start>item.end || end<item.start || (end>start && (start===item.end || end===item.start))) continue
    start=Math.min(start,item.start)
    end=Math.max(end,item.end)
  }
  while (start && inWord.test(now[start-1]) && inWord.test(now[start] ?? '')) start--
  while (end && end<now.length && inWord.test(now[end-1]) && inWord.test(now[end])) end++
  return now.slice(start,Math.max(start,end))
}

// Can the line replace this typed text? Longer text, numbers and "not" have to
// be in it word for word, in the same order. A few plain words may change form,
// and a short number may be part of more: 15 is in "15 minutes", 8 is in 8:25.
export function holds(line,typed,match=within) {
  if (unseen(typed)) {
    const there=claims(line).numbers
    return key(line).includes(key(typed)) && [...claims(typed).numbers.keys()].every(value=>there.has(value))
  }
  const short=match===searchAmount ? !longSearch(typed) : !message(typed)
  if (short && !protectedText(typed)) return covers(line,typed)
  const said=literal(line), asked=literal(typed)
  const meets=(a,b)=>a.word===b?.word || short && a.value && b?.value && match(a.value,b.value)
  return said.some((_,i)=>asked.every((a,j)=>meets(a,said[i+j])))
}
const STREETS = new Map(Object.entries({st:'street',ave:'avenue',ln:'lane',rd:'road',blvd:'boulevard',dr:'drive',ct:'court'}))
const STREET_TYPES = new Set(STREETS.values())
const searchWord = word => stem(STREETS.get(word) ?? word)
// A high score for a shared house number cannot override a different street.
function streetConflict(line,asked) {
  const [house,name,kind]=asked
  if (!house?.value || !name || name.value || common(name.word)) return false
  const items=read(line)
  return items.some(({word},i)=>{
    if (word!==house.word || !items[i+2]) return false
    const type=searchWord(items[i+2].word)
    return STREET_TYPES.has(type) && (name.word!==items[i+1].word ||
      kind && STREET_TYPES.has(searchWord(kind.word)) && searchWord(kind.word)!==type)
  })
}
// A single misspelled keyword is a last resort for the search box. Never
// correct numbers, units, dates, negation or words attached to signed text.
const keyword = word => /^[a-z]{3,}$/.test(word) && !common(word) && !NOT.test(word) && !number(word) &&
  word!=='one' && !SCALE.test(word) && !UNITS.has(word) && !MONTH.has(word) && !/^(?:north|south|east|west|right|left)$/.test(word)
function closeWord(a,b,anchored) {
  if (b.length<4 || Math.abs(a.length-b.length)>1 || !keyword(b) || a===b) return false
  if (a.length<b.length) [a,b]=[b,a]
  let i=0
  while (a[i]===b[i]) i++
  // "pain" and "paint" or "medication" and "meditation" are different words.
  if (a.length>b.length) return i>0 && (i<b.length || anchored || a[i-1]===a[i]) && a.slice(i+1)===b.slice(i)
  return a[i]===b[i+1] && a[i+1]===b[i] && a.slice(i+2)===b.slice(i+2)
}
// True for a complete match, the proposed spelling for a one-word correction,
// false if anything else (especially a number or negation) would be missing.
function matchQuery(line,asked,search) {
  const there=read(line), raw=words(line), known=new Set(raw.map(searchWord))
  const compare=search ? searchAmount : within
  const anchored=asked.some(x=>x.value)
  let correction
  for (const {word,value} of asked) {
    if (value) {
      if (!there.some(b=>b.value && compare(value,b.value))) return false
    } else if (NOT.test(word)) {
      if (!there.some(b=>NOT.test(b.word))) return false
    } else if (!known.has(searchWord(word))) {
      if (!search || correction || !keyword(word) || word.length<4 && !anchored) return false
      correction=raw.map(w=>w.replace(/'s$/,'')).find(w=>closeWord(word,w,anchored))
      if (!correction) return false
    }
  }
  return correction ?? true
}
const amounts = text => read(text).filter(({value,one})=>value && !one).map(({shown})=>shown)

// The part of a message a saved line would stand for: the sentence just signed,
// the run of signs, or a request of up to three typed words. A line has to hold
// all typed text in needs. The words in search only help to find it, and wide is
// the part to replace once the line holds those too.
export function spans(text,blocks=[],said=null) {
  if (!text.trim()) return []
  if (said) {
    const {start,end}=said, now=text.slice(start,end), at=now.indexOf(said.text), heard=new Set(read(said.text).map(({word})=>word))
    const fresh=part=>read(part).filter(({word})=>!heard.has(word)).map(({shown})=>shown).join(' ')
    if (at<0) return [{start,end,needs:[edited(said.text,now.trim())].filter(part=>message(part) || protectedText(part)),whole:true,typed:fresh(now)}]
    // A typed message next to the sentence stays as it is.
    const own={start:start+at,end:start+at+said.text.length}
    const sides=[now.slice(0,at),now.slice(at+said.text.length)], near=sides.map(part=>!message(part))
    const wide={start:near[0] ? start : own.start,end:near[1] ? end : own.end}
    const around=sides.filter((part,i)=>near[i] && written(part)), typed=fresh(text.slice(wide.start,wide.end))
    // So does a typed number or "not", unless the line holds it.
    return [around.some(protectedText) ? {...own,needs:[],whole:true,typed,search:around,wide} : {...wide,needs:[],whole:true,typed}]
  }
  // Only a standalone query can replace Han text. Next to signs it stays protected.
  if (!blocks.length) return longSearch(text) && !hanQuery(text) ? [] : [{start:0,end:text.length,needs:amounts(text),typed:'',search:[text]}]
  const end=blocks.at(-1).end
  const between=i=>text.slice(blocks[i-1].end,blocks[i].start)
  const run=first=>{
    const start=blocks[first].start
    const around=[first ? '' : text.slice(0,start),text.slice(end)].filter(written), needs=blocks.map((_,i)=>i>first ? between(i) : '').filter(written)
    if (!around.length || message(around.join(' '))) return {start,end,needs,typed:''}
    return {start,end,needs,typed:around.join(' ').trim(),search:around,wide:{start:first ? start : 0,end:text.length}}
  }
  // Signs that follow a complete typed sentence can also stand on their own.
  const last=blocks.findLastIndex((_,i)=>i && written(between(i)))
  return last>0 && /(?:[.!?…]["'”’)]*|\n)\s*$/.test(between(last)) ? [run(0),run(last)] : [run(0)]
}
// Typed search words have done their job once the line holds them.
export const reach = ({start,end,wide,search},line) => wide && search.every(piece=>holds(line,piece)) ? wide : {start,end}

export const clean = text => text.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu,c=>/\s/.test(c) ? ' ' : '').replace(/\s+/gu,' ').trim()
export const same = (a,b) => key(a)===key(b)
const key = text => clean(text).replaceAll('’',"'").toLowerCase()

function browserStorage() {
  // Reading the property itself can throw when a browser blocks storage.
  try { return globalThis.localStorage ?? null } catch { return null }
}

// The list survives until the user deletes it. An emptied list stays empty.
export class Shelf {
  constructor(storage=browserStorage()) {
    this.storage=storage
    this.kept=Boolean(storage)
    this.load()
  }

  load() {
    // If a write failed, the unsaved list is the only copy for this tab.
    if(this.lines && !this.kept)return
    let raw, saved
    try { raw=this.storage?.getItem(KEY) } catch { this.kept=false }
    try { saved=JSON.parse(raw ?? 'null') } catch { saved=null }
    const lines=Array.isArray(saved) ? saved.filter(row=>typeof row?.text==='string')
      .map(({text,tone})=>({text:clean(text),...(TONES.includes(tone) ? {tone} : {})}))
      .filter(({text})=>text && text.length<=MAX_CHARS).slice(0,MAX_LINES) : null
    this.lines=lines ?? STARTER.map(text=>({text}))
    this.finder=null
  }

  save() {
    this.finder=null
    if(!this.kept)return
    try {
      this.storage.setItem(KEY,JSON.stringify(this.lines))
      this.kept=true
    } catch { this.kept=false }
  }

  find(text) { return this.lines.find(line=>same(line.text,text)) }
  get own() { return this.lines.some(line=>!STARTER.some(text=>same(line.text,text))) }

  // New lines go first, in the order they were written.
  add(texts,tone) {
    const result={added:0,repeated:0,long:0,full:0}, fresh=[]
    for (const raw of texts) {
      const text=clean(raw)
      if (!text) continue
      const known=this.find(text) ?? fresh.find(line=>same(line.text,text))
      if (known) {
        if (tone) known.tone=tone
        result.repeated++
      } else if (text.length>MAX_CHARS) result.long++
      else if (this.lines.length+fresh.length>=MAX_LINES) result.full++
      else {
        fresh.push({text,...(tone ? {tone} : {})})
        result.added++
      }
    }
    this.lines=[...fresh,...this.lines]
    this.save()
    return result
  }

  remove(text) {
    this.lines=this.lines.filter(line=>!same(line.text,text))
    this.save()
  }

  clear() {
    this.lines=[]
    this.save()
  }

  restore() {
    const own=this.lines.filter(line=>!STARTER.some(text=>same(line.text,text)))
    const before=this.lines.length
    this.lines=[...own,...STARTER.map(text=>this.find(text) ?? {text})].slice(0,Math.max(MAX_LINES,own.length))
    this.save()
    return this.lines.length-before
  }

  // Lines that would drop or change typed text listed in needs are never offered.
  offer(text,typed='',needs=[],search=[],most=3) {
    this.finder ??= new Finder(this.lines.map(line=>line.text))
    const found=this.finder.offer(text,typed,needs.length || search.length ? Infinity : most)
    // A number can be spelled another way in the line: fifteen is 15, 5pm is 5 pm.
    const query=!typed && search.length===1 && search[0]===text
    const protectedSearch=search.some(protectedText)
    const asked=search.flatMap(piece=>read(piece))
    if (protectedSearch || query && !found.length && words(text).some(keyword)) {
      const seen=new Set(found.map(({index})=>index))
      const nearby=new Map()
      this.lines.forEach((line,index)=>{
        const match=matchQuery(line.text,asked,query)
        if (match===true && !seen.has(index) && protectedSearch) found.push({index,score:TYPED})
        else if (typeof match==='string') nearby.set(index,match)
      })
      // When different spellings fit the same request, let the user keep typing.
      if (new Set(nearby.values()).size===1 && !found.some(({index})=>!nearby.has(index)))
        for (const index of nearby.keys()) if (!seen.has(index)) found.push({index,score:TYPED})
      found.sort((a,b)=>b.score-a.score || a.index-b.index)
    }
    return found.map(({index,score})=>({...this.lines[index],score})).filter(line=>
      needs.every(piece=>holds(line.text,piece,query ? searchAmount : within)) &&
      !(query && streetConflict(line.text,asked))).slice(0,most)
  }
}
