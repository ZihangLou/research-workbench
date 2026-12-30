const section=(t,c)=>`<section class="slice"><h3>${t}</h3>${c}</section>`
const line=(t,s)=>s?section(t,`<p>${html(s)}</p>`):''
function expDetail(id,tab){
 const x=getExp(id), recent=x.entries[0]
 const nav=`<div class="detail-meta">${pill(x.entries.length+' 条日志','blue')}${pill(x.versions.length+' 份文档',x.versions.length?'green':'gold')}${recent?`<span>末次记录 ${recent.date} ${recent.clock}</span>`:''}</div><div class="detail-tabs">${[['exp','概况'],['versions','规格与协议'],['records','日志与证据']].map(([k,n])=>btn('switch:'+k+':'+id,n,'',`aria-pressed="${k===tab}"`)).join('')}</div>`
 const versions=x.versions.map(v=>btn('doc:'+v.i,`<span>${html(v.title)}<small>${html(v.kind)} ${html(v.qc||'')}</small></span>${icon('chev',15)}`,'option-row')).join('')
 const source=charts.map((c,i)=>c.exp===id?go('table:'+i,html(c.label)):'').join(' ')
 let details=''
 if(tab==='exp'){
  const outcome=x.entries.find(e=>e.type==='result'&&!e.excluded)
  if(recent)details+=line('最近记录 · '+recent.date,recent.summary)+linkTo(recent,'查看日志及证据')+line('当时记录的下一步',recent.next_step)
  if(outcome&&recent!==outcome)details+=section('最近结果',btn('entry:'+outcome.id,html(outcome.title),'text-title'))
  if(source)details+=section('结果摘录',`<div class="source-chips">${source}</div>`)
  if(versions) details+=section('规格与历史文档',versions)
 }else if(tab==='versions')details=versions||noItems('未收录该实验的独立文档')
 else details=`<div class="events">${x.entries.map(e=>historyRow(e)).join('')||noItems('暂无对应日志')}</div>`
 return [id+'  /  实验索引',x.name,nav+details]
}
function linksFor(id) {
 return related(id).map(l=>{
  const earlier=id===l.to, other=earlier?l.from:l.to
  const reason=l.formal?'日志以 corrects 字段明确登记更正。':'正文中提到取代旧记录，未登记正式更正，保留两条记录的原状态。'
  return `<div class="warn"><b>${l.formal?(earlier?'该记录有更正':'更正记录'):'正文关联'}</b><p>${reason}</p>${go('entry:'+other,earlier?'查看后续记录':'查看早期记录')}</div>`
 }).join('')
}
function refMarkup(r){
 return `<div class="proof"><code>${html(r.locator)}</code>${r.revision?`<small>${html(r.revision)}</small>`:''}${r.detail?`<p>${html(r.detail)}</p>`:''}${r.sha256?`<details><summary>日志中的 SHA-256</summary><code>${html(r.sha256)}</code></details>`:''}</div>`;
}
function entryDetail(id){
 const e=byId[id];
 return [e.date+' '+e.clock+' 北京时间  /  '+typeName[e.type],e.title,`<div class="detail-meta">${rlink(e)}${pill(statuses[e.status],e.status==='verified'?'green':'gold')}${e.task?pill(html(e.task.state)):''}</div>`+
 linksFor(id)+
 (e.task?line('任务键与历史状态',e.task.key+' · '+e.task.state):'')+
 (e.task && e.exp && getExp(e.exp).entries[0]!==e?go('records:'+e.exp,'查看同一实验的后续日志'):'')+
 (charts.some(c=>c.id===id)?section('关联结果表',charts.map((c,i)=>c.id===id?go('table:'+i,html(c.label)):'').join(' ')):'')+
 line('研究问题',e.question)+line('记录摘要',e.summary)+line('依据与理由',e.rationale)+line('决策来源',e.decision_source)+line('原记录的核验范围',e.verification)+line('当时记录的下一步',e.next_step)+
 (e.context.verification_summary?section('归档记录',line('运行状态',e.context.execution)+line('日志中的技术验收',e.context.qc)+line('当时的判断',e.context.conclusion)+line('局限',e.context.limits)+'<p class="hint">这里保留归档当时的判断。同版验收回执及核对结果见实验规格。</p>'):'')+
 (Object.keys(e.context).length?`<details class="fold"><summary>记录附加字段</summary>${Object.entries(e.context).map(([k,v])=>`<div class="proof"><strong>${html(k)}</strong><p>${html(v)}</p></div>`).join('')}</details>`:'')+
 (e.exp?getExp(e.exp).versions.filter(d=>d.freezePath?.endsWith('/'+id+'.json')||d.path===e.context?.spec_path||e.evidence.some(v=>v.locator===d.path)).map(d=>go('doc:'+d.i,'打开 '+html(d.kind))).join(''):'')+
 section('证据引用 · '+e.evidence.length,e.evidence.map(refMarkup).join('')||'<p>原记录未列证据。</p>')+
 `<p class="path">research_log/events/${e.id}.json</p>`];
}
function docDetail(i){
 const d=docs[i],versions=getExp(d.exp).versions;
 const id=d.freezePath?.split('/').pop().replace(/\.json$/,'');
 const nav=versions.length>1?`<div class="group">${versions.map(v=>btn('revision:'+v.i,v.formal?'v'+v.rev:html(v.title),'',`aria-pressed="${v.i===d.i}"`)).join('')}</div>`:'';
 let desc=`<div class="detail-meta">${rlink(d)}${pill(html(d.kind),'blue')}${d.formal?pill(html(d.binding),d.freezePath?'green':'gold')+pill(html(d.qc),statusTone(d.qc)):''}</div>${nav}<div class="path">${html(d.path)}</div>`;
 if(d.formal){
 if(d.specStatus==='frozen'&&/草案|待审|draft/i.test(d.title)){
  desc+='<p class="hint">原文标题保留了起草时的措辞。文件头标记为 frozen，'+(d.freezePath?'已与本版冻结日志核对摘要。':'本版尚未核对通过冻结摘要。')+'</p>'
 }
 desc+=`<div class="source-chips">${pill('研究模式 · '+html(d.modeLabel),'violet')}${d.verifyStatus?pill('回执 '+Object.entries(d.counts).map(([k,n])=>html(k)+' '+n).join(' · '),statusTone(d.verifyStatus)):pill('未匹配同版最终验收','gold')}</div>`+line('规格提要',d.body)+
 section('冻结与验收依据',`<p class="preline">${html(d.trace)}</p>`)+(id&&Object.hasOwn(byId,id)?go('entry:'+id,'查看对应冻结日志'):'')+
 `<div class="note">技术验收与科学判断分开。${d.verifyStatus==='PASS'?(d.qc.includes('负结果')?'该版保留负结果，跳过的阶段见上方验收依据。':'该版已有最终 PASS 回执。'):d.verifyStatus?'本版最终回执为 '+html(d.verifyStatus)+'。':'本版未匹配到正式最终回执。'}</div>`+
 `<details class="fold"><summary>展开 ${d.checks.length} 项规格判据</summary>${d.checks.map(c=>`<div class="criterion"><strong>${html(c.key)}</strong><span>${html(c.label)}<small>${html([c.stage,c.phase,c.severity].filter(Boolean).join(' · '))}</small></span>${pill(html(c.status)+(c.negative?' · 保留负结果':''),c.negative?'gold':c.status==='PASS'?'green':c.status==='FAIL'?'rust':'slate')}</div>`).join('')}</details>`;
 desc+=`<details class="fold original"><summary>阅读规格正文 · Markdown</summary><p class="hint">保留原文件正文，省略结构化文件头，部分路径已隐藏。</p><pre>${html(d.original)}</pre></details>`;
 }else desc+=`<p class="hint">历史文档 · 已隐藏部分路径与本机标识</p><pre>${html(d.body)}</pre>`;
 desc+=`<details class="fold"><summary>源文件 SHA-256</summary><p class="path">${html(d.sha)}</p>${d.parentSha?`<p class="path">关联规格 ${html(d.parentSha)}</p>`:''}</details>`;
 return [d.exp+'  /  '+(d.formal?'规格摘要与回执':'历史文档'),d.title,desc];
}
function searchResults(){
 const q=state.query.trim().toLowerCase(),found=[];
 function match(test,key,kind,title){if(test.toLowerCase().includes(q))found.push([key,kind,title])}
 for(const x of exps)match(x.id+x.name,'exp:'+x.id,'实验',x.id+' '+x.name);
 for(const d of docs)match([d.exp,d.title,d.kind,d.path,d.body,d.original,d.sha].join(' '),'doc:'+d.i,d.formal?'规格':'文档',d.exp+' '+d.title+' · '+d.kind);
 for(const e of rows)match(JSON.stringify(e),'entry:'+e.id,typeName[e.type],e.title);
 return `<p class="muted">${q?found.length+' 条匹配':'按编号、关键词或证据文件名查找'}</p>`+found.map(([k,kind,title])=>btn(k,pill(kind,'blue')+`<span>${html(title)}</span>`+icon('chev',14),'search-result')).join('')+(!found.length?noItems('没有匹配的记录'):'');
}

