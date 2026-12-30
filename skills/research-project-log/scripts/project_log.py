#!/usr/bin/env python3
"""Local append-only research journal. Python 3.9+, standard library only."""
import argparse
import datetime as dt
import hashlib
import html
import json
import os
from pathlib import Path
import re
import stat
import sys
import uuid
from contextlib import contextmanager

TYPES = {'result', 'decision', 'attempt', 'correction', 'task', 'note'}
STATUSES = {'proposal', 'reported', 'verified', 'unresolved'}
ID_RE = re.compile(r'^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$')
TIMESTAMP_RE = re.compile(
    r'(?P<whole>[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})'
    r'(?:\.(?P<fraction>[0-9]{1,6}))?(?P<offset>Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])'
)

def require(ok, message):
    if not ok:
        raise ValueError(message)

def stamp(s):
    require(isinstance(s, str), 'timestamp must be a string')
    match = TIMESTAMP_RE.fullmatch(s)
    if match and match['fraction']:
        # Python 3.9 expects three or six fractional digits.
        s = match['whole'] + '.' + match['fraction'].ljust(6, '0') + match['offset']
    value = dt.datetime.fromisoformat(s.replace('Z', '+00:00'))
    require(value.tzinfo is not None, 'timestamp requires a timezone offset')
    return value

def validate_event(e, existing):
    require(isinstance(e, dict), 'event must be an object')
    allowed = {'id','timestamp','type','status','title','summary','question','rationale','evidence',
               'context','next_step','corrects','verification','decision_source','task'}
    require(not set(e) - allowed, 'unknown event fields: ' + ', '.join(set(e)-allowed))
    require(isinstance(e.get('id'), str) and ID_RE.fullmatch(e['id']), 'invalid event id')
    stamp(e.get('timestamp'))
    require(e.get('type') in TYPES, 'invalid event type')
    require(e.get('status') in STATUSES, 'invalid evidence status')
    for key in ['title','summary']:
        require(isinstance(e.get(key), str) and bool(e[key].strip()), key + ' is required')
    for key in ['question','rationale','next_step','verification','decision_source']:
        require(key not in e or isinstance(e[key], str), key + ' must be text')
    ev = e.get('evidence', [])
    require(isinstance(ev, list), 'evidence must be a list')
    for item in ev:
        require(isinstance(item, dict), 'evidence items must be objects')
        require(not set(item)-{'environment','locator','detail','revision','commit','sha256','checked_at'}, 'unknown evidence field')
        require(isinstance(item.get('locator'), str) and item['locator'].strip(), 'evidence locator required')
        require(all(isinstance(v, str) for v in item.values()), 'evidence values must be text')
        if 'sha256' in item:
            require(re.fullmatch('[0-9a-fA-F]{64}', item['sha256']), 'invalid SHA256')
        if 'checked_at' in item:
            stamp(item['checked_at'])
    if e['status'] == 'verified':
        require(ev and e.get('verification', '').strip(), 'verified entries need evidence and verification scope')
    if e['type'] == 'result':
        require(ev, 'result needs an evidence locator; use a proposal note if no result exists')
    if e['type'] == 'decision':
        require(e.get('decision_source', '').strip(), 'decision_source required (user or proposal source)')
    if e['type'] == 'correction':
        require(e.get('corrects') in existing, 'correction target must already exist')
    else:
        require('corrects' not in e, 'only corrections may set corrects')
    if 'context' in e:
        require(isinstance(e['context'], dict) and all(isinstance(k,str) and isinstance(v,str) for k,v in e['context'].items()), 'context is a text-to-text object')
    if 'task' in e:
        t = e['task']
        require(e['type'] == 'task' and isinstance(t,dict), 'task object only allowed on task events')
        require(set(t) <= {'key','state','start','end'}, 'unknown task field')
        require(isinstance(t.get('key'),str) and ID_RE.fullmatch(t['key']), 'task key required')
        require(t.get('state') in {'planned','active','blocked','done','cancelled'}, 'invalid task state')
        for k in ('start','end'):
            if k in t:
                dt.date.fromisoformat(t[k])
        if 'start' in t and 'end' in t:
            require(t['start'] <= t['end'], 'task end precedes start')
    elif e['type'] == 'task':
        raise ValueError('task event needs task object')

