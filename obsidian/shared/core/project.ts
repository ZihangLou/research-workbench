import { createReader } from './reader.ts'
import { extractSpecs,projectFromSpecs } from './specs.ts'
import { extractMedia } from './media.ts'

type Reader = ReturnType<typeof createReader>
type Event = Record<string, any>
type Profile = {
  name?: string, projectId?: string, subtitle?: string, labels?: Record<string,string>,
  media?: Record<string,unknown>, redactions?: string[]
}
type Link = {from:string, to:string, formal:boolean}
const validId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/
const eventTypes = ['result','decision','task','note','attempt','correction']
const statuses = ['reported','verified','proposal','unresolved']
const string = (s: unknown) => typeof s === 'string' ? s.trim() : ''
function parseTime(input:string) {
  // Older Python journals also accept a space, minute precision, comma fractions
  // and compact UTC offsets. Canonicalize only the in-memory ordering key.
  const old = /^(\d{4}-\d\d-\d\d)[Tt ](\d\d:\d\d)(:\d\d)?([.,]\d{1,9})?(Z|[+-]\d\d(?::?\d\d)?)$/.exec(input)
  if(old){
    let zone=old[5]
    if(zone.length===3)zone+=':00'
    if(zone.length===5)zone=zone.slice(0,3)+':'+zone.slice(3)
    input=old[1]+'T'+old[2]+(old[3]||':00')+(old[4]||'').replace(',','.')+zone
  }
  const parts = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(\.\d{1,9})?(Z|[+-]\d\d:\d\d)$/.exec(input)
  if (!parts || !Number.isFinite(Date.parse(input)) || new Date(parts[1]+'Z').toISOString().slice(0,19)!==parts[1])
    throw Error('Invalid event time or missing timezone')
  const ms = Date.parse(parts[1]+parts[3])
  const local = new Date(ms + 8*3600000).toISOString()
  return { stamp: new Date(ms).toISOString().slice(0,19) + '.' + (parts[2]||'').slice(1).padEnd(9,'0')+'Z',
    date:local.slice(0,10).replaceAll('-','.'), clock:local.slice(11,16) }
}

function nativeExp(e:Event) {
  const ctx = string(e.context?.exp_id), root = string(e.exp_id)
  if (ctx && root && ctx!==root) throw Error('Conflicting experiment IDs')
  const id = ctx || root
  if (id) return validId.test(id) ? id : ''
  return string(e.title).match(/^(EXP-?\d+[a-z]?)(?![a-zA-Z0-9])/i)?.[1] || ''
}

function loadEvents(io:Reader):Event[] {
  const events:Event[] = [], ids = new Set<string>()
  for(const name of io.list('research_log/events').filter(f=>/\.json$/i.test(f)).sort()){
    const e = JSON.parse(io.text('research_log/events/'+name))
    if (!e || !validId.test(string(e.id)) || e.id+'.json'!==name || ids.has(e.id)) throw Error('Invalid or duplicate event ID')
    if (!string(e.title) || !string(e.summary) || !eventTypes.includes(e.type) || !statuses.includes(e.status)
        || (e.evidence!==undefined && !Array.isArray(e.evidence))
        || (e.task!==undefined && (!string(e.task?.key) || !string(e.task?.state))))
      throw Error('Invalid event fields in '+name)
    ids.add(e.id)
    events.push({...e, ...parseTime(e.timestamp), exp:nativeExp(e)})
  }
  return events.sort((a,b)=>b.stamp.localeCompare(a.stamp)||b.id.localeCompare(a.id))
}

