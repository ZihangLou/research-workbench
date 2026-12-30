function tags(e) {
 const links=related(e.id)
 const summary=links.some(l=>l.formal&&l.to===e.id)?'有更正':links.some(l=>!l.formal)?'正文关联':''
 return pill(typeName[e.type],tone[e.type])+(summary?pill(summary,'gold'):'')
}
function historyRow(e,small=false){
 const rel=related(e.id)[0]
 const link=rel?go('entry:'+(rel.to===e.id?rel.from:rel.to),rel.formal?'更正链':'正文关联'):e.exp?go('exp:'+e.exp,'查看实验'):go('entry:'+e.id,'查看原记录')
 const title=e.exp&&e.title.startsWith(e.exp)?e.title.slice(e.exp.length).replace(/^[\s|·：:—-]+/,'')||e.title:e.title
 return `<div class="event ${tone[e.type]}">${btn('entry:'+e.id,`<span class="row-label"><time>${e.date} ${e.clock}</time>${tags(e)}<span class="small-code">${e.exp||'课题'}</span></span><strong>${html(title)}</strong>${small?'':`<span class="muted excerpt">${html(e.summary)}</span>`}`,'event-button')}${small?'':`<div class="origin">${statuses[e.status]} · ${e.evidence.length} 条证据 ${link}</div>`}</div>`
}
function recent(){return `<section class="panel surface activity">${headline('history','最近记录',go('nav:log'))}<div class="events compact">${rows.slice(0,3).map(e=>historyRow(e,true)).join('')||noItems('尚无日志')}</div></section>`}

function cluePanel(){
 const first=steps[0]||rows[0]
 const pending=currentTasks.find(e=>!['done','cancelled'].includes(e.task.state))
 const link=db.links[0]
 const items=new Map()
 function add(e,label,tone,icon,detail){
  if(e && items.size<3 && !items.has(e.id))items.set(e.id,[e,label,tone,icon,detail])
 }
 add(first,first?.next_step?'最近的下一步':'最近记录','blue','flag',first?.next_step||first?.summary)
 if(pending){
  const later=pending.exp?getExp(pending.exp).entries.indexOf(pending):0
  add(pending,'历史任务 · '+pending.task.state,'rust','pause',later>0?'同一实验另有 '+later+' 条后续日志，点击核对。':pending.next_step||pending.task.key)
 }
 const focus=steps.find(e=>e.exp!==first?.exp&&e.type==='result')
 add(focus,'结果中的后续事项','violet','clock',focus?.next_step)
 if(link && !items.has(link.from) && items.size===3) items.delete(focus?.id)
 if(link)add(byId[link.from],link.formal?'更正记录':'正文提到旧记录','gold','history',byId[link.from].summary)
 for(const e of steps) add(e,'历史后续事项','violet','flag',e.next_step)
 const cards=[...items.values()].map(([e,title,tone,i,desc])=>btn('entry:'+e.id,`<span class="tile ${tone}">${icon(i,20)}</span><span class="task-main"><span class="row-label"><span class="small-code">${e.exp||'课题日志'}</span><span class="muted">${html(title)}</span></span><strong>${html(e.title)}</strong><span class="muted excerpt">${html(desc)}</span></span>${icon('chev',16)}`,'task-line')).join('')
 return `<section class="panel surface next">${headline('checklist','续接线索',go('nav:follow','查看详情'))}<div class="task-list">${cards||noItems('暂无可续接的记录')}</div><div class="soft-line">仅展示记录当时的安排，执行前请核对授权。</div></section>`
}

