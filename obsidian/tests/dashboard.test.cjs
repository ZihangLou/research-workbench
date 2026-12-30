'use strict'
const assert = require('node:assert/strict')
const test = require('node:test')
const path = require('node:path')
const fs = require('node:fs')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const root = __dirname
const stub = {
  ItemView:class{}, Modal:class{}, Plugin:class{}, PluginSettingTab:class{}, Notice:class{},
  normalizePath:s=>s
}
function loadModule(file) {
  const full = path.resolve(__dirname,'..',file)
  const local = createRequire(full)
  const mod = {exports:{}}
  vm.runInNewContext(fs.readFileSync(full,'utf8'), {
    module:mod, require:name=>name==='obsidian'?stub:local(name), Buffer, URL, process, setTimeout, clearTimeout, console
  }, { filename:full })
  return mod.exports
}
async function start(raw) {
  const Host = loadModule('dist/research-workbench/main.js')
  const host = new Host()
  const views=[],commands=[],ribbon=[],notices=[]
  Object.assign(host, {
    app:{workspace:{on(){},onLayoutReady(){}},vault:{on(name,fn){host.rename=fn}}},
    manifest:{id:'research-workbench'},
    async loadData(){return raw},
    async saveData(data){await new Promise(r=>setImmediate(r)); notices.push(JSON.parse(JSON.stringify(data)))},
    registerView(id){views.push(id)}, registerEvent(){}, addCommand(c){commands.push(c.id)},
    addRibbonIcon(id){ribbon.push(id)},addSettingTab(tab){host.tab=tab}
  })
  await host.onload()
  return {host,views,commands,ribbon,notices}
}
test('one host registers five unique views, eight commands and one ribbon without setting up services', async()=>{
  const {host,views,commands,ribbon,notices}=await start(null)
  assert.equal(views.length,5)
  assert.ok(views.includes('rw-research-project-view') && views.includes('rw-research-workbench-view'))
  assert.equal(new Set(views).size,5)
  assert.equal(new Set(commands).size,8)
  assert.deepEqual(ribbon,['layout-dashboard'])
  assert.equal(host.settings.allowWorkspaceRestart,false)
  assert.equal(host.settings.researchWorkspaceUrl,'')
  assert.equal(host.settings.manuscriptLibraryDir,'')
  assert.equal(host.research.settings.projects.length,0)
  assert.equal(notices.length,0)
  host.onunload()
  assert.equal(host.research.disposed,true)
})
test('malformed directory settings leave a repair screen and are not silently overwritten', async()=>{
  const {host,notices}=await start({folders:{litDir:'../outside'}})
  assert.ok(host.folderError)
  assert.equal(host.settings.folders.litDir,'../outside')
  assert.ok(host.tab)
  assert.equal(notices.length,0)
  host.onunload()
})
test('ambiguous and remote paths never create duplicate project bindings',async()=>{
  const notes=['old/card.md','old/card.md','../x.md','https://example.com/x.md','']
  const projects=notes.map((notePath,i)=>({id:'project'+i,name:'Name',root,notePath,workspaceProjectId:'legacy'}))
  const {host}=await start({research:{projects,active:'project2'}})
  assert.equal(host.research.settings.active,'project2')
  assert.deepEqual(Array.from(host.research.settings.projects,p=>p.notePath),['old/card.md','','','',''])
  host.onunload()
})
test('renaming a bound folder while a settings save is queued preserves both updates',async()=>{
  const {host,notices}=await start({ddls:[1],research:{projects:[{id:'a',name:'Name',root,notePath:'old/sub/note.md'}]}})
  const updating=host.research.update({auto:false})
  host.rename({path:'changed'},'old')
  host.rename({path:'changed/sub/new.md'},'changed/sub/note.md')
  await updating
  await host.research.pendingSave
  const saved=notices.at(-1)
  assert.equal(saved.research.auto,false)
  assert.equal(saved.research.projects[0].notePath,'changed/sub/new.md')
  assert.deepEqual(saved.ddls,[1])
  host.onunload()
})
test('project-specific forms follow the original project note across a preset change',()=>{
  const base=loadModule('src/dashboard/base.cjs')
  base.applyFolders({projectsDir:'Other/Projects'})
  const items=[
    {path:'Archive/Fixture/Fixture.md',name:'Fixture.md',basename:'Fixture',parent:{path:'Archive/Fixture'},type:'project'},
    {path:'Archive/Fixture/实验/EXP-07.md',name:'EXP-07.md',basename:'EXP-07',type:'experiment'},
  ]
  const app={vault:{getMarkdownFiles:()=>items},metadataCache:{getFileCache:file=>({frontmatter:{type:file.type}})}}
  assert.equal(base.projectLocation(app,'Fixture'),'Archive/Fixture')
  assert.equal(base.getNextExpNumber(app,'Fixture'),'EXP-08')
  assert.equal(base.noteLink('expIndex','index'),'[[Other/Projects/实验索引|index]]')
  items.push({path:'Other/Fixture.md',name:'Fixture.md',basename:'Fixture',parent:{path:'Other'},type:'project'})
  assert.throws(()=>base.projectLocation(app,'Fixture'),/同名/)
  assert.throws(()=>base.projectLocation(app,'Unknown'),/未找到/)
})
test('workspace configuration only allows explicit HTTP endpoints with no embedded credentials',()=>{
  const {buildWorkspaceUrl}=loadModule('src/dashboard/base.cjs')
  for(const input of ['','file:///tmp','javascript:alert(1)','https://example@example.invalid'])assert.equal(buildWorkspaceUrl(input),'')
  assert.equal(buildWorkspaceUrl('https://example.invalid','a b'),'https://example.invalid/#project_id=a%20b&view=overview')
})
