'use strict'

const assert=require('node:assert/strict')
const {readFileSync}=require('node:fs')
const path=require('node:path')
const {EventEmitter,once}=require('node:events')
const test=require('node:test')
const {connect}=require('../src/client.cjs')
const {createPool}=require('../src/pool.cjs')

const project={id:'test',root:path.resolve('synthetic-project')}
const flush=()=>new Promise(resolve=>setImmediate(resolve))
const full={type:'snapshot',digest:'a',html:'<p>full</p>',summary:{latest:null,next:null}}
const light={...full,html:null}

function fakePool(){
 const engines=[]
 const pool=createPool(connect,(options,post)=>{
  const engine={options,post,refreshes:[],closed:0,
   refresh(reason){engine.refreshes.push(reason)},
   close(){engine.closed++},
  }
  engines.push(engine)
  post({type:'limited'})
  return engine
 })
 return {pool,engines}
}

test('one engine shares asynchronous updates; home never gets HTML',async()=>{
 const {pool,engines}=fakePool()
 const home=[], detail=[], second=[]
 const a=pool.subscribe(project,'home',message=>home.push(message))
 assert.deepEqual(home,[])
 assert.equal(engines.length,1)
 assert.equal(engines[0].options.includeHTML,false)
 const engine=engines[0]
 engine.post(light)
 const b=pool.subscribe(project,'detail',message=>detail.push(message))
 assert.equal(a.channel,b.channel)
 assert.deepEqual(engine.refreshes,['detail-mode'])
 engine.post(full)
 const c=pool.subscribe(project,'detail',message=>second.push(message))
 assert.deepEqual(second,[])
 await flush()
 assert.deepEqual(home.filter(msg=>msg.type==='snapshot'),[light,light])
 assert.deepEqual(detail.filter(msg=>msg.type==='snapshot'),[full])
 assert.deepEqual(second.filter(msg=>msg.type==='snapshot'),[full])
 engine.post(light)
 await flush()
 assert.equal(detail.at(-1).html,null)
 b.close()
 c.close()
 assert.deepEqual(engine.refreshes,['detail-mode','summary-mode'])
 const d=pool.subscribe(project,'detail',message=>second.push(message))
 await flush()
 assert.equal(second.at(-1).type,'limited')
 assert.deepEqual(engine.refreshes,['detail-mode','summary-mode','detail-mode'])
 assert.equal(d.channel,a.channel)
 a.close()
 d.close()
 d.close()
 assert.equal(engine.closed,1)
})

test('failure retention reflects each view, recovery clears the error, and close cancels messages',async()=>{
 const {pool,engines}=fakePool()
 const home=[], detail=[], cancelled=[], recovered=[]
 pool.subscribe(project,'home',message=>home.push(message))
 const engine=engines[0]
 engine.post(light)
 engine.post({type:'problem',retained:true,detail:'example'})
 const b=pool.subscribe(project,'detail',message=>detail.push(message))
 const c=pool.subscribe(project,'home',message=>cancelled.push(message))
 c.close()
 await flush()
 assert.equal(home.at(-1).retained,true)
 assert.equal(detail.at(-1).retained,false)
 assert.deepEqual(cancelled,[])
 engine.post(full)
 engine.post({type:'problem',retained:true,detail:'example'})
 await flush()
 assert.equal(detail.at(-1).retained,true)
 engine.post({...light,checked:9})
 pool.subscribe(project,'detail',message=>recovered.push(message))
 await flush()
 assert.deepEqual(recovered,[{type:'limited'},{...full,checked:9}])
 engine.post({type:'reading'})
 pool.dispose()
 await flush()
 assert.equal(detail.at(-1).type,'snapshot')
 assert.equal(engine.closed,1)
 b.refresh()
 assert.deepEqual(engine.refreshes,['detail-mode'])
})

test('same ID with another root or profile has an independent session',()=>{
 const {pool,engines}=fakePool()
 const subscribe=config=>pool.subscribe(config,'home',()=>{})
 const first=subscribe(project)
 const duplicate=subscribe({...project,profilePath:'',auto:true})
 const second=subscribe({...project,root:path.resolve('another-project')})
 const third=subscribe({...project,profilePath:path.resolve('profile.json')})
 const fourth=subscribe({...project,auto:false})
 assert.equal(first.channel,duplicate.channel)
 assert.equal(new Set([first,second,third,fourth].map(view=>view.channel)).size,4)
 pool.refreshAll('manual')
 assert.deepEqual(engines.map(engine=>engine.refreshes),Array.from({length:4},()=>['manual']))
 pool.dispose()
 pool.refreshAll()
 assert.ok(engines.every(engine=>engine.closed===1))
})

test('background summarizes effective records, skips home rendering, and detects changes through watch',async t=>{
 const source=readFileSync(path.join(__dirname,'../src/background.cjs'),'utf8')
 const engine=new Function('options','notify','modules','require','watchProject','exportHTML',source)
 const io={
  list:()=>[],
  exists:()=>false,
  *verification(){return 1},
 }
 let rows=[
  {id:'excluded',excluded:true,next_step:'ignore'},
  {id:'latest',title:'Latest',date:'2030-01-01',clock:'01:00',exp:'EXP-1',type:'note',next_step:' '},
  {id:'next',exp:'EXP-2',next_step:'Collect measurements'},
 ]
 const stats={events:3}
 const bindings={reader:{createReader:()=>io},project:{buildSnapshot(tracked){
  assert.equal(tracked.exists('research_log/optional.json'),false)
  return {projectId:'test',rows,stats,warnings:[],figs:[]}
 }}}
 let watch,trackedFiles,closed=0,rendered=0
 const start=(options,notify)=>engine(options,notify,bindings,require,settings=>{
  watch=settings
  return {updateFiles(files){trackedFiles=files},close(){closed++}}
 },()=>{rendered++;return '<p>full</p>'})
 const pool=createPool(connect,start)
 t.after(()=>pool.dispose())
 const inbox=new EventEmitter()
 const next=event=>once(inbox,event,{signal:AbortSignal.timeout(2000)}).then(([message])=>message)
 pool.subscribe(project,'home',message=>inbox.emit('home:'+message.type,message))
 const opened=await next('home:snapshot')
 assert.deepEqual(JSON.parse(JSON.stringify(opened.summary)),{
  latest:{id:'latest',title:'Latest',date:'2030-01-01',clock:'01:00',exp:'EXP-1',type:'note'},
  next:{id:'next',text:'Collect measurements',exp:'EXP-2'},
 })
 assert.equal(opened.html,null)
 assert.deepEqual(opened.stats,stats)
 assert.deepEqual(trackedFiles,['research_log/optional.json'])
 assert.equal(rendered,0)
 const detail=pool.subscribe(project,'detail',message=>inbox.emit('detail:'+message.type,message))
 assert.equal((await next('detail:snapshot')).html,full.html)
 watch.onChange('file-event')
 assert.equal((await next('detail:snapshot')).html,null)
 assert.equal(rendered,1)
 detail.close()
 rows=[]
 watch.onChange('file-event')
 assert.deepEqual((await next('home:snapshot')).summary,{latest:null,next:null})
 assert.equal(rendered,1)
 pool.dispose()
 assert.equal(closed,1)
})
