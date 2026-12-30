function paintPane(){
 const [type,arg]=stack.at(-1);
 const [sub,title,body]=getPane(type,arg);
 pane.className=type==='search'?'finder':['doc','report','figure','table'].includes(type)?'report '+type:'';
 pane.innerHTML=`<div class="pane-shell"><div class="pane-cap">${stack.length>1?btn('back',icon('back'),'iconbtn','aria-label="上一级"'):''}<span>${html(sub)}</span>${btn('close',icon('close',20),'iconbtn','aria-label="关闭"')}</div><div class="pane-body"><h2 id="pane-title">${html(title)}</h2>${body}</div></div>`;
 if(!pane.open)pane.showModal();
 if(type==='search')dollar('#search-field').focus();
 else pane.querySelector('[data-do="close"]').focus({preventScroll:true});
}
function openPane(type,arg,swap=false){
 if(type==='search'&&!swap)state.query='';
 if(swap)stack.pop();
 if(!swap&&stack.length)stack.at(-1)[2]=pane.querySelector('.pane-body')?.scrollTop||0;
 stack.push([type,arg,0]);paintPane();
}
function closeAll(){stack.length=0;pane.close()}
function back(){
 if(stack.length<2){closeAll();return}
 stack.pop();paintPane();pane.querySelector('.pane-body').scrollTop=stack.at(-1)[2];
}
function saveFile(filename,text,type){
 const a=document.createElement('a');
 a.href=URL.createObjectURL(new Blob(['\uFEFF',text],{type:type+';charset=utf-8'}));
 a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),4000);
}
function theme(dark){
 document.body.dataset.theme=dark?'dark':'light';
 const ctrl=dollar('[data-do="theme"]');
 ctrl.innerHTML=icon(dark?'sun':'moon',19);
 ctrl.title=dark?'切换浅色模式':'切换深色模式';ctrl.setAttribute('aria-label',ctrl.title);
}
