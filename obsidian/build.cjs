'use strict'
const fs=require('node:fs'),path=require('node:path')
const {stripTypeScriptTypes}=require('node:module')
const {Script}=require('node:vm')
const get=file=>fs.readFileSync(path.join(__dirname,file),'utf8').replace(/^\uFEFF/,'')
const put=(file,content)=>fs.writeFileSync(path.join(__dirname,file),content,'utf8')
fs.mkdirSync(path.join(__dirname,'output'),{recursive:true})
// Only the small named-import/export subset used by the bundled snapshot core is supported.
function compiled(file,adjust=s=>s){
 const exported=[]
 const text=adjust(stripTypeScriptTypes(get(file)))
 const js=text.replace(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"];?/g,(_,names,from)=>{
  if(!from.startsWith('node:')&&!/^\.\/[a-z]+\.ts$/.test(from))throw Error('Unexpected module '+from)
  const expr=from.startsWith('node:')?`require('${from}')`:`modules.${path.basename(from,'.ts')}`
  return `const {${names}}=${expr};`
 }).replace(/\bexport\s+(const|function)\s+(\w+)/g,(_,kind,name)=>{exported.push(name);return kind+' '+name})
 if(!exported.length || /import\.meta|\bexport (const|function)/.test(js))throw Error('Unsupported source layout in '+file)
 return `(()=>{\n${js}\nreturn {${exported.join(',')}}\n})()`
}
const assets=Object.fromEntries(['action.js','app.js','detail.css','details.js','dialog.js','icons.js','landscape.svg','layout.css','responsive.css','results.js','shell.html','style.css','views.js','workbench.css'].map(file=>[file,get('shared/ui/'+file)]))
assets['layout.css']+='\n'+get('src/frame.css')
assets['action.js']+=';\n'+get('src/frame.js')
assets['shell.html']=assets['shell.html'].replace('%%code%%','const FRAME_CHANNEL="__RW_CHANNEL__";\n%%code%%')
const html=compiled('shared/export.ts',text=>text
 .replace(/^const asset = .*$/m,'const asset=name=>assets[name]')
 .replace(/^import\s+\{ readFileSync \}.*$/m,''))
const core=['reader','media','specs','project'].map(m=>`modules.${m}=${compiled('shared/core/'+m+'.ts')};`).join('\n')
const wrap=(file)=>`(()=>{const module={exports:{}};\n${get(file)}\nreturn module.exports})()`
const engine=`(()=>{
const modules={};
${core}
const assets=${JSON.stringify(assets)};
const {exportHTML}=${html};
const {watchProject}=${wrap('src/watch.cjs')};
return function start(options,notify){
${get('src/background.cjs')}
}
})()`
put('output/engine.cjs','module.exports='+engine)


// Bundle a fixed list of CommonJS modules. Each module has a local require with
// relative resolution only inside this list. No runtime source generation.
const sources=['brand','connector','config','paths','client','pool','plugin','home',
 'dashboard/base','dashboard/collections','dashboard/modals','dashboard/dashboard',
 'dashboard/gallery','dashboard/manuscripts','dashboard/workspace','dashboard/folders',
 'dashboard/settings','dashboard/host']
function build({destDir=path.join(__dirname,'dist'),manifest=JSON.parse(get('manifest.json')),overrides={}}={}){
 if(!/^[a-z][a-z0-9-]+$/.test(manifest.id))throw Error('Invalid plugin ID')
 const dest=path.join(destDir,manifest.id)
 fs.mkdirSync(dest,{recursive:true})
 const files=sources.map(name=>{
  const value=Object.hasOwn(overrides,name)?overrides[name]:get('src/'+name+'.cjs')
  return `${JSON.stringify(name+'.cjs')}:function(module,exports,require){\n${value}\n}`
 })
 const host=`/*! \n${get('../LICENSE').trim()}\n*/\n'use strict';
module.exports = (function (nativeRequire) {
 const resolve = nativeRequire('node:path').posix;
 const table = {
 'engine.cjs':function(module){module.exports=${engine}},
 ${files.join(',\n')}
 };
 const cache = new Map();
 function load(key) {
  if(cache.has(key))return cache.get(key).exports;
  if(!Object.prototype.hasOwnProperty.call(table,key))throw Error('Unknown module '+key);
  const mod={exports:{}};
  cache.set(key,mod);
  const local=name=>name.startsWith('.')?load(resolve.join(resolve.dirname(key),name)):nativeRequire(name);
  table[key](mod,mod.exports,local);
  return mod.exports;
 }
 return load('dashboard/host.cjs');
})(require);
`
 new Script(host)
 const banner=Buffer.from(assets['landscape.svg']).toString('base64')
 const css=['src/dashboard/board.css','src/detail.css','styles.css'].map(get).join('\n')+
  '\n.rw-wb .rw-fallback-landscape{background-image:url("data:image/svg+xml;base64,'+banner+'")}\n'
 fs.writeFileSync(path.join(dest,'main.js'),host)
 fs.writeFileSync(path.join(dest,'manifest.json'),JSON.stringify(manifest,null,2)+'\n')
 fs.writeFileSync(path.join(dest,'styles.css'),css)
 console.log(`${manifest.id} v${manifest.version} · ${Buffer.byteLength(host)} bytes`)
}
if(require.main===module)build()
module.exports=build

