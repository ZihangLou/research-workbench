const db=JSON.parse(document.getElementById('snapshot').textContent);
const {charts,project,rows,docs,figs}=db, dollar=s=>document.querySelector(s),pane=dollar('#pane'),stack=[];
const html=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number=x=>Number(x).toLocaleString('en-US');

const typeName={result:'结果',task:'任务',note:'笔记',decision:'决策',attempt:'尝试',correction:'更正'};
const tone={result:'green',task:'violet',note:'slate',decision:'blue',attempt:'rust',correction:'gold'};
const statuses={verified:'已核验',reported:'已报告',unresolved:'当时未解决',proposal:'提议'};

const structured=db.stats.specs>0;
const byId=Object.fromEntries(rows.map(r=>[r.id,r]));
const currentTasks=db.currentTasks.map(id=>byId[id]);
const hasTasks=!!currentTasks.length;
const steps=rows.filter(e=>!e.excluded && e.next_step);
const related=id=>db.links.filter(l=>l.from===id || l.to===id);
docs.forEach((d,i)=>d.i=i);
const exps=Object.entries(db.labels).map(([id,name])=>({
 id,name,entries:rows.filter(r=>r.exp===id),
 versions:docs.filter(d=>d.exp===id).sort((a,b)=>(b.rev||0)-(a.rev||0))
})).sort((a,b)=>(b.entries[0]?.stamp||'').localeCompare(a.entries[0]?.stamp||'')||b.id.localeCompare(a.id,undefined,{numeric:true}));
const getExp=id=>exps.find(x=>x.id===id);
const days=[...new Set(rows.map(r=>r.date))].reverse();
const sections=[['home','总览','work'],['exp','实验索引','flask'],['log','研究历程','history'],['result','结果与图件','chart'],['docs',structured?'实验规格':'协议与计划','book'],['follow',hasTasks?'任务与追溯':'续接线索','checklist']];
const summaryMode=structured?'版本与验收':'协议索引';
const state={view:'home',mode:structured||!rows.length?summaryMode:'活动分布',offset:0,logType:'全部',date:'',exp:'',status:'',sort:'最新在前',page:0,query:'',chart:'0',read:new Set()};
const cols=structured?9:6;
function linkTo(e,text){return go('entry:'+e.id,text)}
function choose(data,value,key,label){return `<select data-select="${key}" aria-label="${label}">${data.map(([v,title])=>`<option value="${html(v)}" ${v===value?'selected':''}>${html(title)}</option>`).join('')}</select>`}
function rlink(e){return e.exp?btn('exp:'+e.exp,e.exp,'link'):'课题日志'}
function kb(s,n=64){return html(s.length>n?s.slice(0,n)+'…':s)}
function statusTone(q){return /^PASS/.test(q)?'green':/FAIL/.test(q)?'rust':'gold'}
const nav=()=>sections.map(([k,t,ic])=>btn('nav:'+k,icon(ic,17)+t,'nav-item',state.view===k?'aria-current="page"':'')).join('');
function indicators(){
 const sets=[['实验编号',exps.length,'flask','gold','nav:exp'],[structured?'实验规格':'历史文档',structured?db.stats.specs:docs.length,'book','green','nav:docs'],['日志条目',rows.length,'history','blue','nav:log'],['研究决策',rows.filter(e=>e.type==='decision').length,'flag','violet','shortcut:决策'],['证据引用',rows.reduce((s,e)=>s+e.evidence.length,0),'layers','rust','evidence']];
 return `<section class="kpis" aria-label="快照统计">${sets.map(([name,n,i,t,a])=>btn(a,`<span class="tile ${t}">${icon(i,22)}</span><span class="ktext"><span>${name}</span><strong>${n}</strong></span>${icon('chev',14)}`,'kpi surface')).join('')}</section>`;
}

