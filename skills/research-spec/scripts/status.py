"""Read-only evidence collection. No project imports, execution, gates or log writes."""
from collections import Counter, defaultdict
from datetime import datetime, timezone
import hashlib
from pathlib import Path
import platform
import re

import local_probe
from validate_spec import HASH, decode, event_exp, front, plan, relative, require, schema


def local(root, name):
    path = root / relative(name)
    require(path.resolve() == path, 'redirected path')
    return path


def obj(path):
    data = decode(path.read_text(encoding='utf-8-sig'))
    require(isinstance(data, dict), 'object required')
    return data


def when(value):
    stamp = datetime.fromisoformat(value.replace('Z', '+00:00'))
    require(stamp.tzinfo is not None, 'timezone required')
    return stamp


def find_project(start):
    start = start.resolve(strict=True)
    roots = [r for r in (start, *start.parents) if (r/'research_log').exists()]
    require(len(roots) == 1, '需定位到唯一 research_log 所在项目')
    root = roots[0]
    cfg = obj(local(root, 'research_log/project.json'))
    require(cfg['schema_version'] == 1 and cfg['project'].strip(), 'invalid project')
    return root, cfg['project']


def read_history(root):
    """Use effective events, never an index timestamp or a directory mtime."""
    folder = local(root, 'research_log/events')
    require(folder.is_dir(), 'missing events directory')
    files = sorted(folder.glob('*.json'))
    records, parents = {}, Counter()
    for f in files:
        e = obj(local(folder, f.name))
        require(e['id'] == f.stem and e['id'] not in records, 'invalid event id')
        c = e.get('context', {})
        require(isinstance(c, dict) and all(isinstance(v, str) for v in c.values()),
                'invalid event context')
        require((e['type'] == 'correction') == bool(e.get('corrects')), 'invalid correction')
        if e.get('corrects'):
            parents[e['corrects']] += 1
        records[f.stem] = e
    require(not parents.keys()-records.keys(), 'missing corrected event')
    rows, branches = [], set()
    for e in sorted(records.values(), key=lambda r: (when(r['timestamp']), r['id'])):
        chain, seen, x = [], set(), e
        while True:
            require(x['id'] not in seen, 'correction cycle')
            seen.add(x['id'])
            chain.append(x)
            if not x.get('corrects'):
                break
            x = records[x['corrects']]
        if e['id'] in parents:
            continue
        ids = {event_exp(item) for item in chain if event_exp(item)}
        require(len(ids) <= 1, 'correction changes experiment ID')
        native = next(iter(ids), None)
        if any(parents[k] > 1 for k in seen):
            branches.add(native)
        task = next((item['task'] for item in chain if item.get('task')), None)
        # A title-only correction cannot release a previous stop.
        stop = next((item for item in chain if 'rs_stop' in item.get('context', {})), None)
        if stop and stop['context']['rs_stop'] == 'cleared':
            if stop.get('corrects') and stop.get('decision_source', '').strip():
                stop = None
        # Use corrected evidence only. Preserve earlier run identity as a lookup
        # hint when the correction supplies no replacement, never as approval.
        c = e.get('context', {})
        prior = [item for item in chain[1:] if item.get('evidence') or
                 any(k.startswith('rs_') or k=='spec_sha256' for k in item.get('context',{}))]
        old_run = next((item['context'] for item in prior
                        if item.get('context',{}).get('rs_run_id')), None)
        if old_run and 'rs_run_id' not in c and all(
                c.get(k,old_run.get(k)) == old_run.get(k)
                for k in ('spec_revision','project_id','spec_sha256')):
            c = {**{k:v for k,v in old_run.items() if k in (
                'spec_revision','project_id','spec_sha256','rs_run_id','rs_stage','rs_pid',
                'rs_token','rs_host','rs_job_id')}, **c}
        superseded = [item['id'] for item in prior if item.get('evidence') or
                      item.get('context',{}).get('rs_archive') or
                      item.get('context',{}).get('rs_run_id')]
        rows.append(dict(e, native=native, task=task, stop=bool(stop), context=c,
                         superseded=superseded))
    require(sorted(folder.glob('*.json')) == files, 'journal changed, read again')
    return rows, branches, sum(parents.values())


