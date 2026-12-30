'use strict'
const { Notice, setIcon } = require('obsidian')
const { VIEW, WorkbenchView, ProjectEditor, WorkbenchSettings, normalize, button, localProfile } = require('./plugin.cjs')
const { createPool } = require('./pool.cjs')
const { connect } = require('./client.cjs')
const startSession = require('./engine.cjs')

class ResearchModule {
 constructor(host){
  this.host=host
  this.app=host.app
  this.manifest=host.manifest
  this.settings=normalize(host.settings.research)
  this.views=new Set()
  this.homes=new Map()
  this.pool=createPool(connect,startSession)
  host.registerView(VIEW,leaf=>new WorkbenchView(leaf,this))
  host.addCommand({id:'open-project',name:'打开课题工作台',callback:()=>this.openView()})
  host.addCommand({id:'add-project',name:'关联本地课题',callback:()=>new ProjectEditor(this,null).open()})
  host.addCommand({id:'refresh-projects',name:'刷新课题摘要与详情',callback:()=>this.homes.size||this.views.size?this.pool.refreshAll('refresh'):this.openView()})
  host.registerEvent(this.app.workspace.on('css-change',()=>this.views.forEach(v=>v.send(v.current,'theme'))))
  host.registerEvent(this.app.vault.on('rename',(file,oldPath)=>{
   const newPath=file.path
   this.update(current=>{
    const affected=p=>p.notePath===oldPath||p.notePath.startsWith(oldPath+'/')
    if(!current.projects.some(affected))return null
    return {projects:current.projects.map(p=>affected(p)?{...p,notePath:newPath+p.notePath.slice(oldPath.length)}:p)}
   })
  }))
 }
 displaySettings(c){new WorkbenchSettings(this,c).display()}
 async openView(id){
  if(id&&id!==this.settings.active){
   if(!this.settings.projects.some(p=>p.id===id)||!await this.update({active:id}))return
  }
  const workspace=this.app.workspace
  let leaf=workspace.getLeavesOfType(VIEW)[0]
  if(!leaf){
   leaf=workspace.getLeaf('tab')
   await leaf.setViewState({type:VIEW,active:true})
  }
  await workspace.revealLeaf(leaf)
  workspace.setActiveLeaf(leaf,{focus:true})
  return leaf
 }
 async openNote(id){
  const project=this.settings.projects.find(p=>p.id===id)
  const file=project?.notePath&&this.app.vault.getAbstractFileByPath(project.notePath)
  if(!file||!file.extension)return new Notice('未找到课题主页，请检查关联的笔记路径')
  await this.app.workspace.getLeaf('tab').openFile(file)
 }
 update(change){
  const save=async()=>{
   if(this.disposed)return false
   const patch=typeof change==='function'?change(this.settings):change
   if(!patch)return true
   return this.save(patch)
  }
  this.pendingSave=(this.pendingSave||Promise.resolve()).then(save,save)
  return this.pendingSave
 }
 async save(patch){
  const previous=this.host.settings.research
  const next=normalize({...this.settings,...patch})
  try{
   this.host.settings.research=next
   await this.host.saveSettings()
  }catch{
   this.host.settings.research=previous
   new Notice('课题配置未能保存，请检查当前库的插件目录')
   return false
  }
  if(this.disposed)return false
  this.settings=next
  this.views.forEach(view=>view.renderSettings())
  if('projects' in patch||'auto' in patch)for(const home of this.homes.keys())void home.render()
  return true
 }

