import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Finder,Shelf,holds,message,reach,spans} from '../public/lines.mjs'

// Follow the same path as the editor, including its replacement range.
function search(shelf,text) {
  const [span]=spans(text)
  assert.ok(span)
  const found=shelf.offer(text,span.typed,span.needs,span.search)
  for (const line of found) {
    assert.deepEqual(reach(span,line.text),{start:0,end:text.length})
    assert.ok(holds(line.text,text))
  }
  return found.map(line=>line.text)
}

test('one or two Han characters find a saved line by contiguous text',()=>{
  const shelf=new Shelf(null)
  shelf.add(['你可真行！','我真的喜欢你。','See you 明天！','𠮷野家在哪里？'],'happy')
  assert.deepEqual(search(shelf,'真'),['你可真行！','我真的喜欢你。'])
  assert.deepEqual(search(shelf,' 真行 '),['你可真行！'])
  assert.deepEqual(search(shelf,'行真'),[])
  assert.deepEqual(search(shelf,'你真'),[])
  assert.deepEqual(search(shelf,'明天'),['See you 明天！'])
  assert.deepEqual(search(shelf,'𠮷野'),['𠮷野家在哪里？'])
  assert.equal(shelf.offer('真行')[0].tone,'happy')
  shelf.remove('你可真行！')
  assert.deepEqual(search(shelf,'真行'),[])
})

test('Han searches respect the three-result limit and leave English scores alone',()=>{
  const finder=new Finder(['Water, 水','水杯','我想喝水。','喝水吗？','Can I have water?'])
  const before=finder.scores('water')
  assert.deepEqual(finder.scores('水'),[1,1,1,1,0])
  assert.deepEqual(finder.offer('水').map(row=>row.index),[0,1,2])
  assert.deepEqual(finder.scores('water'),before)
})

test('typed Han next to a sign or a translation is still a protected message',()=>{
  assert.ok(message('你好'))
  const text='Hello. 你好'
  for (const [span] of [spans(text,[{start:0,end:6}]),spans(text,[],{start:0,end:text.length,text:'Hello.'})]) {
    const {end}=reach(span,'Hello everyone!')
    assert.equal(text.slice(end),' 你好')
  }
  assert.deepEqual(spans('你好 8:30'),[])
})