def checked_path(path, *, directory):
    info = path.lstat()
    linked = stat.S_ISLNK(info.st_mode) or (
        getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )
    require(not linked, f'linked journal path is not supported: {path.name}')
    kind = stat.S_ISDIR if directory else stat.S_ISREG
    require(kind(info.st_mode), f'unexpected journal path type: {path.name}')

def read_config(root):
    checked_path(root, directory=True)
    config = root/'project.json'
    checked_path(config, directory=False)
    c = json.loads(config.read_text(encoding='utf-8'))
    require(isinstance(c, dict) and c.get('schema_version') == 1, 'unsupported schema version')
    require(isinstance(c.get('project'), str) and c['project'].strip(), 'project name required')
    return c

def load_events(root):
    read_config(root)
    events = []
    ids = set()
    events_dir = root/'events'
    checked_path(events_dir, directory=True)
    # Recorded ordering is explicit, not filename or inferred occurrence time.
    for p in events_dir.glob('*.json'):
        checked_path(p, directory=False)
        e = json.loads(p.read_text(encoding='utf-8'))
        require(isinstance(e, dict) and e.get('id') == p.stem, 'event filename/id mismatch')
        require(e['id'] not in ids, 'duplicate event id')
        ids.add(e['id'])
        events.append(e)
    for e in events:
        validate_event(e, ids - {e['id']})
    # Disallow correction cycles even after external/manual journal changes.
    links = {e['id']:e['corrects'] for e in events if 'corrects' in e}
    for key in links:
        seen = set()
        while key in links:
            require(key not in seen, 'correction cycle detected')
            seen.add(key)
            key = links[key]
    return sorted(events, key=lambda e:(stamp(e['timestamp']),e['id']))

