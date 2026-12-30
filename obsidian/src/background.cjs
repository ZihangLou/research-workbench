// One independently disposable refresh session per project configuration.
const {createHash}=require('node:crypto')
const path=require('node:path')
const {createReader}=modules.reader
const {buildSnapshot}=modules.project
let busy=false, queued='', replace=false
let watcher, previousHTML='', projectIdentity='', opened=false, timer, closed=false, failures=0, degraded=false
let renderDetails=options.includeHTML!==false
const post=message=>{if(!closed)notify(message)}
async function yieldToView(){
 await new Promise(resolve=>setTimeout(resolve,0))
 if(closed)throw Error('Closed')
}
async function verify(io){
 let deadline=Date.now()+12
 const steps=io.verification()
 for(;;){
  if(Date.now()>=deadline){await yieldToView();deadline=Date.now()+12}
  const next=steps.next()
  if(next.done)return next.value
 }
}
function friendly(error) {
 const value=String(error?.message)
 if(/locked/.test(value))return '课题正在写入，等待解锁'
 if(/changed|disappeared|appeared|stable/.test(value))return '读取期间文件有变动，等待稳定'
 if(/project IDs|identity|mismatch/.test(value))return '项目标识不一致，请检查目录和配置'
 if(/Symbolic|Unsafe|junction/.test(value))return '路径不符合只读限制，请选择本机真实目录'
 if(/exceeds/.test(value))return '文件超出读取上限'
 if(/profile/.test(value))return '无法读取图表配置，请检查 JSON 路径和格式'
 if(/unavailable/.test(value))return '未找到课题目录，请检查路径和磁盘连接'
 if(/No readable/.test(value))return '目录中尚无可读取的研究记录，请检查 research_log 和 research_specs 的位置及内容'
 if(/Expected a project directory|Expected a regular project file/.test(value))return '课题文件或目录类型不匹配，请检查日志和规格的目录结构'
 if(/Cannot inspect|Cannot read project directory/.test(value))return '无法访问课题文件，请检查目录读取权限'
 if(/Unsupported research_log schema/.test(value))return '当前插件无法识别这份日志的格式版本，请核对 project.json'
 if(/specification/.test(value))return '规格文件未能完整解析，请检查文件头'
 if(/correction/.test(value))return '更正链缺少目标或存在循环，请核对日志'
 if(error instanceof SyntaxError || /Invalid|event|evidence/.test(value)) return '日志或元数据尚未完整写入，或格式不兼容'
 return '读取失败，请检查文件和目录权限'
}
function loadProfile(){
 if(!options.profilePath)return [{},null]
 try {
  if(!path.isAbsolute(options.profilePath)||!/\.json$/i.test(options.profilePath))throw Error()
  const io=createReader(path.dirname(options.profilePath))
  const content=io.text(path.basename(options.profilePath))
  if(content.length>2*1024*1024)throw Error()
  const conf=JSON.parse(content)
  if(!conf || typeof conf!=='object' || Array.isArray(conf))throw Error()
  return [conf,io]
 }catch{throw Error('Invalid profile')}
}
async function collectSnapshot(){
 if(!path.isAbsolute(options.root))throw Error('Project root unavailable')
 const io=createReader(options.root)
 const files=new Set()
 const tracked={...io}
 for(const key of ['text','sha','bytes','exists']){
  tracked[key]=rel=>{
   const value=io[key](rel)
   if(rel && rel!=='research_specs')files.add(rel)
   return value
  }
 }
 const [config,pio]=loadProfile()
 // Fill the reader's immutable byte cache in short slices. Parsing reuses those bytes.
 let deadline=Date.now()+12
 for(const name of io.list('research_log/events')){
  if(!/\.json$/i.test(name))continue
  io.sha('research_log/events/'+name)
  if(Date.now()>=deadline){await yieldToView();deadline=Date.now()+12}
 }
 await yieldToView()
 const data=buildSnapshot(tracked,config)
 await yieldToView()
 if(data.warnings.some(w=>/无法读取或解析规格/.test(w)))throw Error('Invalid specification')
 if(projectIdentity && data.projectId && data.projectId!==projectIdentity)throw Error('Changed project identity')
 const figureKeys=data.figs.map(({src,...meta})=>({...meta,hash:createHash('sha256').update(src).digest('hex')}))
 const digest=createHash('sha256').update(JSON.stringify({...data,figs:figureKeys})).digest('hex')
 await yieldToView()
 watcher?.updateFiles([...files])
 const checked=await verify(io)
 pio?.verify()
 return {data,digest,checked}
}
function summarize(rows) {
 const latest=rows.find(row=>!row.excluded)
 const next=rows.find(row=>!row.excluded && row.next_step?.trim())
 return {
  latest:latest?{id:latest.id,title:latest.title,date:latest.date,clock:latest.clock,exp:latest.exp,type:latest.type}:null,
  next:next?{id:next.id,text:next.next_step,exp:next.exp}:null,
 }
}
function request(reason,delay=80) {
 if(closed)return
 clearTimeout(timer)
 timer=setTimeout(()=>read(reason),delay)
}
async function read(reason) {
 if(closed)return
 if(busy){queued=reason;return}
 busy=true
 post({type:'reading',reason})
 try{
  const {data,digest,checked}=await collectSnapshot()
  if(closed)return
  let html=null
  if(renderDetails&&(replace||digest!==previousHTML)){
   html=exportHTML(data).replace(/(<script>\s*\(\(\)=>\{"use strict";\s*const FRAME_CHANNEL=")__RW_CHANNEL__"/,(_,prefix)=>prefix+options.channel+'"')
   previousHTML=digest
   replace=false
  }
  if(data.projectId)projectIdentity=data.projectId
  failures=0
  opened=true
  post({type:'snapshot',reason,html,stats:data.stats,summary:summarize(data.rows),checked,digest,
     warnings:data.warnings.length,at:Date.now(),degraded})
 }catch(error){
  failures++
  post({type:'problem',reason,detail:friendly(error),retained:opened,at:Date.now()})
  if(options.auto!==false) request('retry',Math.min(30000,900*2**Math.min(failures-1,5)))
 }finally{
  busy=false
  if(queued&&!closed){const reason=queued;queued='';request(reason,25)}
 }
}
if(!/^[0-9a-f]{32}$/.test(options.channel)) throw Error('Bad frame channel')
if(options.auto!==false)watcher=watchProject({
 root:options.root,profilePath:options.profilePath||'',pollMs:options.pollMs||30000,
 debounceMs:options.debounceMs||650,onChange:reason=>request(reason,35),
 onError(){degraded=true;post({type:'limited'})}
})
request('open',10)
return {
 refresh(reason='refresh'){
  if(reason==='summary-mode'){
   renderDetails=false
   previousHTML=''
   replace=false
   return
  }
  if(reason==='detail-mode'){
   renderDetails=true
   request('detail',20)
   return
  }
  if(reason==='reload')replace=true
  request(reason,20)
 },
 close(){
  closed=true;clearTimeout(timer);watcher?.close()
 }
}
