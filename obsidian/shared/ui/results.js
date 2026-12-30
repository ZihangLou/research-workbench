const fmt = n=>n==null?'—':n.toLocaleString('zh-CN',{maximumFractionDigits:2})
function chartPanel(small){
 const c=charts[+state.chart]
 if(!c){
  const totals=Object.entries(typeName).map(([k,title])=>[title,rows.filter(e=>e.type===k).length]).filter(x=>x[1])
  return `<section class="panel surface realchart">${headline('chart','日志类型分布',go('nav:log','查看记录'))}<div class="marks">${totals.map(([name,n])=>btn('shortcut:'+name,`<span>${name}</span><span class="scale"><i style="width:${100*n/rows.length}%;background:var(--g2)"></i></span><strong>${n}</strong><small>${fmt(100*n/rows.length)}%</small>`,'measure')).join('')||noItems('暂无记录')}</div><p class="fine">按日志原始类型计数。当前未加载数值结果表。</p></section>`
 }
 const choice=choose(charts.map((x,i)=>[String(i),x.label]),state.chart,'chart','选择结果口径')
 const extent=c.rows.flatMap(r=>[r.lo,r.value,r.hi]).filter(Number.isFinite)
 const min=Math.min(...extent,0),top=Math.max(...extent,0),max=c.unit==='%'&&min>=0&&top<=100?100:top
 const pct=v=>100*(v-min)/((max-min)||1)
 const plot=c.rows.map((r,i)=>{
  const x=pct(r.value),zero=pct(0)
  const ci=r.lo!=null&&r.hi!=null?`<i class="whisker" style="left:${pct(r.lo)}%;width:${pct(r.hi)-pct(r.lo)}%"></i>`:''
  const color=r.value<0?'#d58757':['#4687b6','#55a49b','#77a3c7','#94b9b5','#7598bf'][i%5]
  const tip=r.name+'　'+fmt(r.value)+c.unit+(ci?'　['+fmt(r.lo)+', '+fmt(r.hi)+']':'')+'　'+r.n
  return btn('table:'+state.chart,`<span>${html(r.name)}</span><span class="scale"><i style="left:${Math.min(zero,x)}%;width:${Math.abs(x-zero)}%;background:${color}"></i>${ci}</span><strong>${fmt(r.value)}${html(c.unit)}</strong><small>${html(r.n)}</small>`,'measure',`title="${html(tip)}"`)
 }).join('')
 return `<section class="panel surface realchart">${headline('chart',small?'结果摘录':'结果对照',`<div class="filters">${choice}</div>`)}<strong class="plot-title">${html(c.title)}</strong><div class="fine">${html(c.subtitle)}</div><div class="marks ${min<0?'signed':''}" style="--zero:${pct(0)}%">${plot}</div><p class="hint">${html(c.note)}</p><div class="panel-bottom">${go('table:'+state.chart,'查看数据表')}${go(small?'nav:result':'entry:'+c.id,small?'全部结果与图件':'查看来源日志')}</div></section>`
}
function tableData(i){
 const c=charts[i],interval=c.rows.some(r=>r.lo!=null)
 const head=['项目','数值（'+c.unit+'）','样本范围',...(interval?['下限','上限']:[])]
 const data=c.rows.map(r=>[r.name,r.value,r.n,...(interval?[r.lo??'',r.hi??'']:[])])
 return {c,head,data}
}
function downloadTable(i){
 const {c,head,data}=tableData(i)
 function quote(v){
  const value=typeof v==='string'&&/^(?:[\t\r\n]|\s*[=+@-])/.test(v)?"'"+v:String(v)
  return '"'+value.replaceAll('"','""')+'"'
 }
 const csv=[head.concat('结果口径','说明','来源','日志 ID'),...data.map(row=>row.concat(c.label+' · '+c.subtitle,c.note,c.source,c.id))].map(row=>row.map(quote).join(',')).join('\r\n')
 saveFile(c.exp+'-摘录-'+(i+1)+'.csv',csv,'text/csv')
}
function tableDetail(i){
 const {c,head,data}=tableData(i)
 return [c.label,c.title,`<div class="download-row">${btn('csv:'+i,icon('export',16)+'下载摘录 .csv','primary')}${go('entry:'+c.id,'查看来源日志')}</div><p class="hint">${html(c.subtitle)}</p><div class="tablewrap"><table><thead><tr>${head.map(h=>`<th>${html(h)}</th>`).join('')}</tr></thead><tbody>${data.map(row=>`<tr>${row.map(v=>`<td title="${html(v)}">${typeof v==='number'?fmt(v):html(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${line('统计口径',c.note)}<p class="path">${html(c.source)}</p><p class="fine">已核对配置中的源文件 SHA-256。显示值保留至多两位小数，下载表保留读取的数值。</p>`]
}
function resultsPage(){
 const c=charts[+state.chart]
 const events=c?[byId[c.id],...rows.filter(e=>e.type==='result'&&e.id!==c.id&&e.exp===c.exp)].slice(0,4):rows.filter(e=>e.type==='result').slice(0,5)
 const gallery=figs.map((f,i)=>btn('figure:'+i,`<span class="preview"><img loading="lazy" src="${f.src}" alt="${html(f.title)}"></span><span class="row-label">${pill(f.exp,'blue')}<strong>${html(f.title)}</strong></span>`,'fig')).join('')
 return `<div class="columns">${chartPanel(false)}<section class="panel surface activity">${headline('history',c?'来源与相关结果':'近期结果',go('nav:log'))}<div class="events compact">${events.map(e=>historyRow(e,true)).join('')||noItems('暂无结果类日志')}</div></section>${gallery?`<section class="panel surface gallery">${headline('layers',`研究图件 <em>${figs.length}</em>`)}<div class="figure-grid">${gallery}</div></section>`:''}</div>`
}
function figureDetail(i){
 const f=figs[i];
 return [f.exp+'  /  图件 '+(+i+1)+' / '+figs.length,f.title,`<div class="download-row">${btn('rotate:-1',icon('back',15)+'上一张','outline')}${btn('zoom','放大查看','outline')}${btn('rotate:1','下一张'+icon('right',15),'outline')}</div><div class="viewer"><img src="${f.src}" alt="${html(f.title)}"></div><p class="hint">${html(f.desc)}</p><p class="path">${html(f.file)}</p>${go('exp:'+f.exp,'返回实验记录')}`];
}

