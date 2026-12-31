import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {Finder,Shelf,STARTER,KEY,MAX_LINES,MAX_CHARS,checks,covers,difference,edited,holds,leavesOut,message,reach,spans,swapped,clean,stem} from '../public/lines.mjs'

// Hand-written lines and requests with scores from an independent Python version.
const known=JSON.parse(readFileSync(new URL('./lines.json',import.meta.url),'utf8'))
globalThis.fetch=()=>{throw Error('Matching must stay on the page')}

function storage(start={}) {
  const data=new Map(Object.entries(start))
  return {getItem:k=>data.get(k) ?? null,setItem(k,v){data.set(k,String(v))},data}
}

test('scores match the independent version for every list and request',()=>{
  let rows=0
  for(const {name,lines,rows:requests} of known.sets){
    const finder=new Finder(lines)
    for(const {text,scores} of requests){
      const actual=finder.scores(text)
      assert.equal(actual.length,scores.length)
      actual.forEach((score,i)=>assert.ok(Math.abs(score-scores[i])<1e-6,name+' · '+text+' · '+score+' ≠ '+scores[i]))
      rows++
    }
  }
  assert.equal(rows,152)
  assert.deepEqual(known.starter,[...STARTER])
})

test('word forms meet, look-alikes do not',()=>{
  for(const [a,b] of [['likes','liking'],['closed','close'],['stopped','stop'],['stories','story'],['boxes','box'],['toilet','bathroom'],["don't",'not'],['mother','mom']])
    assert.equal(stem(a),stem(b),a+' '+b)
  for(const [a,b] of [['cut','cute'],['hop','hope'],['bus','us'],['this','his'],['red','read']])
    assert.notEqual(stem(a),stem(b),a+' '+b)
})

test('a sign or a short request brings up the right line, an unrelated one brings up nothing',()=>{
  const shelf=new Shelf(null)
  const first=text=>shelf.offer(text)[0]?.text
  assert.equal(first('water'),'Can I have some water?')
  assert.equal(first('toilet'),'I need the bathroom.')
  assert.equal(first('store close'),'What time does the store close?')
  assert.equal(first('nuts'),"I'm allergic to nuts.")
  assert.equal(first("don’t tell"),"Please don't tell anyone yet.")
  for(const text of ['','  ','…','🙂','giraffe','the','My dog is brown.'])assert.equal(first(text),undefined,text)
  assert.ok(shelf.offer('where').length<=3)
})

test('a rough sentence finds the line it was meant to be',()=>{
  const shelf=new Shelf(null)
  const first=text=>shelf.offer(text)[0]?.text
  assert.equal(first('It is your birthday and I have a present, a gift for you.'),'Happy birthday! I brought you a gift.')
  assert.equal(first('The train will wait, where is the station located?'),'Where is the train station?')
  assert.equal(first('He is not able to understand, so say that one more time again.'),"I didn't understand. Could you say it again?")
  for(const text of ['The museum opened a new wing.','My brother is a teacher in Osaka.','Do you like coffee?'])assert.equal(first(text),undefined,text)
})

test('one typed word finds a line the translation missed',()=>{
  const shelf=new Shelf(null), wrong='The museum opened a new wing near the old river last year.'
  assert.deepEqual(shelf.offer(wrong),[])
  assert.equal(shelf.offer(wrong+' allergic','allergic')[0].text,"I'm allergic to nuts.")
  assert.equal(shelf.offer(wrong+' jackets','jackets')[0].text,'I really like your jacket.')
  assert.deepEqual(shelf.offer(wrong+' giraffe','giraffe'),[])
  assert.ok(covers('I really like your jacket.','jackets liked'))
  assert.ok(!covers('I really like your jacket.','jacket shoes'))
})

test('a missing not or number is pointed out in either direction',()=>{
  assert.equal(difference("Please don’t tell anyone yet.",'Tell everyone now.'),"This line says “don't”.")
  assert.equal(difference('I have received reports.','I have not received reports.'),'This line leaves out “not”.')
  assert.equal(difference('Meet me at 5.','Meet me at three.'),'This line says 5. This line leaves out three.')
  assert.equal(difference('Meet me at five.','Meet me at 5.'),'')
  assert.equal(difference("I can't come.",'I will never come.'),'')
  assert.equal(difference('That one is nice.','That is nice.'),'')
  assert.equal(difference('It costs fifteen dollars.','It costs fifty dollars.'),'This line says fifteen dollars. This line leaves out fifty dollars.')
  assert.equal(difference('The bus leaves at 8:25.','The bus leaves at eight twenty-five.'),'')
  assert.equal(difference('Take bus 21.','Take bus twenty four.'),'This line says 21. This line leaves out twenty four.')
  assert.equal(difference('How much does this cost?','It costs $1,250.50, not $3,000, at 08:30.'),'This line leaves out “not”, $1,250.50, $3,000 and 08:30.')
  assert.equal(difference('Come at 8:30.','Come at 08:15.'),'This line says 8:30. This line leaves out 08:15.')
})

