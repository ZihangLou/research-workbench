'use strict'
const {PATHS}=require('./dashboard/base.cjs')
const brand=require('./brand.cjs')
const {ItemView,Modal,Notice,Setting,setIcon}=require('obsidian')
const path=require('node:path')
const fs=require('node:fs')
const {validatePath,inspectInput}=require('./paths.cjs')
const {randomUUID}=require('node:crypto')
const VIEW=brand.prefix+'-research-project-view'

function validProfile(value){
 return value==null || value==='' || (typeof value==='string'&&/\.json$/i.test(value)&&(validatePath(value)||/^\.\/profiles\/[\w-]+\.json$/.test(value)))
}

function checkSelection(owner,draft){
 if(!draft.name.trim())return '请填写课题显示名称'
 if(!validatePath(draft.root))return '请填写本机课题文件夹的绝对路径，不能使用盘符根目录或网络路径'
 if(!validProfile(draft.profilePath))return '图表配置请填写 JSON 文件的本机绝对路径，暂不使用可留空'
 try{
  if(!inspectInput(draft.root)?.isDirectory())return '找不到课题目录，请检查路径和磁盘连接'
  const markers=['research_log','research_specs'].map(key=>inspectInput(path.join(draft.root,key)))
  if(!markers.some(m=>m?.isDirectory())){
   const legacy=fs.readdirSync(draft.root,{withFileTypes:true}).some(entry=>entry.isDirectory()&&/^exp[-_]?\d+[a-z]?(?:_|$)/i.test(entry.name))
   if(!legacy)return '未找到 research_log 或 research_specs，请选择直接包含其中一个文件夹的上级目录'
  }
  if(draft.profilePath&&!inspectInput(localProfile(owner,draft))?.isFile())return '找不到图表配置文件，请检查路径或留空'
 }catch(error){
  return error.code?'无法访问所选目录或文件，请检查读取权限':error.message
 }
 return ''
}

function cleanNote(value){
 return typeof value==='string'&&/\.md$/i.test(value)&&!/(^|\/)\.{1,2}(\/|$)|^\/|[\\:\0]|\/\//.test(value)?value:''
}
function projectFiles(app){
 return app.vault.getMarkdownFiles().filter(f=>!f.path.startsWith(PATHS.systemDir+'/')&&
  app.metadataCache.getFileCache(f)?.frontmatter?.type==='project').sort((a,b)=>a.path.localeCompare(b.path,'zh'))
}