def choose(rows, requested, root):
    tasks, last = {}, {}
    for e in rows:
        if e['task']:
            task = e['task']
            require(task['state'] in ('active','blocked','planned','cancelled','done'), 'invalid task')
            key = (e['native'], task['key'])
            if key in tasks and tasks[key]['timestamp'] == e['timestamp']:
                require(tasks[key]['task'] == task, 'simultaneous task updates')
            tasks[key] = e
        if e['native']:
            last[e['native']] = e
    opened = [e for e in tasks.values() if e['task']['state'] not in ('done','cancelled')]
    candidates = {e['native'] for e in opened if e['native']}
    candidates.update(e['native'] for e in rows if e['stop'] and e['native'])
    candidates.update(e['native'] for e in rows if e['native'] and e['context'].get('rs_run_id')
                      and (not e['task'] or e in opened))
    if not candidates:
        candidates = set(last)
        folder = local(root, 'research_specs')
        if folder.is_dir():
            candidates.update(p.name for p in folder.iterdir()
                              if re.fullmatch('[A-Za-z0-9_-]+', p.name) and
                              local(folder, p.name).is_dir() and any(p.glob('spec.v*.md')))
    exp = requested or (next(iter(candidates)) if len(candidates) == 1 else None)
    return exp, sorted(candidates), [e for e in tasks.values() if e['native'] in (exp, None)]


def frozen(root, exp, rows, expected_project, receipt, report, revision):
    require(re.fullmatch('[A-Za-z0-9_-]+', exp), 'invalid experiment ID')
    folder = local(root, 'research_specs/'+exp)
    versions = [(int(m[1]), p) for p in folder.glob('spec.v*.md')
                if (m := re.fullmatch(r'spec\.v([1-9]\d*)\.md', p.name))]
    if not versions:
        report['unknown'].append('缺少冻结规格')
        return None
    choices = dict(versions)
    report['revisions'] = sorted(choices)
    if revision is None and receipt is not None:
        matches = [n for n,p in versions if hashlib.sha256(local(folder,p.name).read_bytes()).hexdigest()
                   == receipt.lower()]
        if len(matches) == 1:
            revision = matches[0]
    if revision is None:
        active = {x['event'] for x in report['pending']}
        tracked = {e['context']['spec_revision'] for e in rows
                   if e['context'].get('spec_revision') and
                   (e['id'] in active or (e['context'].get('rs_run_id') and not e.get('task')))}
        if len(tracked) > 1:
            report['ambiguous_revision'] = True
            return None
        revision = int(next(iter(tracked))) if tracked else max(choices)
    if revision not in choices:
        report['unknown'].append('指定版本或运行中的规格缺失')
        return None
    version, path = revision, choices[revision]
    name = path.relative_to(root).as_posix()
    raw = local(root, name).read_bytes()
    sha = hashlib.sha256(raw).hexdigest()
    d = front(raw.decode('utf-8-sig'))
    require(d['spec_status'] == 'frozen' and d['revision'] == version and
            d['research_mode'] != 'audit', 'only canonical frozen specs are supported')
    schema(d, exp, False)
    if d['schema_version'] >= 2:
        plan(d, None, False)
    pid = d['project_id']
    digests = set()
    for e in rows:
        c = e['context']
        if c.get('spec_revision') not in (None, str(version)):
            continue
        if c.get('project_id', pid) != pid:
            report['conflicts'].append('日志与规格项目 ID 不符')
        for i in e.get('evidence', []):
            if i['locator'].replace('\\','/') == name and i.get('sha256'):
                digests.add(i['sha256'].lower())
        if c.get('spec_revision') and c.get('spec_sha256'):
            digests.add(c['spec_sha256'].lower())
    if expected_project and expected_project != pid:
        report['conflicts'].append('指定项目 ID 不符')
    if receipt is not None:
        require(HASH.fullmatch(receipt), 'invalid independent SHA-256')
        digests.add(receipt.lower())
    if digests - {sha}:
        report['conflicts'].append('冻结摘要不符')
    if not digests:
        report['unknown'].append('无可比对的冻结摘要')
    report['spec'] = dict(project_id=pid, revision=version, tier=d.get('tier','legacy'),
                          locator=name, sha256=sha, binding='MISMATCH' if digests-{sha}
                          else 'RECEIPT' if receipt else 'JOURNAL' if digests else 'UNCONFIRMED')
    return d