@contextmanager
def locked(root):
    p = root/'.write.lock'
    fd = os.open(p, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    try:
        os.write(fd, str(os.getpid()).encode())
        os.close(fd)
        yield
    finally:
        p.unlink()

def initialize(root, project, project_id=None):
    require(project.strip(), 'project name required')
    config = {'schema_version': 1, 'project': project}
    if project_id is not None:
        require(project_id and project_id == project_id.strip() and project_id.isprintable(),
                'project id must be nonempty printable text without surrounding whitespace')
        config['project_id'] = project_id
    # Refuse existing directories rather than adopt/overwrite an unrelated journal.
    root.mkdir(parents=True, exist_ok=False)
    (root/'events').mkdir()
    (root/'project.json').write_text(json.dumps(config, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')

def event_head(events):
    canonical = json.dumps(
        sorted(events, key=lambda e: e['id']),
        ensure_ascii=False,
        sort_keys=True,
        separators=(',', ':'),
    )
    return hashlib.sha256(canonical.encode('utf-8')).hexdigest()

def append(root, event, expect_head=None):
    require(isinstance(event, dict), 'event must be an object')
    if expect_head is not None:
        require(re.fullmatch('[0-9a-fA-F]{64}', expect_head), 'expected head must be a SHA-256 digest')
    read_config(root)
    with locked(root):
        config = read_config(root)
        events = load_events(root)
        if expect_head is not None:
            require(event_head(events) == expect_head.lower(), 'journal head changed')
        e = dict(event)
        if 'timestamp' in e:
            require(isinstance(e['timestamp'], str) and TIMESTAMP_RE.fullmatch(e['timestamp']),
                    'timestamp must be YYYY-MM-DDTHH:MM:SS[.ffffff]Z or use a ±HH:MM offset')
        e.setdefault('id', uuid.uuid4().hex)
        e.setdefault('timestamp', dt.datetime.now(dt.timezone.utc).isoformat())
        validate_event(e, {x['id'] for x in events})
        context_project = e.get('context', {}).get('project_id')
        if 'project_id' in config and context_project is not None:
            require(context_project == config['project_id'], 'event context.project_id disagrees with the journal')
        target = root/'events'/(e['id']+'.json')
        # Exclusive create prevents replacing history. Lock serializes local writers.
        with target.open('x', encoding='utf-8') as f:
            json.dump(e, f, ensure_ascii=False, indent=2)
            f.write('\n')
        return e['id']

def esc(x):
    return html.escape(str(x), quote=True)

def render(root):
    c = read_config(root)
    with locked(root):
        events = load_events(root)
        corrections = {}
        for e in events:
            if 'corrects' in e:
                corrections.setdefault(e['corrects'], []).append(e['id'])
        tasks = {}
        for e in events:
            if e['type'] == 'task' and e['id'] not in corrections:
                tasks[e['task']['key']] = e
        cards = []
        for e in reversed(events):
            warning = ''
            if e['id'] in corrections:
                warning = '<p class="warn">后续更正：' + ', '.join('<a href="#'+esc(i)+'">'+esc(i)+'</a>' for i in corrections[e['id']]) + '</p>'
            if 'corrects' in e:
                warning += '<p>更正记录：<a href="#'+esc(e['corrects'])+'">'+esc(e['corrects'])+'</a></p>'
            details = ''.join('<p><b>'+esc(k)+'</b> '+esc(e[k])+'</p>' for k in ('question','rationale','verification','decision_source','next_step') if e.get(k))
            if e.get('context'):
                details += '<dl>'+''.join('<dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd>' for k,v in e['context'].items())+'</dl>'
            evidence = ''.join('<li><code>'+esc(json.dumps(v,ensure_ascii=False))+'</code></li>' for v in e.get('evidence',[]))
            if 'task' in e:
                details += '<p>任务状态：'+esc(e['task']['key'])+' / '+esc(e['task']['state'])+'</p>'
            cards.append('<article id="'+esc(e['id'])+'" data-type="'+esc(e['type'])+'"><small>'+esc(e['timestamp'])+' · '+esc(e['type'])+' · '+esc(e['status'])+'</small><h2>'+esc(e['title'])+'</h2>'+warning+'<p class="summary">'+esc(e['summary'])+'</p><details><summary>证据与上下文</summary>'+details+'<ul>'+evidence+'</ul><p>ID: '+esc(e['id'])+'</p></details></article>')
        dated = [e for e in tasks.values() if 'start' in e['task'] and 'end' in e['task']]
        bars = ''
        if dated:
            begin = min(dt.date.fromisoformat(e['task']['start']) for e in dated)
            end = max(dt.date.fromisoformat(e['task']['end']) for e in dated)
            span = max((end-begin).days+1,1)
            for e in dated:
                t=e['task']; offset=(dt.date.fromisoformat(t['start'])-begin).days/span*100
                width=((dt.date.fromisoformat(t['end'])-dt.date.fromisoformat(t['start'])).days+1)/span*100
                bars += '<p>'+esc(e['title'])+' · '+esc(t['state'])+' · '+esc(t['start'])+' → '+esc(t['end'])+'</p><div class="track"><div class="bar" style="margin-left:%.3f%%;width:%.3f%%"></div></div>'%(offset,width)
        page = '''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>科研项目日志</title>
<style>body{font:16px/1.65 system-ui,sans-serif;max-width:1050px;margin:30px auto;padding:0 20px;background:#f4f6f9;color:#20304a}header,article,section{background:white;border:1px solid #dce2ec;border-radius:12px;padding:18px;margin:14px 0}h1{margin:0}h2{font-size:20px}small{color:#607089}input,select{padding:10px;margin:6px;border:1px solid #9baac0;border-radius:6px}.warn{color:#9b4300;background:#fff2df;padding:8px}code{overflow-wrap:anywhere}p.summary{white-space:pre-wrap}.track{background:#e5eaf2;height:12px;border-radius:5px}.bar{background:#477ad4;height:12px;border-radius:5px}dd{margin-bottom:8px}a{color:#225db0}</style>
<header><h1>'''+esc(c['project'])+'''</h1><p>本地派生视图 · 记录状态不等于科学结论或正式版本授权</p><input id="query" placeholder="搜索结果、版本、路径"><select id="type"><option value="">全部类型</option>'''+''.join('<option>'+v+'</option>' for v in sorted(TYPES))+'''</select><span id="count"></span></header>
<section><h2>任务日期视图</h2><p>仅显示明确填写的起止日期，不推断工作耗时；状态为该任务最近未被更正的记录。</p>'''+(bars or '<p>暂无具有起止日期的任务。</p>')+'''</section>'''+''.join(cards)+'''
<script>const q=document.getElementById('query'),t=document.getElementById('type');function filter(){let n=0;document.querySelectorAll('article').forEach(a=>{let ok=(!t.value||a.dataset.type===t.value)&&a.textContent.toLowerCase().includes(q.value.toLowerCase());a.hidden=!ok;if(ok)n++;});document.getElementById('count').textContent=n+' 条';}q.addEventListener('input',filter);t.addEventListener('change',filter);filter();</script></html>'''
        brief = ['# '+c['project']+' — 续接摘要', '', '自动整理的索引，不代替原始证据。纠错保留历史；继续工作前核验相关状态。', '', '## 当前任务']
        brief += ['- '+e['task']['key']+' | '+e['task']['state']+' | '+e['title'] for e in tasks.values()] or ['- 暂无记录。']
        brief += ['', '## 最近记录（最多20条）']
        for e in events[-20:][::-1]:
            brief += ['', '### '+e['title'], e['timestamp']+' | '+e['type']+' | '+e['status']+' | '+e['id'], e['summary']]
            if e['id'] in corrections: brief += ['后续更正：'+', '.join(corrections[e['id']])]
            if 'corrects' in e: brief += ['更正：'+e['corrects']]
            if e.get('verification'): brief += ['- 核验范围：'+e['verification']]
            if e.get('decision_source'): brief += ['- 决策来源：'+e['decision_source']]
            if e.get('task'): brief += ['- 任务：'+e['task']['key']+' | '+e['task']['state']]
            brief += ['- 证据：'+json.dumps(v,ensure_ascii=False) for v in e.get('evidence',[])]
            if e.get('next_step'): brief += ['- 下一步：'+e['next_step']]
        # Derived filenames only; never touch event files during render.
        for name in ('index.html', 'CURRENT.md'):
            try:
                checked_path(root/name, directory=False)
            except FileNotFoundError:
                pass
        for name, text in [('index.html',page),('CURRENT.md','\n'.join(brief)+'\n')]:
            dest=root/name
            temp=root/(name+'.tmp-'+uuid.uuid4().hex)
            with temp.open('x', encoding='utf-8') as output:
                output.write(text)
            try:
                os.replace(temp,dest)
            finally:
                temp.unlink(missing_ok=True)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--log',type=Path,required=True,help='Explicit journal directory')
    sub=parser.add_subparsers(dest='command',required=True)
    p=sub.add_parser('init');p.add_argument('--project',required=True)
    p.add_argument('--project-id', help='Stable project ID, matching research_specs if present')
    p=sub.add_parser('add');p.add_argument('--input',type=Path,help='UTF-8 JSON; omit for stdin')
    p.add_argument('--expect-head', help='Require the current event-set SHA-256')
    sub.add_parser('render');sub.add_parser('validate')
    args=parser.parse_args()
    try:
        if args.command=='init': initialize(args.log,args.project,args.project_id)
        elif args.command=='add':
            content=args.input.read_text(encoding='utf-8-sig') if args.input else sys.stdin.buffer.read().decode('utf-8-sig')
            print(append(args.log,json.loads(content),args.expect_head))
        elif args.command=='render': render(args.log);print(str(args.log/'index.html'))
        else: print('Validated %d events'%len(load_events(args.log)))
    except (ValueError,OSError,KeyError,TypeError) as exc:
        parser.exit(2, 'Error: '+str(exc)+'\n')
if __name__=='__main__': main()