 quickAccess(view,shell,projects,newNote){
  view.quickFields=new Map()
  if(!this.settings.projects.length){
   const start=shell.createEl('section',{cls:'rwp-start',attr:{'aria-label':'课题工作台入门'}})
   setIcon(start.createSpan({cls:'rwp-start-icon'}),'notebook-tabs')
   const intro=start.createDiv({cls:'rwp-start-intro'})
   intro.createEl('strong',{text:projects.length?'查看本地研究记录':'从自己的课题开始'})
   intro.createEl('p',{text:projects.length
    ?'选择包含 research_log 或 research_specs 的目录，关联已有主页即可查看进展。'
    :'用主页管理任务和笔记，无需安装 Skill。已有 research_log 或 research_specs 可直接关联。'})
   const actions=start.createDiv({cls:'rwp-start-actions'})
   if(!projects.length){
    const note=actions.createEl('button',{text:'新建课题主页',cls:'rw-wb-btn rw-wb-btn-sm rwp-new-note',attr:{type:'button'}})
    note.onclick=newNote
   }
   const link=actions.createEl('button',{text:'关联本地课题',cls:'rw-wb-btn rw-wb-btn-sm rw-wb-btn-primary rwp-connect',attr:{type:'button'}})
   link.onclick=()=>new ProjectEditor(this,null).open()
   return
  }
  const byPath=new Map(this.settings.projects.filter(p=>p.notePath).map(p=>[p.notePath,p]))
  const linked=projects.filter(p=>byPath.has(p.file.path)&&p.status!=='已归档')
  const notes=new Set(projects.map(p=>p.file.path))
  const standalone=this.settings.projects.filter(p=>!notes.has(p.notePath))
  if(!linked.length&&!standalone.length)return
  const strip=shell.createDiv({cls:'rwp-access'})
  const heading=strip.createDiv({cls:'rwp-access-label'})
  setIcon(heading.createSpan(),'notebook-tabs')
  heading.createSpan({text:'课题工作台'})
  const links=strip.createDiv({cls:'rwp-access-items'})
  for(const project of linked){
   const p=byPath.get(project.file.path)
   const go=links.createEl('button',{cls:'rwp-access-item',attr:{type:'button','data-project':p.id}})
   go.createSpan({text:project.name,cls:'rwp-access-name'})
   const detail=go.createSpan({text:'读取中',cls:'rwp-access-meta'})
   setIcon(go.createSpan({cls:'rwp-access-go'}),'arrow-up-right')
   go.onclick=()=>this.openView(p.id)
   view.quickFields.set(p.id,{go,detail})
  }
  for(const p of standalone){
   const go=links.createEl('button',{cls:'rwp-access-item',attr:{type:'button','data-project':p.id}})
   go.createSpan({text:p.name,cls:'rwp-access-name'})
   go.createSpan({text:p.notePath?'未找到主页':'仅查看记录',cls:'rwp-access-meta'})
   setIcon(go.createSpan({cls:'rwp-access-go'}),'arrow-up-right')
   go.onclick=()=>this.openView(p.id)
  }
 }