test('facts that changed places are pointed out, a new word order is not',()=>{
  const moved=(a,b)=>`Check ${a} and ${b}. They may have changed places.`, not='Check “not”. It may be about something else now.'
  for(const [draft,text,note] of [
    ['Call my mom at 8:00, not at 9:00.','Call my mom at 9:00, not at 8:00.',not],
    ['Call my mom at 8:00, not at 9:00.','Do not call my mom at 9:00, but call her at 8:00.',''],
    ['Call my mom at 8:00, not at 9:00.','Call my mom at 8:00 rather than 9:00.',''],
    ['I want water, not milk.','I want milk, not water.',not],
    ['I want water, not milk.','I don’t want milk, but I want water.',''],
    ['I ordered 2 cups of milk and 5 cups of water.','I ordered 5 cups of milk and 2 cups of water.',moved(2,5)],
    ['I ordered 2 cups of milk and 5 cups of water.','I ordered five cups of water and two cups of milk.',''],
    ['Call my mom at 3:30 and my dad at 4:45.','Call my dad at 3:30 and my mom at 4:45.',moved('3:30','4:45')],
    ['Call my mom at 3:30 and my dad at 4:45.','Call my mom and my dad at 3:30 and 4:45, respectively.',''],
    ['I need help.','I do not need help.',''],['','Hello.','']])
    assert.equal(swapped(text,draft),note,text)
  assert.equal(difference('Meet me at 6, not 5.','We can meet at 5, not at 6.'),not)
})

test('typed words that a line would drop are named',()=>{
  assert.equal(leavesOut("I'm allergic to nuts.",'nuts','nuts'),'')
  assert.equal(leavesOut("I'm allergic to nuts.",'Tom’s nuts tomorrow','Tom’s nuts tomorrow'),"This line leaves out “Tom's” and “tomorrow”.")
  assert.equal(leavesOut("I'm allergic to nuts.",'the nuts please','the nuts please'),'')
  assert.equal(difference('Meet me at 5.','Do not meet me at 6. Tom','tom'),'This line says 5. This line leaves out “not”, 6 and “Tom”.')
})

test('a line may replace typed text only if it holds that text',()=>{
  // From a review of this page: signed "hello", then typed text, then signed "quiet".
  const conflicts=[
    ["I can't keep the room",'Hello, I can keep the room quiet.'],['I do not need it','Hello, I do need it quiet.'],
    ['I need 2 hours of','Hello, I need 3 hours of quiet.'],['until 8:30 I need it','Hello, until 8:00 I need it quiet.'],
    ['at 8 not 9 please be','Hello, at 9 not 8 please be quiet.'],
    ['I need 3 chairs and 2 hours of','Hello, I need 2 chairs and 3 hours of quiet.'],
    ["I can't stay. Please be",'Hello, I can stay. Please be quiet.'],['Call me at 5. I need it','Hello, call me at 6. I need it quiet.'],
    ['the room must stay','Hello, the room needs to remain quiet.']]
  const safe=[
    ['I need 2 hours of','Hello, I need 2 hours of quiet.'],['I cannot keep the room','Hello, I cannot keep the room quiet.'],
    ['at 8 not 9 please be','Hello, at 8 not 9 please be quiet.'],["I can’t keep the room",'Hello, I cannot keep the room quiet.'],
    ['I need 2 hours of','Hello, I need two hours of quiet.'],['until 8:30 I need it','Hello, until 08:30 I need it quiet.'],
    ["it's twenty-five, isn't it",'Hello, it is 25, is not it quiet?'],['the','Hello, the room is quiet.'],['rooms','Hello, my room is quiet.']]
  for(const [typed,line] of conflicts){
    const shelf=new Shelf(null)
    shelf.add([line])
    assert.equal(shelf.offer('hello '+typed+' quiet')[0].text,line,'Not a fair test: '+line)
    assert.ok(!holds(line,typed) && !shelf.offer('hello '+typed+' quiet','',[typed]).some(found=>found.text===line),typed)
  }
  for(const [typed,line] of safe)assert.ok(holds(line,typed),typed)
  assert.ok(!holds('Give me one minute.','two') && !holds('I need it now.','not') && holds('I do not need it now.','not'))
  // Letters the search cannot see still count as typed text.
  assert.ok(!holds('Hello.','你好') && holds('你好 means hello.','你好') && holds('My name is Zoë.','Zoë'))
  assert.ok(message('你好') && message('I will be there') && !message('late today') && !message('Zoë 🙂'))
})

