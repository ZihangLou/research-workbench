import { readFileSync } from 'node:fs'
import type { buildSnapshot } from './core/project.ts'

const asset = (name:string) => readFileSync(new URL('./ui/'+name,import.meta.url),'utf8')
const escape = (s:string) => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
export const signature='<!doctype html>\n<!-- Research Workbench v1 -->'
export function exportHTML(data:ReturnType<typeof buildSnapshot>) {
  const {rows,stats}=data
  const parts:Record<string,string>={
    name:escape(data.project),
    subtitle:escape(data.subtitle || (stats.specs?'沿着实验版本和日志，核对研究问题、技术验收与证据。':'从最近记录接续工作，回看实验协议、研究决策与证据。')),
    first:rows.length?'首条日志 '+rows.at(-1)!.date:'暂无日志',
    last:rows.length?'最近 '+rows[0].date+' '+rows[0].clock:'离线阅读',
    scope:stats.specs?stats.specs+' 版规格 · '+stats.frozen+' 版冻结摘要一致':stats.legacy?stats.legacy+' 份历史文档':'日志索引',
    styles:['style','detail','responsive','workbench','layout'].map(x=>asset(x+'.css')).join('\n'),
    landscape:asset('landscape.svg'),
    data:JSON.stringify(data).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026'),
    code:['icons','app','views','results','details','dialog','action'].map(x=>asset(x+'.js')).join('\n;\n')
  }
  return asset('shell.html').replace('<!doctype html>',signature).replace(/%%(\w+)%%/g,(_,key)=>parts[key])
}