 beginHome(view,projects){
  const map=this.homes.get(view)||new Map()
  this.homes.set(view,map)
  const paths=new Set(projects.map(p=>p.file.path))
  for(const [note,binding] of map){
   const p=this.settings.projects.find(p=>p.notePath===note)
   if(paths.has(note)&&p&&this.key(p)===binding.key)continue
   binding.session?.close()
   map.delete(note)
  }
 }
 key(p){return JSON.stringify([p.id,p.root,p.profilePath,this.settings.auto])}
 attachRow(view,project,row,actions){
  const note=project.file.path
  const p=this.settings.projects.find(p=>p.notePath===note)
  if(!p){
   const link=actions.createEl('button',{text:'关联课题',cls:'rw-wb-btn rw-wb-btn-xs rw-wb-btn-soft rwp-link',attr:{type:'button'}})
   link.onclick=()=>new ProjectEditor(this,{name:project.name,notePath:note}).open()
   return
  }
  const map=this.homes.get(view)
  const item=map.get(note)||{key:this.key(p)}
  map.set(note,item)
  const section=row.createDiv({cls:'rwp-project-summary',attr:{'data-project':p.id}})
  const line=section.createDiv({cls:'rwp-line'})
  item.status=line.createSpan({cls:'rwp-readstate',attr:{role:'status'}})
  item.counts=line.createDiv({cls:'rwp-counts'})
  const refresh=button(line,'刷新课题摘要','refresh-cw',()=>item.session?.refresh('refresh'))
  refresh.addClass('rwp-recheck')
  const open=line.createEl('button',{cls:'rwp-open rw-wb-btn rw-wb-btn-sm rw-wb-btn-primary',attr:{type:'button','aria-label':'打开课题工作台 · '+p.name}})
  open.createSpan({text:'课题工作台'})
  setIcon(open.createSpan(),'arrow-right')
  open.onclick=()=>this.openView(p.id)
  item.lines=section.createDiv({cls:'rwp-lines'})
  item.section=section
  item.quick=view.quickFields?.get(p.id)
  if(!item.session){
   try{
    item.session=this.pool.subscribe({id:p.id,root:p.root,profilePath:localProfile(this,p),auto:this.settings.auto},'home',msg=>{
     if(msg.type==='snapshot'){
      item.snapshot=msg
      item.error=''
      item.busy=false
     }else if(msg.type==='problem'||msg.type==='fatal'){
      item.error=msg.detail
      item.busy=false
     }else if(msg.type==='reading')item.busy=true
     else return
     this.draw(item)
    })
   }catch{item.error='无法启动课题读取，请检查本地配置'}
  }
  this.draw(item)
 }
 draw(item){
  const {snapshot:m,section,counts,lines,status}=item
  const error=item.error
  const ready=m&&!error
  section.dataset.status=error?'error':ready?'ready':'busy'
  const time=m?new Date(m.at).toLocaleTimeString('zh-CN',{hour12:false}):''
  const auto=this.settings.auto
  const label=error?(m?'保留上次结果':'读取异常'):!m?'读取中':m.degraded?'定时核对':m.warnings?'有提示':auto?'自动更新':'手动更新'
  status.setText(label)
  status.title=error||[time&&'上次核对 '+time,m?.warnings?m.warnings+' 条提示，详见课题工作台':'',item.busy?'正在核对文件':''].filter(Boolean).join(' · ')
  status.dataset.state=error||m?.warnings||m?.degraded?'warning':!m||!auto?'idle':'live'
  if(item.quick){
   const latest=m?.summary.latest
   item.quick.detail.setText(error?label:m?[latest?.exp,m.stats.events+' 条日志'].filter(Boolean).join(' · '):'读取中')
   item.quick.go.title=error||latest?.title||'打开课题工作台'
  }
  if(lines.dataset.digest===m?.digest&&lines.dataset.issue===(error||''))return
  counts.empty()
  lines.empty()
  lines.dataset.issue=error||''
  lines.dataset.digest=m?.digest||''
  const line=(label,text,detail,kind='')=>{
   const el=lines.createDiv({cls:'rwp-entry '+kind,attr:{title:detail||text}})
   el.createSpan({text:label,cls:'rwp-tag'})
   el.createSpan({text,cls:'rwp-excerpt'})
  }
  if(error)line('读取提示',error,'','is-issue')
  if(!m)return
  const s=m.stats
  section.dataset.events=String(s.events)
  section.dataset.specs=String(s.specs)
  const count=(label,n,hint)=>{
   const cell=counts.createSpan({attr:{title:hint||label}})
   cell.createEl('strong',{text:String(n)})
   cell.createSpan({text:label})
  }
  count('条日志',s.events)
  count('个实验编号',s.experiments,'日志与规格中的原生实验编号')
  if(s.specs||!s.legacy)count('版规格',s.specs,'正式规格按版本统计，含 '+s.frozen+' 版冻结规格')
  if(s.pass)count('版核验通过',s.pass,'规格核验记录为 PASS，仅表示技术核验通过')
  if(s.legacy)count('份历史文档',s.legacy,'单独统计，不计入正式规格')
  count('条证据引用',s.evidence,'日志中的引用次数，可能多次指向同一文件')
  const {latest,next}=m.summary
  if(latest)line('最近记录',`${latest.date}  ·  ${latest.title||latest.id}`,[latest.id,latest.exp,latest.title].filter(Boolean).join(' · '))
  if(next)line('日志下一步',next.exp?next.exp+' · '+next.text:next.text,`${next.id} · ${next.text}`,'is-next')
  if(!latest&&!next)line('最近记录','还没有可展示的日志')
 }
 closeHome(view){
  const map=this.homes.get(view)
  if(!map)return
  for(const item of map.values())item.session?.close()
  this.homes.delete(view)
 }
 dispose(){
  this.disposed=true
  for(const view of [...this.views])view.dispose()
  for(const view of this.homes.keys())this.closeHome(view)
  this.pool.dispose()
 }
}
module.exports = { ResearchModule }