function expTable(compact){
 const activity=state.mode==='活动分布'
 const ordered=structured?[...exps].sort((a,b)=>b.id.localeCompare(a.id,undefined,{numeric:true})):exps
 const items=compact?ordered.slice(state.offset,state.offset+cols):[...exps].sort((a,b)=>a.id.localeCompare(b.id,undefined,{numeric:true}))
 const windowDays=days.slice(-7)
 const sameMonth=windowDays.every(d=>d.slice(0,7)===windowDays[0].slice(0,7))
 const heading=activity?`<span class="strip">${windowDays.map(d=>`<span title="${d}">${sameMonth?d.slice(-2)+'日':d.slice(5)}</span>`).join('')}</span>`:structured?'<span>规格版本</span><span>技术验收</span>':'<span>最近记录</span><span>协议 / 计划</span>'
 const body=items.map(x=>{
 const v=x.versions[0], n=x.entries.length, date=x.entries[0]?.date.slice(-5)
 const strip=`<span class="strip">${windowDays.map(d=>{const k=x.entries.filter(e=>e.date===d).length;return `<i class="depth${Math.min(3,k)}" title="${d} · ${k} 条日志">${k||'·'}</i>`}).join('')}</span>`
 const version=v?.formal?`<span class="version">v${v.rev}${x.versions.filter(d=>d.formal).length>1?` · 共 ${x.versions.filter(d=>d.formal).length} 版`:''}</span>${pill(html(v.specStatus==='frozen'?v.qc:v.binding),statusTone(v.qc))}`:`<span class="version">${structured?'无正式版':date||'—'}</span>${v?pill(x.versions.length+' 份文档','blue'):pill('未收录')}`
 return btn('exp:'+x.id,`<span class="exp-key">${x.id}</span><span class="exp-name" title="${html(x.name)}">${html(x.name)}</span>${activity?strip:version}<span class="counts">${n}</span>${icon('chev',14)}`,'x-row')
 }).join('')
 return items.length?`<div class="x-list ${activity?'heat':'versions'}" style="--days:${Math.max(1,windowDays.length)}"><div class="x-row x-head"><span>编号</span><span>实验主题</span>${heading}<span class="counts">日志</span><span></span></div>${body}</div>`:noItems('尚无可归入实验的记录')
}
function indexView(compact){
 const total=exps.length;
 const pages=`<div class="steps">${btn('previous',icon('chev',14),'prev',`aria-label="上一组" ${!state.offset?'disabled':''}`)}<span>${state.offset+1}–${Math.min(total,state.offset+cols)} / ${total}</span>${btn('more',icon('chev',14),'',`aria-label="下一组" ${state.offset+cols>=total?'disabled':''}`)}</div>`;
 const note=state.mode==='活动分布'?'最近 '+Math.min(days.length,7)+' 个记录日的日志条数 · 北京时间':structured?'最高版本 · 全部规格中 '+db.stats.pass+' 版有 PASS 回执':'按原生编号归集';
 return `<section class="panel surface registry ${compact?'short':'full'}">${headline('gantt',compact?'实验进展':'实验索引',group([summaryMode,'活动分布'],'mode',state.mode))}
 ${!compact?`<p class="hint">共 ${total} 个原生编号，${rows.filter(e=>e.exp).length} 条记录归入实验。${btn('ungrouped',`另有 ${rows.filter(e=>!e.exp).length} 条课题记录`,'link')}。${structured?'点击实验可逐版核对规格与验收依据。':'非标题起首的编号可通过全文搜索查找。'}</p>`:''}
 ${expTable(compact)}
 <div class="panel-bottom"><span>${note}</span>${compact?(total>cols?pages:go('nav:exp','全部实验')):go('about','归集规则')}</div></section>`;
}
function logPage(){
 const sel=choose([['','全部实验'],['@none','课题记录'],...[...exps].sort((a,b)=>a.id.localeCompare(b.id)).map(x=>[x.id,x.id+' '+x.name])],state.exp,'exp','筛选实验');
 const stat=choose([['','核验状态'],...Object.entries(statuses)],state.status,'status','筛选核验状态');
 const a=rows.filter(e=>(!state.exp||(state.exp==='@none'?!e.exp:e.exp===state.exp))&&(!state.status||e.status===state.status)&&(state.logType==='全部'||(typeName[e.type]===state.logType)));
 const b=a.filter(e=>!state.date||state.date===e.date);if(state.sort!=='最新在前')b.reverse();
 const size=12,start=state.page*size,max=Math.ceil(b.length/size);
 const daylist=days.map(d=>[d,a.filter(e=>e.date===d).length]);const peak=Math.max(1,...daylist.map(x=>x[1]));
 const messages=b.slice(start,start+size).map(e=>historyRow(e)).join('')||noItems('当前条件下没有日志','reset');
 return `<section class="panel surface large timeline">${headline('history',`研究历程 <em>${b.length}</em>`,`<div class="filters">${sel}${stat}${btn('reverse',icon('sort',15)+state.sort,'outline')}</div>`)}
 <div class="log-tools">${group(['全部',...Object.values(typeName).filter(t=>rows.some(r=>typeName[r.type]===t))],'kind',state.logType)}${btn('reset','重置筛选','go')}</div>
 <div class="log-grid"><div><div class="page-tools"><span>北京时间 · ${state.date||'全部日期'}</span>${b.length?`<div class="steps">${btn('page:prev',icon('chev',14),'prev',`aria-label="前一页" ${!state.page?'disabled':''}`)}${state.page+1} / ${max}${btn('page:next',icon('chev',14),'',`aria-label="后一页" ${state.page+1>=max?'disabled':''}`)}</div>`:''}</div><div class="events">${messages}</div>${state.page+1<max?btn('page:next','下一页'+icon('right',15),'outline'):''}</div>
 <aside class="calendar"><div class="month-title"><strong>${icon('calendar',17)}日志日期</strong>${btn('day:','全部日期','go')}</div><div class="dates-list">${daylist.map(([d,n])=>btn('day:'+d,`<span>${d}</span><span class="track"><i style="width:${100*n/peak}%"></i></span><b>${n}</b>`,'',`aria-pressed="${state.date===d}"`)).join('')}</div><div class="month-foot">数字是符合当前实验、状态和类型的日志条数。</div><p class="muted">更正类型按原日志登记。正文关联单独标注，仍保留两条记录。</p></aside></div></section>`;
}
function docRow(d){
 return btn('doc:'+d.i,`<span class="exp-key">${d.exp}</span><span class="doc-title"><strong>${html(d.title)}</strong><small>${html(d.path)}</small></span>${pill(html(d.kind),'blue')}${d.formal?pill(html(d.specStatus==='frozen'?d.qc:d.binding),statusTone(d.qc)):structured?pill('历史资料'):''}${icon('chev',16)}`,'doc-row');
}

