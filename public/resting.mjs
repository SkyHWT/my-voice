// A hand lying on the desk or folded in the lap is in view, but it is not signing.
// Counting it would keep a recording open and could make the model read the wrong
// hand. Distances are in shoulder widths, so sitting near or far makes no difference.
const PALM = [0,5,9,13,17], TIPS = [4,8,12,16,20]
const STILL = .12 // a hand moving less than this lies still
const LEAVE = .25 // a resting hand must move this far to count again
const AWAY = 400  // ms out of view before a hand starts afresh
const WAIST = .75 // below the shoulders. In 200 videos of real signers, 93% of resting hands were lower.

const located = p => Number.isFinite(p?.x) && Number.isFinite(p?.y)
const gap = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1])

// The palm first, then each fingertip. x is scaled to image heights.
function spots(points, aspect) {
  const known = PALM.map(i=>points[i]).filter(located)
  if (!known.length) return null
  const mean = key => known.reduce((sum,p)=>sum+p[key],0)/known.length
  return [[mean('x')*aspect,mean('y')],...TIPS.map(i=>points[i]).filter(located).map(p=>[p.x*aspect,p.y])]
}

// The same places seen from the shoulders, in shoulder widths.
function fromBody(a, b, aspect) {
  const dx = (a.x-b.x)*aspect, dy = a.y-b.y, size = dx*dx+dy*dy
  const mx = (a.x+b.x)/2*aspect, my = (a.y+b.y)/2
  return ([x,y]) => [(dx*(x-mx)+dy*(y-my))/size,(dx*(y-my)-dy*(x-mx))/size]
}

// How long every point has stayed within the limit in one view, looking back from now.
function stillFor(trail, view, limit) {
  const last = trail.at(-1)
  if (!last.views[view]) return 0
  const box = last.views[view].map(([x,y])=>[x,x,y,y])
  let since = last.time
  for (let i=trail.length-2;i>=0;i--) {
    const {views:{[view]:at},time} = trail[i]
    if (!at) break
    for (const [j,[x,y]] of at.entries()) {
      const b = box[j]
      if (!b) continue
      b[0]=Math.min(b[0],x); b[1]=Math.max(b[1],x); b[2]=Math.min(b[2],y); b[3]=Math.max(b[3],y)
      if (Math.hypot(b[1]-b[0],b[3]-b[2])>limit) return last.time-since
    }
    since = time
  }
  return last.time-since
}

// Every place is kept in two views. A hand on the desk stays put in the picture while
// the body sways. A hand at rest stays put next to the shoulders while a phone held in
// the other hand moves the whole picture. Lying still in one view is enough.
// hold: ms a hand may stay still in the air before the sign counts as finished.
export function createRestTracker(hold = 1500) {
  const sides = {}, memory = Math.min(hold,4000)
  let opened
  return (hands, {pose,aspect = 1,time}) => {
    opened ??= time
    const a = pose?.[11], b = pose?.[12], known = located(a) && located(b)
    const span = Math.max(.1,known ? Math.hypot((a.x-b.x)*aspect,a.y-b.y) : aspect/4)
    const waist = known ? (a.y+b.y)/2+WAIST*span : .8
    const body = known && span>.1 ? fromBody(a,b,aspect) : null
    const units = [span,1]
    const moving = {}
    for (const {side,points} of hands) {
      const at = spots(points,aspect)
      if (!at) continue
      const views = [at,body && at.map(body)], palm = views.map(v=>v?.[0])
      const floor = Math.min(waist,.8), low = at[0][1]>floor
      const off = home => units.map((unit,i)=>home[i] && palm[i] ? gap(home[i],palm[i])/unit : Infinity)
      const near = home => !!home && Math.min(...off(home))<=LEAVE
      let s = sides[side]
      if (!s || time-s.time>AWAY) {
        // Back at its old place it still rests. A hand that is low, or was there
        // when the camera opened, has not begun.
        const home = near(s?.home) ? s.home : low || time-opened<300 ? palm : null
        // Some people start to sign before the camera is ready. Watch a raised hand more closely.
        s = sides[side] = {trail:[],home,busy:!home,air:false,off:0,until:s?.until,early:hold<Infinity && !!home && !low && time-opened<300}
      }
      s.time = time
      s.trail.push({time,views})
      while (s.trail.length>2 && s.trail[1].time<=time-memory) s.trail.shift()
      if (!s.busy) {
        if (s.early && time-s.trail[0].time>=300 && units.every((unit,i)=>!views[i] || stillFor(s.trail,i,STILL*unit)<300)) {
          s.early = false
          s.busy = true
        } else if (near(s.home)) {
          s.off = 0
          const far = off(s.home)
          s.home = s.home.map((was,i)=>{
            if (!palm[i]) return was
            // The camera or the body has moved, not the hand. Start afresh in that view.
            if (!was || far[i]>LEAVE && far[1-i]<=STILL) return palm[i]
            // Follow the slow sway of the body.
            return was.map((v,k)=>v+(palm[i][k]-v)*.03)
          })
        } else if (++s.off>1) {
          s.early = false
          s.busy = true
          s.air = s.home[0][1]<=floor
        }
      } else {
        const idle = Math.max(...units.map((unit,i)=>stillFor(s.trail,i,STILL*unit))), back = near(s.home)
        if (idle>=(back ? 300 : low ? 600 : hold)) {
          s.busy = false
          s.off = 0
          s.home = palm
          // Keep half a second of a pose held in the air, it can be the sign.
          s.until = time-(back || low ? idle : idle-500)
        }
      }
      if (s.busy) {
        s.until = time
        // Whether this movement began from a pose held in the air.
        moving[side] = {height:(waist-at[0][1])/span,low,air:s.air}
      }
    }
    return {moving,ended:Math.max(...Object.values(sides).map(s=>s.until ?? -Infinity),-Infinity)}
  }
}