function normalize(data){
 const ids=new Set(),bound=new Set(),projects=[]
 for(const p of Array.isArray(data?.projects)?data.projects:[]){
  if(!p||typeof p.id!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(p.id)||ids.has(p.id)
    ||typeof p.name!=='string'||!p.name.trim()||!validatePath(p.root)||!validProfile(p.profilePath))continue
  ids.add(p.id)
  let notePath=cleanNote(p.notePath)
  if(bound.has(notePath))notePath=''
  if(notePath)bound.add(notePath)
  projects.push({notePath,id:p.id,name:p.name.trim(),root:p.root,profilePath:p.profilePath||''})
 }
 return {version:1,projects,active:ids.has(data?.active)?data.active:(projects[0]?.id||''),auto:data?.auto!==false}
}
function localProfile(plugin,project){
 if(!project.profilePath.startsWith('./profiles/'))return project.profilePath
 const dir=plugin.manifest.dir||path.join(plugin.app.vault.configDir,'plugins',plugin.manifest.id)
 const base=plugin.app.vault.adapter.getBasePath()
 return path.resolve(base,dir,project.profilePath)
}
class ProjectEditor extends Modal{
 constructor(plugin,project,done){
  super(plugin.app)
  this.owner=plugin
  this.original=project
  this.done=done
 }
 onOpen(){
  const draft={notePath:'',name:'',root:'',profilePath:'',...this.original}
  this.setTitle(this.original?.id?'编辑课题':'添加本地课题')
  const c=this.contentEl
  c.addClass('rwp-editor')
  c.createEl('p',{text:'工作台只读研究记录。课题名称和路径保存在当前库的插件配置中，请留意同步范围。',cls:'setting-item-description'})
  const field=(key,name,desc,placeholder)=>{
   new Setting(c).setName(name).setDesc(desc).addText(text=>text.setValue(draft[key]).setPlaceholder(placeholder)
     .onChange(value=>{draft[key]=value.trim()}))
  }
  field('name','显示名称','只用于课题切换和选择。','填写课题名称')

  const notes=projectFiles(this.app)
  new Setting(c).setName('课题主页（可选）').setDesc(notes.length?'选中主页可在首页展示摘要，已有笔记内容保持原样。':'暂时没有课题主页，可以直接查看记录，稍后再关联笔记。')
   .addDropdown(d=>{
    d.addOption('','仅在课题详情中查看')
    for(const f of notes)d.addOption(f.path,f.path)
    if(draft.notePath&&!notes.some(f=>f.path===draft.notePath))d.addOption(draft.notePath,'未找到 · '+draft.notePath)
    d.setValue(draft.notePath).onChange(v=>draft.notePath=v)
   })
  field('root','课题根目录','直接包含 research_log 或 research_specs 的本地目录。','本机绝对路径')
  field('profilePath','图表配置（可选）','指定课题的 JSON 配置，留空时显示日志分布。','配置文件绝对路径')
  new Setting(c).addButton(b=>b.setButtonText('取消').onClick(()=>this.close()))
    .addButton(b=>b.setButtonText('保存并查看').setCta().onClick(async()=>{
     const issue=checkSelection(this.owner,draft)
     if(issue)return new Notice(issue)
     if(draft.notePath&&!projectFiles(this.app).some(f=>f.path===draft.notePath))return new Notice('未找到所选课题主页，请重新选择或切换为仅查看记录')
     if(!draft.id)draft.id=randomUUID()
     const others=this.owner.settings.projects
     if(others.some(p=>p.id!==draft.id&&path.relative(p.root,draft.root)===''))return new Notice('该课题已存在，可直接编辑')
     if(draft.notePath&&others.some(p=>p.id!==draft.id&&p.notePath===draft.notePath))return new Notice('该笔记已关联其他课题，请先编辑原有连接')
     const projects=this.original?.id?others.map(p=>p.id===draft.id?draft:p):[...others,draft]
     b.setDisabled(true)
     if(await this.owner.update({projects,active:draft.id})){
       this.close()
       this.done?.()
       await this.owner.openView()
     }else b.setDisabled(false)
    }))
 }
 onClose(){this.contentEl.empty()}
}
class ForgetProject extends Modal{
 constructor(owner,p,done){super(owner.app);this.owner=owner;this.project=p;this.done=done}
 onOpen(){
  this.setTitle('从列表移除课题')
  this.contentEl.createEl('p',{text:`移除“${this.project.name}”的本地连接？所有研究文件和图表配置均会保留。`})
  new Setting(this.contentEl).addButton(b=>b.setButtonText('取消').onClick(()=>this.close()))
   .addButton(b=>b.setButtonText('移除连接').setWarning().onClick(async()=>{
    const projects=this.owner.settings.projects.filter(p=>p.id!==this.project.id)
    if(await this.owner.update({projects})){this.close();this.done()}
   }))
 }
 onClose(){this.contentEl.empty()}
}
class WorkbenchSettings{
 constructor(owner,c){this.owner=owner;this.containerEl=c}
 display(){
  const c=this.containerEl, owner=this.owner
  c.empty()
  new Setting(c).setName('本地课题').setHeading().addButton(b=>b.setButtonText('添加课题').setCta()
    .onClick(()=>new ProjectEditor(owner,null,()=>this.display()).open()))
  new Setting(c).setName('自动更新').setDesc('首页监听已绑定主页的课题，详情页监听当前课题。短时间连续写入会合并，另每 30 秒核对一次文件状态。')
    .addToggle(t=>t.setValue(owner.settings.auto).onChange(async auto=>{await owner.update({auto});this.display()}))
  for(const p of owner.settings.projects){
   new Setting(c).setName(p.name).setDesc([p.notePath||'未关联课题主页',p.root].join(' · '))
    .addButton(b=>b.setButtonText('查看').onClick(async()=>{if(await owner.update({active:p.id}))await owner.openView()}))
    .addButton(b=>b.setButtonText('编辑').onClick(()=>new ProjectEditor(owner,p,()=>this.display()).open()))
    .addExtraButton(b=>b.setIcon('trash-2').setTooltip('移除连接').onClick(()=>new ForgetProject(owner,p,()=>this.display()).open()))
  }
  c.createEl('p',{text:'项目路径保存在当前库的插件配置中。研究日志和图件在内存中展示，不向笔记库写入快照。',cls:'setting-item-description'})
 }
}
function button(parent,name,icon,run){
 const b=parent.createEl('button',{cls:'clickable-icon rwp-button',attr:{'aria-label':name,title:name,type:'button'}})
 setIcon(b,icon)
 b.addEventListener('click',run)
 return b
}

