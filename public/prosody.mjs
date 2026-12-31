// Acoustic measurements from the actual decoded mono buffer. Neither the tone
// label nor its style settings enter the pitch, energy or pause estimates.
const silenceDb = -48
const median = values => values.sort((a,b)=>a-b)[Math.floor(values.length/2)]
const interval = (startMs,endMs)=>({startMs,endMs,durationMs:endMs-startMs})

// Downsample by averaging to bound the work on a 48 kHz device.
function reduce(samples,rate) {
  const stride=Math.max(1,Math.round(rate/8000))
  const signal=new Float32Array(Math.floor(samples.length/stride))
  for(let i=0,j=0;i<signal.length;i++) {
    let s=0
    for(let k=0;k<stride;k++,j++) s+=samples[j]
    signal[i]=Number.isFinite(s) ? s/stride : 0
  }
  return {signal,rate:rate/stride}
}

// Normalized autocorrelation on a 40 ms frame. Choose the shortest strong
// period to avoid counting two cycles as one. No pitch for unvoiced frames.
function tracker(rate) {
  const n=Math.round(rate*.040)
  const lo=Math.floor(rate/500), hi=Math.ceil(rate/85)
  const frame=new Float32Array(n), corr=new Float32Array(hi+2)
  return (signal,center)=>{
    const from=center-Math.floor(n/2)
    if(from<0 || from+n>signal.length) return null
    let mean=0
    for(let i=0;i<n;i++) mean+=signal[from+i]
    for(let i=0;i<n;i++) frame[i]=signal[from+i]-mean/n
    let peak=0
    for(let lag=lo-1;lag<=hi+1;lag++) {
      let cross=0,power=0
      for(let i=lag;i<n;i++){
        const a=frame[i],b=frame[i-lag]
        cross+=a*b
        power+=a*a+b*b
      }
      corr[lag]=2*cross/(power+1e-10)
      if(lag>=lo && lag<=hi)peak=Math.max(peak,corr[lag])
    }
    for(let lag=lo;lag<=hi;lag++) {
      const a=corr[lag-1],b=corr[lag],c=corr[lag+1]
      if(b<.68 || b<peak*.92 || b<=a || b<c)continue
      const hz=rate/(lag+.5*(a-c)/(a-2*b+c))
      if(hz>=85 && hz<=500) return Math.round(hz*10)/10
    }
    return null
  }
}

function endingOf(points,last,durationMs) {
  const start=last?.startMs ?? Math.max(0,durationMs-400)
  const end=last?.endMs ?? durationMs
  const voiced=points.filter(p=>p.ms>=start && p.ms<=end && p.hz!==null).map(p=>p.hz)
  if(voiced.length<5)return {startHz:null,endHz:null,direction:'unknown'}
  const n=Math.floor(voiced.length/3)
  const startHz=Math.round(median(voiced.slice(0,n)))
  const endHz=Math.round(median(voiced.slice(-n)))
  const change=12*Math.log2(endHz/startHz)
  const direction=Math.abs(change)<.5 ? 'level' : change>0 ? 'rising' : 'falling'
  return {startHz,endHz,direction}
}

export function analyze(samples,sampleRate,timing) {
  if(!Number.isFinite(sampleRate)||sampleRate<2000)throw RangeError('Invalid sample rate')
  const {signal,rate}=reduce(samples,sampleRate)
  const durationMs=Math.round(samples.length*1000/sampleRate)
  const words=Array.isArray(timing?.words) ? timing.words.map(pair=>{
    if(!Array.isArray(pair) || pair.length!==2 || !pair.every(Number.isFinite))return null
    const [start,end]=pair
    // Allow rounding at the end of a browser-resampled buffer.
    if(start<0 || start>=end || start>=durationMs || end>durationMs+2)return null
    return interval(start,Math.min(end,durationMs))
  }) : []
  const focus=Number.isInteger(timing?.focus) && words[timing.focus] ? timing.focus : null
  const focusMs=focus===null ? null : words[focus].durationMs
  const stepMs=Math.min(20,Math.max(5,Math.ceil(durationMs/700)))
  const radius=Math.round(rate*.005)
  const pitch=tracker(rate), points=[], pauses=[]
  let quietStart=null
  for(let ms=0;ms<durationMs;ms+=stepMs) {
    const i=Math.round(ms*rate/1000)
    const from=Math.max(i-radius,0),to=Math.min(i+radius,signal.length)
    let power=0
    for(let k=from;k<to;k++)power+=signal[k]**2
    const db=10*Math.log10(power/Math.max(1,to-from)+1e-10)
    const quiet=db<silenceDb
    if(quiet)quietStart??=ms
    else if(quietStart!==null){
      if(quietStart>0 && ms-quietStart>=120)pauses.push(interval(quietStart,ms))
      quietStart=null
    }
    points.push({ms,hz:quiet?null:pitch(signal,i),db:Math.round(db*10)/10})
  }
  // Smooth isolated octave errors, never interpolate over a gap.
  const hz=points.map(p=>p.hz)
  for(let i=1;i<hz.length-1;i++) {
    if(hz[i-1] && hz[i] && hz[i+1])points[i].hz=median(hz.slice(i-1,i+2))
  }
  const ending=endingOf(points,words.at(-1),durationMs)
  return {durationMs,points,words,focus,focusMs,ending,pauses}
}

