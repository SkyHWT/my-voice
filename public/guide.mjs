import { SIGNS } from './phrases.mjs'

// Short descriptions in our own words. The optional dictionary links leave the app.
export const GUIDE = [
  ['thirsty','Slide the tip of your index finger down the front of your throat.','t/thirsty'],
  ['sad','Hold both hands open in front of your face, palms toward you. Move them down together.','s/sad'],
  ['where','Point your index finger up and move it side to side a few times.','w/where'],
  ['water','Spread your index, middle and ring fingers into a W. Tap the index finger by your lips twice.','w/water'],
  ['thank you','Start with flat fingertips near your mouth. Move your hand out and slightly down. Try it with three different faces.','t/thankyou']
]

export function guide(container) {
  const instructions=document.createElement('p')
  const link=document.createElement('a')
  const tabs=document.createElement('div')
  link.target='_blank'
  link.rel='noopener noreferrer'
  tabs.className='bar'
  container.append(tabs,instructions,link)
  for (const [word,text,slug] of GUIDE) {
    const btn=document.createElement('button')
    btn.textContent=word
    btn.onclick=()=>{
      for(const b of tabs.children) b.setAttribute('aria-pressed',String(b===btn))
      instructions.textContent=text
      link.textContent='See “'+word+'” in the ASL University dictionary ↗'
      link.href='https://www.lifeprint.com/asl101/pages-signs/'+slug+'.htm'
    }
    tabs.append(btn)
  }
  tabs.firstElementChild.click()
}

export function band(top1) {
  if (top1>=.8) return ['high','Reads well']
  if (top1>=.6) return ['mid','Check it']
  return ['low','Often confused']
}

export function dictionary(word) {
  return 'https://www.signingsavvy.com/search/'+encodeURIComponent(word)
}

export function inventory(container) {
  const search=document.createElement('input')
  const summary=document.createElement('p')
  const list=document.createElement('ul')
  search.type='search'
  search.id='sign-search'
  search.placeholder='Search all 250 signs'
  search.setAttribute('aria-label',search.placeholder)
  search.setAttribute('aria-controls','sign-list')
  search.autocomplete='off'
  summary.id='sign-summary'
  summary.setAttribute('role','status')
  list.id='sign-list'
  const rows=SIGNS.map(({label,lookup,word,top1})=>{
    const row=document.createElement('li')
    const link=document.createElement('a')
    link.href=dictionary(lookup)
    link.target='_blank'
    link.rel='noopener noreferrer'
    link.textContent=(label==='potty' ? word : label)+' ↗'
    const badge=document.createElement('span')
    const [tier,title]=band(top1)
    badge.dataset.band=tier
    badge.textContent=title
    badge.title=(100*top1).toFixed(1)+'% of this sign’s clips matched first in the author’s test.'
    row.append(link,badge)
    return {row,searchTerms:[label,lookup,word].join(' ').toLowerCase()}
  })
  list.append(...rows.map(r=>r.row))
  search.oninput=()=>{
    const query=search.value.trim().toLowerCase()
    let count=0
    for(const {row,searchTerms} of rows){
      row.hidden=!searchTerms.includes(query)
      if (!row.hidden) count++
    }
    summary.textContent=count
      ? count+' of 250 · Based on how often each sign was read correctly in GestureSign’s test. Links open Signing Savvy.'
      : 'No match. Type the word or teach your own gesture.'
  }
  search.oninput()
  container.replaceChildren(search,summary,list)
}