class Evidence:
    """Cache observations; cap total file bytes, keeping large binary data streamed."""
    def __init__(self, root, mib):
        self.root = root
        self.left = mib * 1024 * 1024
        self.cache = {}

    def read(self, name, as_json=False):
        key = (name, as_json)
        if key in self.cache:
            return self.cache[key]
        try:
            path = local(self.root, name)
            before = path.stat()
            require(path.is_file(), 'not a file')
            if before.st_size > self.left:
                return 'OVER_BUDGET', None
            self.left -= before.st_size
            h, buf = hashlib.sha256(), bytearray()
            with path.open('rb') as f:
                remaining = before.st_size
                while remaining:
                    block = f.read(min(remaining, 1048576))
                    if not block:
                        return 'CHANGING', None
                    remaining -= len(block)
                    h.update(block)
                    if as_json:
                        buf.extend(block)
            if path.stat().st_mtime_ns != before.st_mtime_ns or path.stat().st_size != before.st_size:
                return 'CHANGING', None
            data = decode(buf.decode('utf-8-sig')) if as_json else None
            require(not as_json or isinstance(data, dict), 'invalid JSON evidence')
            result = (h.hexdigest(), data)
        except FileNotFoundError:
            result = ('MISSING', None)
        except (OSError, ValueError, RuntimeError):
            result = ('UNREADABLE', None)
        self.cache[key] = result
        return result


def compare_gate(data, store, sources, report):
    # The legacy compact CLI removes passing rows. Never reconstruct a digest.
    checked = 0
    for item in data.get('checks', []):
        src, expected = item.get('source'), item.get('source_sha256')
        if not expected or src not in sources:
            continue
        actual, _ = store.read(src, sources[src])
        if not HASH.fullmatch(actual):
            report['unknown'].append('历史门控来源缺失 '+src)
        elif actual != expected:
            report['conflicts'].append('门控来源已变 '+src)
            return 'CHANGED'
        else:
            checked += 1
    return 'PASS_RECORDED' if not checked else 'PASS_RECORDED_WITH_HASH'


def validate_artifacts(store, d, rows, report):
    sha = report['spec']['sha256']
    qc = d['qc_source']
    sources = {qc: True}
    stages = {k: {'pre': [], 'post': []} for k in d.get('stages', {'run': []})}
    for check in d['checks']:
        if check['severity'] != 'blocking' or not check.get('source'):
            continue
        source = check['source']
        sources[source] = sources.get(source, False) or 'path' in check
        stages[check.get('applies_to','run')][check.get('phase','post')].append(source)
    seen = {}
    for source, is_json in sources.items():
        actual, data = store.read(source, is_json)
        state = actual if not HASH.fullmatch(actual) else 'PRESENT'
        if data is not None:
            info = data.get('spec')
            bound = info.get('sha256') if isinstance(info, dict) else None
            state = 'BOUND' if bound == sha else 'UNBOUND' if not bound else 'MISMATCH'
        seen[source] = state
        if state == 'MISMATCH':
            report['conflicts'].append('QC 规格不符 '+source)
        elif state in ('UNREADABLE','CHANGING','OVER_BUDGET','UNBOUND'):
            report['unknown'].append('待核对 '+source+' '+state)
    report['qc'] = seen[qc]
    report['sources'] = seen
    report['dependencies'] = d.get('stages', {'run':[]})
    report['stages'] = {k: {phase: {p:seen[p] for p in files}
                             for phase,files in info.items()} for k,info in stages.items()}
    report['post_found'] = [k for k,s in report['stages'].items() if
                            s['post'] and all(v in ('BOUND','PRESENT') for v in s['post'].values())]
    for e in rows:
        c = e['context']
        archive = bool(c.get('rs_archive'))
        if archive:
            summary = decode(c.get('verification_summary','{}'))
            require(isinstance(summary, dict), 'invalid archive summary')
            if e['type'] not in ('result','attempt'):
                report['unknown'].append('更正后的归档需复核 '+e['id'])
                continue
            report['archive'] = dict(event=e['id'], kind=e['type'], qc=c.get('qc'),
                                     execution=c.get('execution'), status=summary.get('archive_status'),
                                     stages=summary.get('stages',{}),
                                     negative=list(summary.get('negative_sources',{})),
                                     skipped=summary.get('skipped_stages',[]))
            report['archives'].append(report['archive'])
            items = e.get('evidence', [])
            if (c.get('project_id') != d['project_id'] or
                    not any(i.get('locator')==report['spec']['locator'] and i.get('sha256')==sha
                            for i in items) or
                    (e['type']=='result' and (c.get('qc')!='PASS' or c.get('execution')!='completed'
                     or e.get('status') not in ('reported','verified') or
                     summary.get('archive_status')=='BLOCKED' or
                     not any(i.get('locator')==qc and i.get('sha256') for i in items))) or
                    (e['type']=='attempt' and (c.get('qc')=='PASS' or
                     c.get('execution') not in ('completed','failed','terminated')))):
                report['unknown'].append('事件缺少可信验收绑定 '+e['id'])
        for item in e.get('evidence', []):
            role = item.get('detail', '')
            if role not in ('rs:input','rs:checkpoint','rs:output','rs:gate'):
                if not archive:
                    continue
                role = 'rs:archive'
            name = item['locator']
            if name == report['spec']['locator']:
                continue
            actual, data = store.read(name, role=='rs:gate' or sources.get(name, False))
            expected = item.get('sha256','').lower()
            state = actual
            if HASH.fullmatch(actual):
                state = 'MATCH' if actual == expected else 'MISMATCH' if expected else 'UNPINNED'
            rec = dict(event=e['id'], role=role, locator=name, state=state)
            report['artifacts'].append(rec)
            if state == 'MISMATCH':
                report['conflicts'].append('文件摘要不符 '+name)
            elif state != 'MATCH':
                report['unknown'].append('证据 '+state+' '+name)
            elif role == 'rs:gate':
                stage, phase = data.get('stage'), data.get('phase')
                if d['schema_version']==2 and phase is None:
                    phase = 'post'
                if not (d.get('tier') != 'Standard' and data.get('action') == 'gate' and data.get('exp_id') == d['exp_id'] and
                        data.get('revision') == d['revision'] and data.get('project_id') == d['project_id']
                        and data.get('sha256') == sha and stage in stages and phase in ('pre','post')
                        and data.get('status') in ('PASS','FAIL','UNKNOWN')):
                    report['conflicts'].append('阶段回执不符 '+name)
                else:
                    state = data['status']
                    if state == 'PASS':
                        state = compare_gate(data, store, sources, report)
                    report['gates'][stage+'.'+phase] = state
                    if data['status'] != 'PASS':
                        report['stops'].append(stage+'.'+phase+' '+data['status'])
    for phase, status in report['gates'].items():
        stage, point = phase.rsplit('.',1)
        if status.startswith('PASS') and any(v not in ('BOUND','PRESENT')
                                    for v in report['stages'][stage][point].values()):
            report['unknown'].append('门控有历史回执，当前证据不全 '+phase)


