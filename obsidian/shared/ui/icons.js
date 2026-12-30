const paths={
 work:'M3 4h7v7H3z M14 4h7v4h-7z M3 15h7v5H3z M14 12h7v8h-7z',
 search:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0z M15 15l6 6',
 moon:'M21 14A9 9 0 0 1 10 3a9.3 9.3 0 1 0 11 11z',
 sun:'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0z M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
 export:'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
 calendar:'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2zM3 10h18M7 3v4m10-4v4M7 14h2m3 0h1m-6 3h2',
 clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 7v5l3 2',
 layers:'M2 8l10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5',
 flask:'M9 3h6M10 3v7L4.2 19A1.3 1.3 0 0 0 5.5 21h13a1.3 1.3 0 0 0 1.3-2L14 10V3M7 15h10',
 history:'M3 4v6h6M3 10a9 9 0 1 1 1.5 7M12 7v5l3 2',
 chart:'M3 3v17h18M8 15v-4m5 4V5m5 10V8',
 line:'M3 3v17h18M6 14l5-6 4 3 6-7',
 checklist:'M9 5H6q-2 0-2 2v12q0 2 2 2h12q2 0 2-2V7q0-2-2-2h-3M9 3h6v4H9zM8 14l3 3 5-6',
 check:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM8 12l3 3 5-6',
 tick:'M5 12l5 5L20 7',
 loader:'M12 3a9 9 0 1 1-9 9m.6-3.2.5-1m2-2.4.6-.4m2.3-1.5.4-.1M12 7v5l3 2',
 pause:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM10 9v6m4-6v6',
 database:'M20 6a8 3 0 1 1-16 0 8 3 0 0 1 16 0zM4 6v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0',
 info:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 11v5m0-9v.3',
 chev:'M9 5l7 7-7 7',back:'M10 5l-7 7 7 7M3 12h18',right:'M14 5l7 7-7 7M3 12h18',
 close:'M5 5l14 14M19 5 5 19',list:'M8 6h13M8 12h13M8 18h13M3 6h.4M3 12h.4M3 18h.4',
 gantt:'M3 3v18M7 6h7m-4 6h9m-5 6h7',
 doc:'M6 3h8l5 5v13H5V3zM14 3v6h5M9 13h6m-6 4h5',
 folder:'M3 5h7l2 3h9v12H3zM3 11h18',
 book:'M12 6c-3-2-6-2-10-1v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1v14',
 sort:'M6 3v18m-4-4 4 4 4-4M18 21V3m-4 4 4-4 4 4',
 flag:'M5 21V4m0 1c6-5 8 4 15-1v10c-7 5-9-4-15 1',
 table:'M3 4h18v16H3zM3 9h18M3 14h18M10 9v11'
};
function icon(name,size=18){return `<svg aria-hidden="true" class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`}
document.querySelectorAll('[data-i]').forEach(n=>n.innerHTML=icon(n.dataset.i,n.className==='logo'?21:16));
function btn(action,body,cls='',attr=''){return `<button type="button" data-do="${html(action)}" class="${cls}" ${attr}>${body}</button>`}
const pill=(label,tone='slate',extra='')=>`<span class="pill ${tone}">${extra}${label}</span>`;

const go=(action,label='查看全部')=>btn(action,label+icon('chev',14),'go');
const headline=(name,title,action='')=>`<div class="panel-title"><h2>${icon(name,20)}${title}</h2>${action}</div>`;
const group=(arr,key,val)=>`<div class="group">${arr.map(v=>btn(`${key}:${v}`,v,'',`aria-pressed="${val===v}"`)).join('')}</div>`;
const noItems=(text,action='',title='清除筛选')=>`<div class="empty">${icon('folder',28)}<span>${text}</span>${action?btn(action,title,'go'):''}</div>`;