function docsPage(){
 const list=[...docs].sort((a,b)=>b.exp.localeCompare(a.exp,undefined,{numeric:true})||(b.rev||0)-(a.rev||0))
 const {specs,legacy,frozen,pass}=db.stats
 const desc=specs?`共 ${specs} 版规格，${frozen} 版与冻结日志摘要一致，${pass} 版匹配同版最终 PASS 回执。仅展示已存档的验收结果。`:'本次未收录标准规格。'
 return `<section class="panel surface large docs">${headline('book',structured?'实验规格与验收':'协议与阶段计划',go('about','数据说明'))}
 <p class="hint">${desc}${legacy?`另收录 ${legacy} 份历史文档，单独列示，不据此推定冻结或验收状态。`:''}</p>${list.map(docRow).join('')||noItems('暂无规格或历史协议')}</section>`
}
function followPage(){
 const tasks=currentTasks.map(e=>`<div class="followitem"><div class="row-label">${pill(e.exp||'课题')}${pill(html(e.task.state),e.task.state==='done'?'green':'rust')}<small>${e.date} ${e.clock}</small></div>${btn('entry:'+e.id,html(e.title),'text-title')}<p>${html(e.task.key)}</p><div class="row-label">${linkTo(e,'查看日志')}${e.exp?go('records:'+e.exp,'查看实验完整历程'):''}</div></div>`).join('')
 const follow=steps.map(e=>`<div class="followitem"><div class="row-label">${pill(e.exp||'课题')}${pill(state.read.has(e.id)?'已阅':'历史说明',state.read.has(e.id)?'green':'blue')}<small>${e.date} ${e.clock}</small></div>${btn('entry:'+e.id,html(e.title),'text-title')}<p>${html(e.next_step)}</p><div class="row-label">${linkTo(e,'查看日志')}${btn('seen:'+e.id,state.read.has(e.id)?'恢复未读':'标为已阅','quiet')}</div></div>`).join('')
 const changes=db.links.map(l=>`<div class="followitem">${pill(l.formal?'正式更正':'正文关联','gold')}${btn('entry:'+l.from,html(byId[l.from].title),'text-title')}<p>${l.formal?'来自 corrects 字段，早期记录保留。':'日志正文明确提到取代旧记录，原事件状态保持不变。'}</p>${go('entry:'+l.to,'查看早期记录')}</div>`).join('')
 return `<div class="columns follow"><section class="panel surface">${headline('checklist',hasTasks?'任务记录 · '+currentTasks.length:'日志中的后续事项',hasTasks?'':pill('无结构化任务'))}<p class="hint">${hasTasks?'按实验号和任务键显示最后登记状态。遇到历史阻断，请核对后续日志与授权。':'按时间展示原日志的下一步。已阅标记仅在本页生效。'}</p>
 ${tasks||follow||noItems('暂无后续事项')}</section>
 <div><section class="panel surface">${headline('history','更正与追溯')} ${changes||noItems('未发现明确的更正关联')}</section>${hasTasks?`<section class="panel surface">${headline('flag','历史后续事项')}<details><summary>展开 ${steps.length} 条原始说明</summary>${follow}</details></section>`:''}</div></div>`
}
function home(){return indicators()+`<div class="columns">${indexView(true)}${cluePanel()}${chartPanel(true)}${recent()}</div>`}
function render(){
 dollar('#menu').innerHTML=nav();
 dollar('#main').innerHTML=({home,exp:()=>indexView(false),log:logPage,docs:docsPage,result:resultsPage,follow:followPage})[state.view]();
}