def runtime(rows, report, snapshot):
    """Local identity by process birth token, remote by independent scoped snapshot."""
    runs = {}
    for e in rows:
        c = e['context']
        if c.get('rs_run_id'):
            run_id = c['rs_run_id']
            if run_id in runs:
                earlier = runs[run_id]['context']
                if any(earlier.get(k) != c.get(k) for k in (
                        'rs_host','rs_job_id','rs_pid','rs_token','rs_stage')):
                    report['conflicts'].append('同一运行号对应多个身份')
                    continue
            runs[run_id] = e
    if not runs:
        if snapshot:
            report['unknown'].append('无运行标识可比对快照')
        return
    report['runs'] = []
    for run, e in runs.items():
        c = e['context']
        stage = c.get('rs_stage','run')
        host = c.get('rs_host','')
        entry = dict(event=e['id'], run=run, stage=stage, state='UNKNOWN')
        report['runs'].append(entry)
        spec = report['spec']
        if not (c.get('spec_sha256') == spec['sha256'] and c.get('project_id') == spec['project_id']
                and stage in report['stages'] and host):
            report['unknown'].append('运行标识与规格或主机未绑定')
            continue
        if host.casefold() == platform.node().casefold() and not c.get('rs_job_id'):
            pid = c.get('rs_pid', '')
            if pid.isascii() and pid.isdecimal() and len(pid) <= 10 and c.get('rs_token'):
                entry.update(state=local_probe.probe(int(pid), c['rs_token']), source='local')
        elif snapshot and c.get('rs_job_id') and snapshot.get('run_id') == run:
            match = dict(project_id=spec['project_id'], exp_id=report['exp_id'],
                         revision=spec['revision'], spec_sha256=spec['sha256'],
                         run_id=run, stage=stage, host=host, job_id=c['rs_job_id'])
            if not all(snapshot.get(k) == v for k,v in match.items()):
                report['conflicts'].append('快照与任务不符')
                continue
            age = (datetime.now(timezone.utc) - when(snapshot['observed_at'])).total_seconds()
            state = snapshot.get('state')
            if not 0 <= age <= 300 or state not in ('RUNNING','EXITED','QUEUED'):
                report['unknown'].append('调度快照超时或状态不明')
                continue
            entry.update(state=state, source='snapshot', observed_at=snapshot['observed_at'])
            done, total = snapshot.get('done'), snapshot.get('total')
            if type(done) is int and type(total) is int and 0 <= done <= total and total > 0:
                entry['progress'] = f'{done}/{total}'
        if entry['state'] == 'MISMATCH':
            report['conflicts'].append('进程身份不符，PID 可能已复用')
    states = {r['state'] for r in report['runs']}
    if snapshot and snapshot.get('run_id') not in runs:
        report['unknown'].append('未采用外部快照')
    report['runtime'] = next(k for k in ('MISMATCH','RUNNING','QUEUED','UNKNOWN','EXITED') if k in states)