class WorkbenchView extends ItemView {
 constructor(leaf,owner){
  super(leaf)
  this.owner=owner
  this.generation=0
  this.lastFocus=0
  this.activeId=''
 }
 getViewType(){return VIEW}
 getDisplayText(){return '课题工作台'}
 getIcon(){return 'panels-top-left'}
 async onOpen(){
  this.owner.views.add(this)
  this.mounted=true
  const el=this.contentEl
  el.empty()
  el.addClass('rwp-root')
  const bar=el.createDiv({cls:'rwp-toolbar'})

  const back=button(bar,'返回科研工作台','arrow-left',()=>this.owner.host.activateView())
  back.addClass('rwp-home')
  back.createSpan({text:'科研工作台'})
  setIcon(bar.createDiv({cls:'rwp-chevron'}),'chevron-right')

  this.picker=bar.createEl('select',{cls:'dropdown rwp-picker',attr:{'aria-label':'选择课题'}})
  this.picker.addEventListener('change',async()=>{
   if(!await this.owner.update({active:this.picker.value}))this.picker.value=this.owner.settings.active
  })

  this.noteButton=button(bar,'打开课题笔记','file-text',()=>this.owner.openNote(this.activeId))
  this.noteButton.addClass('rwp-note')
  this.noteButton.createSpan({text:'课题笔记'})
  this.live=bar.createDiv({cls:'rwp-status',attr:{role:'status','aria-live':'polite'}})
  this.live.createSpan({cls:'rwp-dot'})
  this.message=this.live.createSpan()
  this.manual=button(bar,'立即刷新','refresh-cw',()=>this.refresh())
  this.modeButton=button(bar,'切换自动更新','pause',()=>this.owner.update({auto:!this.owner.settings.auto}))
  this.editButton=button(bar,'编辑本课题','settings-2',()=>this.edit())
  button(bar,'添加本地课题','plus',()=>new ProjectEditor(this.owner,null).open())
  this.notice=el.createDiv({cls:'rwp-problem',attr:{role:'alert'}})
  this.notice.hidden=true
  this.stage=el.createDiv({cls:'rwp-stage'})
  this.win=el.ownerDocument.defaultView
  this.receive=event=>this.onFrame(event)
  this.focus=()=>{
   if(!this.owner.settings.auto||!this.session||this.contentEl.ownerDocument.hidden)return
   if(Date.now()-this.lastFocus>5000){this.lastFocus=Date.now();this.session.refresh('focus')}
  }
  this.win.addEventListener('message',this.receive)
  this.win.addEventListener('focus',this.focus)
  el.ownerDocument.addEventListener('visibilitychange',this.focus)
  this.renderSettings()
 }
 edit(){
  const p=this.owner.settings.projects.find(p=>p.id===this.activeId)
  if(p)new ProjectEditor(this.owner,p).open()
 }
 status(state,text){
  this.live.dataset.status=state
  this.message.textContent=text
  this.live.title=text
 }
 error(detail){
  this.status('warning',this.current?'暂缓更新':'读取异常')
  if(!this.current&&!this.stage.querySelector('.rwp-repair')){
   this.stage.querySelector('.rwp-loading')?.remove()
   const guide=this.stage.createDiv({cls:'rwp-welcome rwp-repair'})
   setIcon(guide.createDiv({cls:'rwp-guide-icon'}),'folder-search')
   guide.createEl('h2',{text:'暂时无法显示研究记录'})
   guide.createEl('p',{text:'请按上方提示检查课题目录和图表配置。完成后可以重新读取，原始文件会保持不变。'})
   const actions=guide.createDiv({cls:'rwp-guide-actions'})
   actions.createEl('button',{text:'重新读取',cls:'mod-cta',attr:{type:'button'}}).onclick=()=>this.refresh()
   actions.createEl('button',{text:'编辑课题',attr:{type:'button'}}).onclick=()=>this.edit()
  }
  this.notice.textContent=detail+(this.current?'。当前保留上次成功读取的页面。':'。')+
   (this.owner.settings.auto&&!this.stopped?'将自动重试。':'可以使用刷新按钮重试。')
  this.notice.hidden=false
 }
 renderSettings(){
  if(!this.mounted)return
  const {auto,projects,active}=this.owner.settings
  this.picker.empty()
  for(const p of projects)this.picker.createEl('option',{text:p.name}).value=p.id
  this.picker.value=active
  const p=projects.find(o=>o.id===active)
  this.noteButton.hidden=!p?.notePath
  for(const control of [this.picker,this.manual,this.editButton,this.modeButton])control.hidden=!p
  this.picker.disabled=this.manual.disabled=this.editButton.disabled=this.modeButton.disabled=!p
  this.modeButton.setAttribute('aria-label',auto?'暂停自动更新':'启用自动更新')
  this.modeButton.title=auto?'暂停自动更新':'启用自动更新'
  setIcon(this.modeButton,auto?'pause':'play')
  const identity=JSON.stringify([active,p?.root,p?.profilePath])
  const same=this.identity===identity
  if(same&&this.auto===auto&&this.session)return
  this.stop()
  this.identity=identity
  this.activeId=active
  this.auto=auto
  if(!same){
   this.state=null
   this.stage.empty()
   this.current=null
   this.stats=null
   this.lastDigest=null
   this.brokenFrame=false
  }
  this.notice.hidden=true
  if(!p){
   this.status('idle','尚未添加课题')
   this.stage.empty()
   const guide=this.stage.createDiv({cls:'rwp-welcome'})
   setIcon(guide.createDiv({cls:'rwp-guide-icon'}),'notebook-tabs')
   guide.createEl('h2',{text:'在这里查看研究进展'})
   guide.createEl('p',{text:'选择直接包含 research_log 或 research_specs 的本机课题目录。工作台会自动更新日志、实验规格和证据，原件保持只读。'})
   guide.createEl('p',{text:'还没有这些文件？可以先在科研工作台管理笔记和日程，稍后再关联。'})
   const actions=guide.createDiv({cls:'rwp-guide-actions'})
   actions.createEl('button',{text:'关联本地课题',cls:'mod-cta rwp-connect',attr:{type:'button'}}).onclick=()=>new ProjectEditor(this.owner,null).open()
   actions.createEl('button',{text:'返回科研工作台',attr:{type:'button'}}).onclick=()=>this.owner.host.activateView()
   return
  }
  this.stopped=false
  this.status('busy','正在核对课题')
  if(!this.current){
   this.stage.empty()
   this.stage.createDiv({cls:'rwp-loading',text:'正在读取日志和规格…'})
  }
  this.lastFocus=Date.now()
  const generation=this.generation
  try{
   this.session=this.owner.pool.subscribe({id:p.id,root:p.root,profilePath:localProfile(this.owner,p),auto},'detail',msg=>{
    if(this.mounted&&this.generation===generation)this.handle(msg)
   })
  }catch(e){this.stopped=true;this.error('无法启动本地文件监听，请检查桌面环境')}
 }
 refresh(){
  if(!this.session||this.stopped){this.stop();this.renderSettings();return}
  this.session.refresh(this.brokenFrame?'reload':'refresh')
 }
 handle(msg){
  if(msg.type==='reading'){this.status('busy','正在核对');return}
  if(msg.type==='problem'||msg.type==='fatal'){
   if(msg.type==='fatal')this.stopped=true
   this.dropPending()
   this.error(msg.detail)
   return
  }
  if(msg.type!=='snapshot')return
  if(!msg.html){
   if(this.pending&&this.pendingMeta?.digest===msg.digest)return
   if(this.pending)this.dropPending()
   if(!this.current||this.brokenFrame||msg.digest!==this.lastDigest){this.session.refresh('reload');return}
   this.confirm(msg)
   return
  }
  this.dropPending()
  const frame=this.stage.createEl('iframe',{cls:'rwp-sheet rwp-pending',attr:{
   title:'课题工作台 · 只读',sandbox:'allow-scripts allow-downloads',referrerpolicy:'no-referrer'
  }})
  this.pending=frame
  this.pendingMeta={...msg,html:null}
  this.frameTimeout=setTimeout(()=>{
   if(this.pending!==frame)return
   this.brokenFrame=true
   this.dropPending()
   this.stopped=true
   this.error('界面加载超时，请刷新')
  },15000)
  frame.srcdoc=msg.html
 }
 confirm(meta){
  this.stats=meta.stats
  this.checked=meta.checked
  this.lastDigest=meta.digest
  this.lastReason=meta.reason
  this.lastFocus=Date.now()
  const time=new Date(meta.at).toLocaleTimeString('zh-CN',{hour12:false})
  const mode=this.auto?(meta.degraded?'定时核对':'自动更新'):'手动更新'
  this.status(meta.warnings||meta.degraded?'warning':this.auto?'live':'idle',mode+' · '+time)
  this.live.title=`上次核对 ${time} · ${meta.stats.events} 条日志 · ${meta.stats.specs} 版规格 · ${meta.checked} 个课题文件`+(meta.degraded?' · 部分目录改用定时核对':'')
  this.notice.hidden=true
  this.brokenFrame=false
 }
 send(frame,type,value){
  const theme=this.contentEl.ownerDocument.body.classList.contains('theme-dark')?'dark':'light'
  if(frame&&this.session)frame.contentWindow?.postMessage({rwb:1,channel:this.session.channel,type,theme,value},'*')
 }
 onFrame(event){
  if(!this.session||!event.source)return
  const data=event.data
  if(data?.rwb!==1||data.channel!==this.session.channel)return
  if(event.source===this.pending?.contentWindow&&data.type==='ready'){
   clearTimeout(this.frameTimeout)
   const frame=this.pending
   this.pending=null
   this.current?.remove()
   this.stage.querySelector('.rwp-loading')?.remove()
   this.stage.querySelector('.rwp-repair')?.remove()
   frame.classList.remove('rwp-pending')
   this.current=frame
   this.send(frame,'init',this.state)
   this.confirm(this.pendingMeta)
   this.pendingMeta=null
  }else if(event.source===this.current?.contentWindow&&data.type==='state'&&data.value?.version===1){
   this.state=data.value
  }
 }
 dropPending(){
  clearTimeout(this.frameTimeout)
  this.pending?.remove()
  this.pending=this.pendingMeta=null
 }
 stop(){
  this.generation++
  this.dropPending()
  this.session?.close()
  this.session=null
 }
 dispose(){
  if(!this.mounted)return
  this.mounted=false
  this.stop()
  this.win.removeEventListener('message',this.receive)
  this.win.removeEventListener('focus',this.focus)
  this.contentEl.ownerDocument.removeEventListener('visibilitychange',this.focus)
  this.owner.views.delete(this)
  this.state=this.current=null
  this.contentEl.empty()
  this.contentEl.removeClass('rwp-root')
 }
 async onClose(){this.dispose()}
}
module.exports = {VIEW, WorkbenchView, ProjectEditor, WorkbenchSettings, normalize, button, localProfile, cleanNote}