test('a typed amount, time or unit cannot be replaced by a different one',()=>{
  const conflicts=[
    ['-5 degrees','5 degrees'],['−$20','$20'],['10%','$10'],['€15','$15'],
    ['$2.05','$2.5'],['3.01 liters','3.1 liters'],['1.25','1:25'],['3–5 minutes','3.5 minutes'],
    ['+5','-5'],['7:05','7:5'],['5','5%'],['.05 mg','.5 mg'],['3 kg','3 g'],
    ['6°C','6°F'],['7 ml','7 mg'],['£1,245.50','$1,245.50'],['$5','$5.05'],
    ['9007199254740992','9007199254740993'],['USD 20','20'],['5 µg','5 g']
  ]
  for(const [a,b] of conflicts)for(const [from,to] of [[a,b],[b,a]]){
    const typed='the value is '+from+'. Please be', line='Hello, the value is '+to+'. Please be quiet.'
    const shelf=new Shelf(null)
    shelf.add([line])
    // Alone, a bare number is a search, so 5 may find "5%". In longer text it may not.
    assert.ok(!holds(line,typed) && holds(line,from)===/^\d\d?$/.test(from),from+' → '+to)
    assert.ok(!shelf.offer('hello '+typed+' quiet','',[typed]).some(x=>x.text===line),typed)
    assert.ok(difference(line,'hello '+typed+' quiet').includes(from.normalize('NFKC')),from)
  }
})

test('a typed number finds its line in any spelling, but never another amount',()=>{
  const [stay,bus,meet,price,quiet,dose,floor,phone,paid,cold,train,rent,age,flight,sick,ready]=['I have 15 minutes, not 50.','The bus leaves at 8:25.',
    'Meet me at 5 pm.','It costs 20 dollars.','I need 2 hours of quiet.','I take 5 mg every morning.','My room is on the 3rd floor.','My phone is at 5%.',
    'I paid $2.50 for it.','It was -5 degrees this morning.','My train is at 7:05.','The rent is $1,250 a month.',"I'm twenty-five years old.",
    'My flight is AA 176 at 6 a.m.','I had COVID-19 last year.','I need 3–5 minutes to get ready.']
  const find=(typed,...lines)=>{
    const shelf=new Shelf(null), [{needs,search}]=spans(typed)
    shelf.clear()
    shelf.add(lines)
    return shelf.offer(typed,'',needs,search).map(line=>line.text)
  }
  for(const [typed,line] of [['15',stay],['fifteen',stay],['15 min',stay],['not 50',stay],['8',bus],['08:25',bus],['bus 8:25',bus],['5pm',meet],['5 p.m.',meet],
    ['5 o’clock',meet],['$20',price],['twenty',price],['cost 20',price],['two',quiet],['2 hrs',quiet],['5mg',dose],['3',floor],['3rd floor',floor],['5 percent',phone],
    ['2.5',paid],['−5 degrees',cold],['7:05',train],['1250',rent],['25',age],['6am',flight],['covid 19',sick],['3-5 min',ready]])
    assert.deepEqual(find(typed,line,'Can I bring my dog?'),[line],typed)
  for(const [typed,line] of [['$2.05',paid],['50 minutes',stay],['8:52',bus],['8:05',bus],['5 kg',dose],['$5',phone],['€20',price],['5 degrees',cold],
    ['7:50',train],['7:5',train],['$125',rent],['3.5 minutes',ready],['6 pm',flight],['15 hours',stay]])
    assert.deepEqual(find(typed,line),[],typed)
})