def check_card(path, report):
    """Only inspect a card explicitly supplied by the user, never search the vault."""
    archive = report['archive']
    require(archive and path.suffix.lower()=='.md', 'need archived event and Markdown path')
    if not path.exists():
        report['card'] = 'MISSING'
        return
    raw = path.read_text(encoding='utf-8-sig')
    require(raw.startswith('---\n') and '\n---\n' in raw, 'missing card header')
    head, body = raw.split('\n---\n', 1)
    def field(name):
        values = re.findall('^'+name+r':[ \t]*(.*)$', head, re.M)
        return values[0].strip().strip('\'"') if len(values)==1 else None
    if (field('exp_id') != report['exp_id'] or field('type') != 'experiment' or
            field('project') != '[['+report['project']+']]'):
        report['conflicts'].append('卡片归属不符')
        report['card'] = 'MISMATCH'
        return
    eid = archive['event']
    begin, end = '<!-- research-spec:'+eid+' -->', '<!-- /research-spec:'+eid+' -->'
    if begin not in body and end not in body:
        report['card'] = 'MISSING'
    elif (body.count(begin) != 1 or body.count(end) != 1 or
          report['spec']['sha256'] not in body.partition(begin)[2].partition(end)[0]
          or body.index(begin) > body.index(end)):
        report['card'] = 'MISMATCH'
        report['conflicts'].append('卡片事件段异常')
    else:
        report['card'] = 'LINKED'


def inspect(start, exp_id=None, project_id=None, receipt=None, snapshot=None, max_mib=16, card=None, revision=None):
    root, project = find_project(Path(start))
    rows, branches, corrections = read_history(root)
    exp, candidates, tasks = choose(rows, exp_id, root)
    report = dict(root=str(root), project=project, exp_id=exp, candidates=candidates,
                  corrections=corrections, conflicts=[], stops=[], unknown=[], artifacts=[],
                  pending=[], closed=[], gates={}, runtime='UNKNOWN', qc='UNKNOWN', archive=None,
                  card='UNCHECKED', post_found=[], approvals=[], latest=None, spec=None, archives=[], superseded=[])
    meta = obj(local(root, 'research_log/project.json'))
    if 'project_id' in meta:
        pinned = meta['project_id']
        require(isinstance(pinned, str) and pinned.strip() and pinned == pinned.strip(), 'invalid project_id')
        if (project_id and project_id != pinned) or any(
                e['context'].get('project_id', pinned) != pinned for e in rows):
            report['conflicts'].append('日志配置与请求或事件的项目 ID 不符')
        project_id = pinned
    if branches.intersection({exp,None}):
        report['conflicts'].append('更正记录存在分叉')
    for e in tasks:
        target = 'closed' if e['task']['state'] in ('done','cancelled') else 'pending'
        report[target].append(dict(event=e['id'], key=e['task']['key'], state=e['task']['state']))
        if e['task']['state']=='blocked':
            report['stops'].append('阻塞任务 '+e['task']['key'])
    for e in rows:
        if e['native'] in (exp,None) and e['stop']:
            report['stops'].append('人工停止点 '+e['id'])
    if not exp:
        return report
    selected = [e for e in rows if e['native'] == exp]
    if selected:
        last = selected[-1]
        report['latest'] = dict(id=last['id'], timestamp=last['timestamp'], type=last['type'],
                                title=last.get('title','')[:100], status=last.get('status'))
    for e in selected:
        if e['superseded']:
            report['superseded'].append(dict(event=e['id'], replaces=e['superseded']))
    if report['superseded']:
        report['unknown'].append('更正涉及旧证据，按事件 ID 查原件')
    d = frozen(root, exp, selected, project_id, receipt, report, revision)
    if d is None or report['conflicts']:
        return report
    active = [e for e in selected if e['context'].get('spec_revision') == str(d['revision'])]
    if report['latest'] and selected[-1]['context'].get('spec_revision') not in (None,str(d['revision'])):
        report['latest']['other_revision'] = True
    for e in active:
        if (e['type'] == 'decision' and e.get('decision_source','').strip()
                and e['context'].get('rs_approval') and e['context'].get('project_id')==d['project_id']
                and e['context'].get('spec_sha256')==report['spec']['sha256']):
            report['approvals'].append(dict(event=e['id'], scope=e['context']['rs_approval']))
    validate_artifacts(Evidence(root, max_mib), d, active, report)
    if card:
        check_card(Path(card), report)
    runtime(active, report, obj(Path(snapshot)) if snapshot else None)
    return report
