function resetFilter(){Object.assign(state,{date:'',exp:'',status:'',logType:'全部',page:0,sort:'最新在前'})}
function redraw(focus,scroll=false){
 render();if(focus)Array.from(document.querySelectorAll('.page [data-do]')).find(x=>x.dataset.do===focus)?.focus({preventScroll:true});
 if(scroll&&dollar('#menu').getBoundingClientRect().top<0)dollar('#menu').scrollIntoView();
}
document.addEventListener('click',ev=>{
 const t=ev.target.closest('button[data-do]');if(!t)return;
 const action=t.dataset.do,[k,v,x]=action.split(':');
 switch(k){
 case 'nav':if(v==='log')resetFilter();state.view=v;redraw(action,true);break;
 case 'shortcut':case 'ungrouped':resetFilter();if(v)state.logType=v;else state.exp='@none';state.view='log';redraw('',true);break;
 case 'mode':case 'chart':state[k]=v;redraw(action);break;
 case 'kind':state.logType=v;state.page=0;redraw(action);break;
 case 'day':state.date=state.date===v?'':v;state.page=0;redraw(action,true);break;
 case 'reverse':state.sort=state.sort==='最新在前'?'最早在前':'最新在前';state.page=0;redraw(action);break;
 case 'page':state.page+=v==='next'?1:-1;redraw('',true);break;
 case 'reset':resetFilter();redraw('',true);break;
 case 'previous':case 'more':state.offset+=k==='more'?cols:-cols;redraw(action);break;
 case 'seen':if(state.read.has(v))state.read.delete(v);else state.read.add(v);redraw(action);break;
 case 'theme':theme(document.body.dataset.theme!=='dark');break;
 case 'switch':openPane(v,x,true);break;
 case 'revision':openPane('doc',v,true);break;
 case 'rotate':openPane('figure',(+stack.at(-1)[1]+Number(v)+figs.length)%figs.length,true);break;
 case 'zoom':t.textContent=dollar('.viewer').classList.toggle('zoomed')?'适应宽度':'放大查看';break;
 case 'close':closeAll();break;
 case 'back':back();break;
 case 'download':saveFile(project+'-内部简报.md',reportText(),'text/markdown');break;
 case 'csv':downloadTable(+v);break;
 default:openPane(k,v);
 }
});
document.addEventListener('change',ev=>{
 const key=ev.target.dataset.select;if(!key)return;
 state[key]=ev.target.value;state.page=0;render();dollar(`[data-select="${key}"]`).focus({preventScroll:true});
});
document.addEventListener('keydown',ev=>{
 if(ev.key==='/'&&!ev.ctrlKey&&!ev.metaKey&&!ev.altKey&&!pane.open){ev.preventDefault();openPane('search')}
 if(ev.key==='Enter'&&ev.target.id==='search-field'&&!ev.isComposing){ev.preventDefault();dollar('#matches button')?.click()}
});
document.addEventListener('input',ev=>{if(ev.target.id==='search-field'){state.query=ev.target.value;dollar('#matches').innerHTML=searchResults()}});
pane.addEventListener('cancel',ev=>{ev.preventDefault();back()});
pane.addEventListener('click',ev=>{if(ev.target===pane)closeAll()});
document.body.classList.add(structured?'structured':'historical');
if(db.warnings.length)dollar('#alerts').innerHTML=btn('about',icon('flag',16)+'有 '+db.warnings.length+' 项数据需复核，查看详情','warn');
theme(window.matchMedia('(prefers-color-scheme: dark)').matches);render();