function reportText(){
 const {stats}=db, last=rows[0]
 const results=rows.filter(e=>e.type==='result'&&!e.excluded).slice(0,3)
 return `# ${project} · 课题简报

> 内部材料。${last?'日志截至 '+last.date+' '+last.clock+'（北京时间）。':''}核验标记沿用原记录，技术验收与科学判断分开阅读。

共 ${stats.events} 条日志，${stats.experiments} 个实验及子实验编号，${stats.evidence} 次证据引用。
收录 ${stats.specs} 版规格、${stats.legacy} 份历史文档。${stats.frozen} 版与冻结摘要一致，${stats.pass} 版匹配同版最终 PASS 回执。
${db.warnings.map(w=>'需复核　'+w).join('\n')}

## 最近的结果记录

${results.map(e=>`### ${e.title}

${e.summary}

核验范围　${e.verification||'日志未列明'}

来源　research_log/events/${e.id}.json
${related(e.id).map(l=>'关联记录　'+(l.from===e.id?l.to:l.from)).join('\n')}`).join('\n\n')||'没有可列出的结果日志。'}

## 追溯提示

${db.links.map(l=>`- ${l.formal?'正式更正':'正文关联'}　${l.from} → ${l.to}`).join('\n')||'未发现明确关联。'}

简报按记录时间摘选。查阅结果前请结合证据、后续日志和实验适用范围。`
}
function getPane(type,arg){
 if(['exp','versions','records'].includes(type))return expDetail(arg,type);
 if(type==='entry')return entryDetail(arg);
 if(type==='doc')return docDetail(+arg);
 if(type==='figure')return figureDetail(+arg);
 if(type==='table')return tableDetail(+arg);
 if(type==='search')return ['全文检索  /  课题内','搜索课题',`<label class="search-box">${icon('search')}<input type="text" inputmode="search" id="search-field" aria-label="关键词" placeholder="搜索实验、日志、规格与证据" autocomplete="off" value="${html(state.query)}"></label><div id="matches" aria-live="polite">${searchResults()}</div>`];
 if(type==='report')return ['内部材料  /  Markdown','课题简报',`<div class="download-row">${btn('download',icon('export',16)+'下载简报 .md','primary')}<span class="muted">含未公开研究信息</span></div><pre>${html(reportText())}</pre>`];
 if(type==='evidence')return ['数据来源  /  证据索引','证据引用分布',line('计数方式','按事件中 evidence 数组的条目计数。同一文件多次引用时会重复计算。选择记录查看原始定位信息。')+rows.filter(e=>e.evidence.length).map(e=>btn('entry:'+e.id,`<span>${kb(e.title,52)}</span>${pill(e.evidence.length+' 条','blue')}`,'option-row')).join('')];

 return ['科研工作台  /  本地快照','来源与范围',
 line('需要复核',db.warnings.join('\n'))+
 line('归集方法',`${project}。按 research_log/events 原始事件汇总，时间统一为北京时间。${rows.length} 条日志中有 ${rows.filter(e=>!e.exp).length} 条未归入单个实验。优先采用 context.exp_id 或 exp_id，再识别标题起首的 EXP 编号。实验短标题可由本地配置提供。`)+
 line('版本与来源',`读取标准目录中的分版规格，按项目、实验号、修订号和源文件摘要核对存档材料。${db.stats.frozen} 版冻结摘要一致，${db.stats.pass} 版有匹配的最终 PASS 回执。没有运行验收工具。历史协议和计划独立收录。`)+
 line('阅读边界','已核验只表示原日志记载了核验。证据按引用次数统计，未逐条核实全部引用。图件和数值表由本地配置选取并核对源文件摘要。更正链、任务及后续事项均仅供回溯。')+
 line('使用说明','按 / 搜索，Esc 返回。已阅标记只在本页有效。页面不访问网络，不回写源项目。仅遮盖部分路径与本机标识。含未公开日志、图件和研究结论，请勿外传。')]

}
