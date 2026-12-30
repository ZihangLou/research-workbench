'use strict'

function createPool(connect,startSession){
 const entries=new Map()
 let disposed=false

 function send(member,message){
  queueMicrotask(()=>{
   if(member.active)member.notify(message)
  })
 }

 function deliver(member,message){
  if(message.type==='snapshot'&&member.kind==='detail'){
   if(!message.html&&!member.hasHTML)return
   if(message.html)member.hasHTML=true
  }
  if(message.type==='problem'){
   message={...message,retained:member.kind==='detail'?member.hasHTML:member.hasSummary}
  }
  if(message.type==='snapshot')member.hasSummary=true
  send(member,message)
 }

 function receive(entry,message){
  if(entry.closed)return
  if(message.type==='snapshot'){
   entry.problem=null
   entry.snapshot={...message,html:null}
   const markup=message.html||(entry.html?.digest===message.digest?entry.html.html:null)
   entry.html=entry.details&&markup?{...message,html:markup}:null
  }
  if(message.type==='problem')entry.problem=message
  if(message.type==='limited')entry.limited=message
  for(const member of entry.members){
   const view=message.type==='snapshot'&&member.kind==='home'?entry.snapshot:message
   deliver(member,view)
  }
 }

 function closeEntry(entry){
  entry.closed=true
  for(const member of entry.members)member.active=false
  entry.members.clear()
  entry.html=null
  entry.snapshot=null
  entries.delete(entry.key)
  entry.session?.close()
 }

 function subscribe(project,kind,notify){
  if(disposed)throw Error('Project session pool is closed')
  if(kind!=='home'&&kind!=='detail')throw Error('Unknown project subscription')
  const {id,root,profilePath,auto}=project
  const key=JSON.stringify([id,root,profilePath||'',auto!==false])
  const existing=entries.get(key)
  const entry=existing||{key,members:new Set(),details:0,snapshot:null,html:null,
   problem:null,limited:null,closed:false}
  const member={kind,notify,active:true,hasHTML:false,hasSummary:false}
  entry.members.add(member)
  if(kind==='detail')entry.details++
  try{
   if(existing){
    if(entry.limited)deliver(member,entry.limited)
    const current=kind==='home'?entry.snapshot:entry.html
    if(current)deliver(member,current)
    if(entry.problem)deliver(member,entry.problem)
    if(kind==='detail'&&entry.details===1)entry.session.refresh('detail-mode')
   }else{
    entries.set(key,entry)
    entry.session=connect(startSession,{...project,includeHTML:kind==='detail'},
     message=>receive(entry,message))
   }
  }catch(error){
   member.active=false
   entry.members.delete(member)
   if(kind==='detail')entry.details--
   if(!existing)closeEntry(entry)
   throw error
  }
  return {
   channel:entry.session.channel,
   refresh(reason){
    if(member.active)entry.session.refresh(reason)
   },
   close(){
    if(!member.active)return
    member.active=false
    entry.members.delete(member)
    if(kind==='detail')entry.details--
    if(!entry.members.size)closeEntry(entry)
    else if(kind==='detail'&&!entry.details){
     entry.html=null
     entry.session.refresh('summary-mode')
    }
   },
  }
 }

 return {
  subscribe,
  refreshAll(reason){
   for(const entry of entries.values())entry.session.refresh(reason)
  },
  dispose(){
   disposed=true
   for(const entry of entries.values())closeEntry(entry)
  },
 }
}

module.exports={createPool}