// Retain all originals for display. A fork cannot authorize either branch.
function lineage(events:Event[], warn:(s:string)=>void){
  const byId = new Map(events.map(e=>[e.id,e]))
  const children = new Map<string,string[]>(), links:Link[] = [], excluded = new Set<string>()
  for (const e of events) {
    if (e.corrects!==undefined || e.type==='correction') {
      if (!byId.has(e.corrects)) throw Error('Missing correction target for '+e.id)
      const siblings = children.get(e.corrects) || []
      siblings.push(e.id)
      children.set(e.corrects,siblings)
      links.push({from:e.id,to:e.corrects,formal:true})
    }
    for(const m of (e.title+' '+e.summary).matchAll(/取代\s*[「“'"‘]?\s*([A-Za-z0-9_-]+)/g)){
      const to=m[1]
      if (byId.has(to) && to!==e.id && !links.some(l=>l.from===e.id&&l.to===to)) links.push({from:e.id,to,formal:false})
    }
  }
  for (const [id,ids] of children) {
    excluded.add(id)
    if (ids.length>1) warn('同一日志有多条更正，相关分支只供查阅 · '+id)
  }
  const taskKeys = new Map<string,string>(), disputed=new Set<string>()
  for (const e of events) {
    let node=e, fork=false
    const seen=new Set<string>()
    while(node) {
      if (seen.has(node.id)) throw Error('Circular correction')
      seen.add(node.id)
      if (node.task && !taskKeys.has(e.id)) taskKeys.set(e.id,JSON.stringify([node.exp,node.task.key]))
      if ((children.get(node.id)?.length||0)>1) {excluded.add(e.id); fork=true}
      node=byId.get(node.corrects)!
    }
    if(fork && taskKeys.has(e.id))disputed.add(taskKeys.get(e.id)!)
  }
  const effective=events.filter(e=>!excluded.has(e.id))
  const currentTasks=new Map<string,string>()
  for(const e of effective){
    const key=taskKeys.get(e.id)
    if(key && !disputed.has(key) && !currentTasks.has(key)) {
      if(e.task) currentTasks.set(key,e.id)
      else {currentTasks.set(key,'');warn('更正未提供任务状态，需复核原任务 · '+e.id)}
    }
  }
  return {links,effective,currentTasks:[...currentTasks.values()].filter(Boolean),excluded}
}

function legacy(io:Reader, known:Set<string>, warn:(s:string)=>void) {
  const docs=[]
  for(const folder of io.list('').sort()){
    const match=/^exp[-_]?(\d+)([a-z]?)(?:_|$)/i.exec(folder)
    if(!match || !io.isDirectory(folder)) continue
    for(const f of io.list(folder).sort()){
      if(!/^(?:(?:.*_)?protocol|plan)\.md$/i.test(f)) continue
      const suffix=match[1]+match[2]
      const choices=[...known].filter(x=>/^exp[-_]?\d+[a-z]?$/i.test(x) && x.replace(/^exp[-_]?/i,'')===suffix)
      if(choices.length>1){warn('历史文档可能涉及多个原生编号，未自动归并 · '+folder+'/'+f);continue}
      const exp=choices[0] || 'EXP-'+suffix
      const path=folder+'/'+f, body=io.clean(io.text(path))
      docs.push({exp,title:body.match(/^#\s+(.+)$/m)?.[1]||io.clean(f),
        path:io.clean(path),kind:/^plan/i.test(f)?'阶段计划':'历史协议',body,sha:io.sha(path),formal:false})
    }
  }
  return docs
}

export function buildSnapshot(reader:Reader, profile:Profile={}) {
  if (!profile || typeof profile!=='object' || Array.isArray(profile)) throw Error('Invalid profile')
  const hide=profile.redactions||[]
  if(!Array.isArray(hide)||hide.some(h=>!string(h)))throw Error('Expected literal redactions')
  function clean(s:unknown){
    let text=reader.clean(typeof s==='string'?s:'')
    for(const part of hide) text=text.replaceAll(part,'[已隐藏]')
    return text
  }
  const io={...reader,clean}
  const warnings:string[]=[], warn=(s:string)=>{warnings.push(clean(s))}
  const meta=io.exists('research_log/project.json')?JSON.parse(io.text('research_log/project.json')):{}
  if (meta.schema_version!==undefined && meta.schema_version!==1) throw Error('Unsupported research_log schema')
  const events=loadEvents(io)
  const ids=new Set([profile.projectId,meta.project_id,...events.flatMap(e=>[e.context?.project_id,e.project_id])].map(string).filter(Boolean))
  if (ids.size>1) throw Error('Multiple project IDs or mismatched profile')
  const projectId=[...ids][0]||projectFromSpecs(io)
  if (!projectId && io.exists('research_specs')) warn('缺少项目标识，请在配置中指定 projectId 后读取规格。')
  const {links,effective,currentTasks,excluded}=lineage(events,warn)
  const formal=extractSpecs(io,[...effective].reverse(),projectId,warn).map(d=>({...d,formal:true}))
  const known=new Set<string>([...events.map(e=>e.exp),...formal.map(d=>d.exp)].filter(Boolean))
  const docs=[...formal,...legacy(io,known,warn)]
  if(!events.length&&!docs.length&&!string(meta.project)) throw Error('No readable project log or documents')
  const fields=(o:Event,keys:string[])=>Object.fromEntries(keys.flatMap(k=>{
    const v=o?.[k]
    return typeof v==='string' || typeof v==='number'?[[k,clean(String(v))]]:[]
  }))
  const rows=events.map(e=>{
    if(!e.exp && (e.exp_id||e.context?.exp_id))warn('实验编号格式异常，归入课题日志 · '+e.id)
    return {
      id:e.id,exp:e.exp,type:e.type,status:e.status,stamp:e.stamp,date:e.date,clock:e.clock,
      excluded:excluded.has(e.id), title:clean(e.title),summary:clean(e.summary),
      ...fields(e,['rationale','question','next_step','decision_source','verification']),
      context:fields(e.context,['spec_path','research_mode','spec_revision','scientific_status','technical_status','archive_status','stage','limits','execution','qc','verification_summary','conclusion']),
      task:e.task?fields(e.task,['key','state','start','end']):null,
      evidence:(e.evidence||[]).map((r:Event)=>{
        if(!string(r?.locator))throw Error('Missing evidence locator in '+e.id)
        return fields(r,['locator','detail','revision','sha256','commit'])
      })
    }
  })
  const expIds = new Set([...rows.map(r=>r.exp),...docs.map(d=>d.exp)].filter(Boolean))
  const labels=Object.fromEntries([...expIds].map(id=>{
    const d=formal.filter(d=>d.exp===id).at(-1) || docs.find(d=>d.exp===id)
    const example=rows.find(r=>r.exp===id)?.title||''
    const title=example.startsWith(id)?example.slice(id.length).replace(/^[\s·：:|—-]+/,''):example
    return [id,clean(string(profile.labels?.[id]))||d?.title||title||id]
  }))
  const {charts,figs}=extractMedia(io,profile,effective,warn)
  const media=charts.filter(c=>{
    if(rows.find(r=>r.id===c.id)?.exp===c.exp && expIds.has(c.exp))return true
    warn('图表与原日志的实验号不一致，已略过 · '+c.id)
    return false
  })
  const pictures=figs.filter(f=>{
    if(expIds.has(f.exp))return true
    warn('图件没有匹配到实验 · '+f.file)
    return false
  })
  const stats={events:rows.length,grouped:rows.filter(e=>e.exp).length,experiments:expIds.size,
    evidence:rows.reduce((n,e)=>n+e.evidence.length,0),tasks:currentTasks.length,
    corrections:links.filter(l=>l.formal).length,mentions:links.filter(l=>!l.formal).length,
    specs:formal.length,frozen:formal.filter(d=>!!d.freezePath).length,pass:formal.filter(d=>d.verifyStatus==='PASS').length,
    legacy:docs.length-formal.length,charts:media.length,figures:pictures.length}
  return {schema:1, project:clean(string(profile.name)||string(meta.project)||projectId||'研究课题'),
    projectId:clean(projectId),subtitle:clean(profile.subtitle),labels,rows,docs,links,currentTasks,
    charts:media,figs:pictures,warnings,stats}
}