function svgElement(tag,attrs) {
  const el=document.createElementNS('http://www.w3.org/2000/svg',tag)
  for(const [name,value] of Object.entries(attrs))el.setAttribute(name,String(value))
  return el
}

const directions={rising:'Ends higher',falling:'Ends lower',level:'Ends level',unknown:'Ending unclear'}
function caption(fig,tag,css,text) {
  const el=document.createElement(tag)
  el.className=css
  el.textContent=text
  fig.append(el)
}

export function draw(container,items,active=null) {
  const duration=Math.max(1,...items.map(item=>item.analysis.durationMs))
  const x=ms=>+(4+472*ms/duration).toFixed(2)
  // One shared logarithmic pitch axis and time axis for every reading.
  let low=150, high=285
  for(const {analysis} of items)for(const {hz} of analysis.points)if(hz!==null){
    low=Math.min(low,hz)
    high=Math.max(high,hz)
  }
  const y=hz=>+(60-52*Math.log(hz/low)/Math.log(high/low)).toFixed(2)
  const figures=items.map(({tone,text,analysis})=>{
    const {durationMs,ending,focus,words,points,pauses}=analysis
    const name=tone[0].toUpperCase()+tone.slice(1)
    const tokens=text.match(/[A-Za-z0-9]+(?:['’][A-Za-z0-9]+)*/g) ?? []
    const word=focus!==null && tokens.length===words.length ? tokens[focus] : null
    const fig=document.createElement('figure')
    fig.dataset.tone=tone
    if(tone===active)fig.className='playing'
    const cap=document.createElement('figcaption')
    const seconds=(durationMs/1000).toFixed(2)
    const desc=[name+' lasts '+seconds+' seconds.']
    caption(cap,'strong','tone-name',name)
    const svg=svgElement('svg',{role:'img',viewBox:'0 0 480 68',width:'100%',height:68,preserveAspectRatio:'none'})
    if(word){
      const {startMs,endMs,durationMs:time}=words[focus]
      caption(cap,'span','focus-label','“'+word+'” · '+Math.round(time)+' ms')
      desc.push('Emphasis on '+word+' lasts '+Math.round(time)+' milliseconds.')
      svg.append(svgElement('rect',{class:'focus-band',x:x(startMs),width:x(endMs)-x(startMs),
        y:1,height:66,rx:5,fill:'currentColor',opacity:.13}))
    }
    caption(cap,'span','ending',directions[ending.direction])
    caption(cap,'span','duration',seconds+' s')
    if(ending.direction==='unknown')desc.push('Ending pitch unclear.')
    else desc.push('Ending pitch is '+ending.direction+', from '+ending.startHz+' to '+ending.endHz+' hertz.')
    if(pauses.length)desc.push('Pauses in milliseconds, '+pauses.map(p=>p.durationMs).join(', ')+'.')
    svg.setAttribute('aria-label',desc.join(' '))
    // Group short strokes of equal thickness to keep the SVG small. No line
    // crosses a frame with unknown pitch, even in the middle of a word.
    const strokes=new Map()
    for(let i=1;i<points.length;i++){
      const a=points[i-1],b=points[i]
      if(a.hz===null || b.hz===null)continue
      const width=1+Math.round(Math.max(0,Math.min(1,((a.db+b.db)/2+45)/38))*6)
      const seg='M'+x(a.ms)+' '+y(a.hz)+'L'+x(b.ms)+' '+y(b.hz)
      strokes.set(width,(strokes.get(width)??'')+seg)
    }
    for(const [width,d] of strokes)svg.append(svgElement('path',{class:'pitch',d,
      fill:'none',stroke:'currentColor','stroke-width':width,'stroke-linecap':'round'}))
    fig.append(cap,svg)
    return fig
  })
  container.replaceChildren(...figures)
}