test('a right line in other words carries no notice',()=>{
  for(const [line,draft] of [['Please say that again.','Please repeat that again.'],['What did she say?','What did she tell you?'],['I have 15 minutes, not 50.','I have 15, not 50.'],
    ['Meet me at 5 pm.','Meet me at 5.'],['Meet me at 5 pm.','Meet me at 5:00.'],["Dinner is at 8 o'clock.",'Dinner is at 8:00.'],['They are my friends.','These are my friends.'],
    ['He is my brother.','brother'],['I might be late.','I may be late.'],['It costs $20.','It costs twenty dollars.'],['I had COVID-19 last year.','I had covid 19 last year.'],
    ['It’s late – 5 people are waiting.','It is late, five people are waiting.'],['My phone is at 5%.','My phone is at five percent.']])
    assert.equal(difference(line,draft),'',line)
  // Signs do not tell he from she, but another person or hour is worth a look.
  assert.equal(difference('She left at 5 pm.','He left at 5 pm.'),'')
  assert.equal(difference('He left at 5 pm.','I left at 5 am.'),'This line says 5 pm and “he”. This line leaves out 5 am.')
  assert.equal(difference('My doctor said I can go home.','I can go home.'),'This line says “My doctor said”.')
})

test('typed words next to a translation go once a line holds them',()=>{
  const bus='The bus leaves at 8:25.', cannot='I cannot come today.', said={start:6,end:0,text:'It is going soon.'}
  const use=(before,after,line)=>{
    const text='Hello '+before+said.text+after, [span]=spans(text,[],{...said,end:text.length}), {start,end}=reach(span,line)
    return text.slice(0,start)+line+text.slice(end)
  }
  assert.equal(use('',' 8:25',bus),'Hello '+bus)
  assert.equal(use('not ','',cannot),'Hello '+cannot)
  assert.equal(use('',' bus',bus),'Hello '+bus)
  // A number the line does not have stays, and so does a typed message.
  assert.equal(use('',' 8:52',bus),'Hello '+bus+' 8:52')
  assert.equal(use('',' I hope you come too.',bus),'Hello '+bus+' I hope you come too.')
  const shelf=new Shelf(null), text=said.text+' fifteen', [span]=spans(text,[],{...said,start:0,end:text.length})
  shelf.add(['Take bus 15.'])
  assert.equal(shelf.offer(text,span.typed,span.needs,span.search)[0].text,'Take bus 15.')
})

test('equivalent times, numbers, sign variants and ranges can still be offered',()=>{
  for(const [from,to] of [['−5 degrees','-5 degrees'],['$20','$20'],['10%','10 %'],['€15','€15'],
    ['$2.05','$2.05'],['3.1 liters','3.1 liters'],['08:30','8:30'],['3–5 minutes','3-5 minutes'],
    ['07:00','7:00'],['-$5.00','$-5'],['$1,250.50','$1250.5'],['5kg','5 kg']]){
    const typed='the value is '+from+'. Please be', line='Hello, the value is '+to+'. Please be quiet.'
    const shelf=new Shelf(null)
    shelf.add([line])
    assert.ok(holds(line,typed),from)
    assert.ok(shelf.offer('hello '+typed+' quiet','',[typed]).some(x=>x.text===line),from)
    assert.equal(difference(line,'hello '+typed+' quiet'),'',from)
  }
})

test('corrections inside a number protect the complete new amount',()=>{
  for(const [from,to] of [['$2.5','$2.05'],['5 kg','5 g'],['5','−5'],['$20','€20'],['10','10%'],['−5','5']])
    assert.equal(edited('It was '+from+'.','It was '+to+'.'),to)
})

test('added speakers and uncertainty are named before choosing a line',()=>{
  const original='I can keep the room quiet.'
  for(const prefix of ['I doubt','she said','Tom said','maybe','they think']){
    assert.ok(difference(prefix+' '+original,original).includes('“'+prefix+'”'))
    assert.equal(difference(prefix+' '+original,prefix+' '+original),'')
  }
})

test('typing inside a translated sentence is found in whole words',()=>{
  const old='The bus leaves at 8 today.'
  for(const [now,part] of [
    ['The bus leaves at 9 today.','9'],['The train leaves at 8 today.','train'],['The bus leaves at 8, I am not sure about today.',', I am not sure about'],
    ['The bus leaves at 8 today and I will not wait.','and I will not wait'],['The bus at 8 today.','']])
    assert.equal(edited(old,now).trim(),part,now)
  assert.equal(edited(old,old),'')
})

test('lines stay until deleted, and an emptied list stays empty',()=>{
  const store=storage(), shelf=new Shelf(store)
  assert.equal(shelf.lines.length,STARTER.length)
  assert.ok(!store.data.has(KEY),'Reading the starter lines wrote something')
  assert.deepEqual(shelf.add(['  My own\tline. ','my own line.','','x'.repeat(MAX_CHARS+1)],'happy'),{added:1,repeated:1,long:1,full:0})
  assert.deepEqual(new Shelf(store).find('MY OWN LINE.'),{text:'My own line.',tone:'happy'})
  shelf.add(['My own line.'],'sad')
  assert.equal(new Shelf(store).find('My own line.').tone,'sad')
  shelf.remove('my own line.')
  assert.equal(new Shelf(store).find('My own line.'),undefined)
  shelf.clear()
  assert.deepEqual(new Shelf(store).lines,[])
  assert.deepEqual(new Shelf(store).offer('water'),[])
  assert.equal(shelf.own,false)
  shelf.add(['Mine.'])
  assert.equal(shelf.own,true)
  assert.equal(shelf.restore(),STARTER.length)
  assert.deepEqual(shelf.lines.map(line=>line.text),['Mine.',...STARTER])
  assert.equal(shelf.restore(),0)
})

test('numbers, each "not" and names are listed where they stand',()=>{
  const read=text=>checks(text).map(({start,end,text:shown})=>{
    assert.equal(text.slice(start,end),shown)
    return shown
  })
  assert.deepEqual(read('The meeting is at 8:15 on Monday, not at nine.'),['8:15','Monday','not','nine'])
  assert.deepEqual(read('I don’t need twenty five chairs, I need two hundred.'),['don’t','twenty five','two hundred'])
  assert.deepEqual(read('It costs $1,000. The 18th floor has forty-two rooms.'),['1,000','18th','forty-two'])
  assert.deepEqual(read('Mount Sharp is high. Scientists saw New York City and the U.S. Geological Survey.'),
    ['Mount Sharp','New York City','U.S. Geological Survey'])
  // A capital that only starts a sentence or a quote says nothing.
  assert.deepEqual(read('Birds fly. He said, “Stop!” Then I’m gone. Is it OK? I think so.'),[])
  assert.deepEqual(read('Please ask Dr. Smith. Anna met Dr. Smith.'),['Dr','Smith'])
  assert.deepEqual(read('No one was hurt, not even in Paris. Paris is not far.'),['No','not','Paris','not'])
  assert.deepEqual(read(''),[])
})

test('two hundred pasted rows stop at the limit and the rest are counted',()=>{
  const shelf=new Shelf(storage())
  shelf.clear()
  const rows=Array.from({length:200},(_,i)=>'Row number '+i+'.')
  assert.deepEqual(shelf.add([...rows,'row number 3.']),{added:MAX_LINES,repeated:1,long:0,full:200-MAX_LINES})
  assert.equal(shelf.lines.length,MAX_LINES)
  assert.equal(shelf.lines[1].text,'Row number 1.')
  assert.equal(shelf.restore(),0)
  assert.equal(shelf.lines.length,MAX_LINES)
})

test('blocked, full or damaged storage never breaks the page',()=>{
  const blocked={getItem(){throw Error('blocked')},setItem(){throw Error('blocked')}}
  const shelf=new Shelf(blocked)
  assert.equal(shelf.lines.length,STARTER.length)
  assert.equal(shelf.add(['Kept for now.']).added,1)
  assert.equal(shelf.kept,false)
  assert.equal(shelf.offer('kept')[0].text,'Kept for now.')
  for(const bad of ['{','"text"','{"text":"x"}','7'])assert.equal(new Shelf(storage({[KEY]:bad})).lines.length,STARTER.length,bad)
  const mixed=JSON.stringify([{text:'Good.',tone:'loud'},{text:5},null,{text:''},{text:'x'.repeat(300)}])
  assert.deepEqual(new Shelf(storage({[KEY]:mixed})).lines,[{text:'Good.'}])
  assert.equal(clean('a\u0000b\u200Bc\nd'),'abc d')
})

test('comparing against a full list is quick enough to run while typing',()=>{
  const shelf=new Shelf(null)
  shelf.add(Array.from({length:MAX_LINES},(_,i)=>('Long line '+i+' ').repeat(20).trim()))
  shelf.offer('warm up')
  const start=performance.now()
  for(let i=0;i<50;i++)shelf.offer('Where is the train station near the store '+i,'store')
  assert.ok((performance.now()-start)/50<8)
})

// Stand-alone searches use the same spans and candidate order as the page.
function searchKept(lines,query) {
  const shelf=new Shelf(null)
  shelf.clear()
  shelf.add(lines)
  const [part]=spans(query)
  return part ? shelf.offer(query,part.typed,part.needs,part.search).map(line=>line.text) : []
}

test('search keeps temperatures, calendar dates and phone numbers together',()=>{
  for (const [line,yes,no] of [
    ['The freezer reads −18 degrees Celsius.',['-18 C','-18°C','freezr -18'],['-18 degrees Fahrenheit','18°C','− 18 F']],
    ['The parade is April 3rd, 2028.',['Apr 3','3rd','04/03/2028','2028-04-03','parade 4/3'],['March 3rd','2027-04-03','April 3, 2029']],
    ['Call the studio at +1 (617) 555-0146.',['0146','555-0146','6175550146','studio 617.555.0146'],['146','6165550146','6175550164']],
    ['My number is 202-555-0102.',['+1 (202) 555-0102','202 555 0102'],['212-555-0102','202-555-0120']],
    ['The office is in suite 418B.',['418b','office 418B'],['418A','418C']],
    ['My apartment is 72C.',['72c','apartment 72C'],['72D','72°C']],
    ['42 Cedar Lane.',['42 Cedar Ln','cedar 42'],['42 Maple','42 Cedar Rd']]
  ]) {
    for (const q of yes) {
      assert.deepEqual(searchKept([line],q),[line],q)
      assert.equal(leavesOut(line,q,q),'',q)
    }
    for (const q of no) assert.deepEqual(searchKept([line],q),[],q)
  }
})

test('unit forms do not trigger loss notices or allow a different amount',()=>{
  for (const [line,yes,no] of [
    ['The coupon takes 17% off.',['17','17 percent'],['$17','17 cents']],
    ['The fee is $8.07.',['8.07 USD','807 cents'],['− $8.07','- 8.07','€8.07','8.07 cents']],
    ['The machine takes 75 cents.',['$0.75'],['$75','€0.75','$0.751']],
    ['The sample says 125 micrograms.',['125mcg','125 µg'],['125 mg','125 g']],
    ['The shuttle arrives at 6:10 p.m.',['6:10 pm','18:10','6:10p.m.'],['10 pm','6:10am','18:01']],
    ['The rally starts at 12 a.m.',['00:00'],['12 pm']],
    ['The label reads 5–50 mg.',['5','5-50 mg'],['5 mg','50 mg']],
    ['They weigh 7 kg.',['7 kilograms'],['7:00','7 g']]
  ]) {
    for (const q of yes) {
      assert.deepEqual(searchKept([line],q),[line],q)
      assert.equal(leavesOut(line,q,q),'',q)
    }
    for (const q of no) assert.deepEqual(searchKept([line],q),[],q)
  }
})

test('a typo may find a keyword but never authorizes replacing a signed or typed message',()=>{
  const line='The ferry leaves at 09:13.'
  for (const q of ['fery','ferry 9:13','fery 9:13']) assert.deepEqual(searchKept([line],q),[line])
  for (const q of ['fery 9:31','...','I need that ferry']) assert.deepEqual(searchKept([line],q),[])
  for (const [line,q] of [['We need paint.','pain'],['I need meditation.','medication'],['Call Sara tomorrow.','Sarah']])
    assert.deepEqual(searchKept([line],q),[])
  assert.deepEqual(searchKept(['I need a plate.','I have a plane.'],'plae'),[])
  assert.equal(holds(line,'fery'),false)
  assert.ok(difference(line,'fery','fery').includes('fery'))
  assert.equal(holds('Call 617-555-0146.','0146'),false)
  assert.equal(holds('It costs 75 cents.','$0.75'),false)
  assert.equal(holds('The play begins at 6:10 p.m.','18:10'),false)
  assert.equal(difference('Please meet at 5 p.m.','5 pm','5 pm'),'')
})

test('an edit to a month, unit, meridiem, sign or phone digit protects the entire new value',()=>{
  for (const [from,to] of [['April 8, 2028','May 8, 2028'],['55 degrees Celsius','55 degrees Fahrenheit'],
      ['7 a.m.','7 p.m.'],['$20','− $20'],['303-555-0179','303-555-0197'],['125 mg','125 µg']]) {
    const old='Please check '+from, now='Please check '+to
    assert.equal(edited(old,now),to)
    const [part]=spans(now,[],{start:0,end:now.length,text:old})
    assert.deepEqual(part.needs,[to])
    assert.equal(holds(old,to),false)
    assert.equal(holds(now,to),true)
  }
})
