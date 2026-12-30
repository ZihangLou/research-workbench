"""Research SPEC. Python 3.10+, standard library. Only save and freeze write files."""
import argparse
import hashlib
import json
import math
import operator
import re
import sys
from datetime import datetime, timezone
from collections import Counter
from pathlib import Path, PureWindowsPath

OPS = dict(eq=operator.eq, ne=operator.ne, lt=operator.lt, le=operator.le,
           gt=operator.gt, ge=operator.ge)
HASH = re.compile(r"[a-fA-F0-9]{64}")
ERRORS = (OSError, ValueError, KeyError, TypeError, IndexError, RuntimeError, OverflowError)


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def unique(pairs):
    obj = {}
    for key, val in pairs:
        require(key not in obj, f"duplicate key: {key}")
        obj[key] = val
    return obj


def finite(s):
    n = float(s)
    require(math.isfinite(n), "non-finite number")
    return n


def decode(s):
    return json.loads(s, object_pairs_hook=unique, parse_float=finite, parse_constant=finite)


def scalar(s):
    if re.fullmatch(r'[\w.-]+\["[^"\n]+"\]', s):
        return s
    if s.startswith(('"', '[', '{')) or s in ('null', 'true', 'false') or re.fullmatch(
            r'-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?', s):
        return decode(s)
    if re.fullmatch(r"'(?:[^']|'')*'", s):
        return s[1:-1].replace("''", "'")
    require(re.fullmatch(r'[\w./:+ -]+', s) and s.lower() not in
            ('yes', 'no', 'on', 'off', 'null', 'true', 'false', '.inf', '.nan', '-.inf'),
            f"quote ambiguous strings using JSON: {s}")
    return s


def front(text):
    lines = text.splitlines()
    require(lines and lines[0] == '---', 'missing frontmatter')
    end = lines.index('---', 1)
    require(any(x.strip() for x in lines[end+1:]), 'missing Markdown body')
    rows = []
    for line in lines[1:end]:
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        n = len(line) - len(line.lstrip(' '))
        require('\t' not in line and n % 2 == 0, 'use two-space indentation')
        item = line.strip()
        if item.startswith('- '):
            if re.match(r'[\w-]+:(?: |$)', item[2:]):
                rows.append((n, '-'))
                rows.append((n+2, item[2:]))
            else:
                rows.append((n, item))
        else:
            rows.append((n, item))
    rows.reverse()

    def block(level):
        require(rows and rows[-1][0] == level, 'missing block or bad indentation')
        seq = rows[-1][1] == '-' or rows[-1][1].startswith('- ')
        result = [] if seq else {}
        while rows and rows[-1][0] == level:
            _, line = rows.pop()
            if seq:
                require(line == '-' or line.startswith('- '), 'mixed map/list')
                result.append(block(level+2) if line == '-' else scalar(line[2:]))
            else:
                k, sep, value = line.partition(':')
                require(sep and re.fullmatch(r'[\w-]+', k) and k not in result,
                        f'invalid or duplicate field: {k}')
                require(not value or value.startswith(' '), 'space required after colon')
                result[k] = scalar(value.strip()) if value.strip() else block(level+2)
        return result

    data = block(0)
    require(not rows and isinstance(data, dict), 'bad frontmatter structure')
    return data


def relative(name):
    require(isinstance(name, str) and name and not PureWindowsPath(name).anchor
            and ':' not in name and '\\' not in name and '\0' not in name
            and all(p and not p.endswith((' ', '.')) and
                    not re.fullmatch(r'(?i:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?', p)
                    for p in name.split('/')), f'unsafe relative path: {name}')
    return name


def inside(root, name):
    p = (root / relative(name)).resolve()
    require(p.is_relative_to(root), 'path escapes root')
    return p


def digest(p):
    h = hashlib.sha256()
    with p.open('rb') as stream:
        for buf in iter(lambda: stream.read(1048576), b''):
            h.update(buf)
    return h.hexdigest()


def field(obj, path):
    suffix = re.fullmatch(r'([\w.-]+)\[(".*")\]', path)
    if suffix:
        keys = suffix[1].split('.') + [decode(suffix[2])]
    elif path.startswith('/'):
        require(not re.search(r'~(?![01])', path), 'bad JSON pointer')
        keys = [k.replace('~1', '/').replace('~0', '~') for k in path[1:].split('/')]
    else:
        keys = path.split('.')
        require(all(keys), 'empty field')
    for k in keys:
        if isinstance(obj, list):
            require(re.fullmatch(r'0|[1-9]\d*', k), 'invalid list index')
            obj = obj[int(k)]
        else:
            require(isinstance(obj, dict), 'not an object')
            obj = obj[k]
    require(obj is not None, 'null field')
    return obj


class EvidenceCache(dict):
    """Keep the digest of the actual bytes used by each check, including manifests."""
    def __init__(self):
        super().__init__()
        self.sources = {}

    def observed(self, name, checksum):
        require(self.sources.setdefault(name, checksum) == checksum, 'inconsistent evidence: '+name)
        return checksum


def manifest(root, file, cache, locator):
    raw = file.read_bytes()
    cache.observed(locator, hashlib.sha256(raw).hexdigest())
    text = raw.decode('utf-8-sig')
    if file.suffix.lower() == '.json':
        entries = decode(text)
        require(isinstance(entries, dict), 'expected JSON path map')
        base = root
    else:
        pairs = []
        for line in text.splitlines():
            if line.strip():
                m = re.fullmatch(r'([0-9A-Fa-f]{64}) [ *](.+)', line)
                require(m, 'invalid sha256sum row')
                pairs.append((m[2], m[1]))
        entries = unique(pairs)
        base = file.parent
    require(entries, 'empty manifest')
    failed, missing = [], []
    for name, entry in entries.items():
        expected = entry['sha256'] if isinstance(entry, dict) else entry
        require(isinstance(expected, str) and HASH.fullmatch(expected), 'bad manifest hash')
        try:
            checksum = digest(inside(base, name))
            key = (base / name).relative_to(root).as_posix()
            if cache.observed(key, checksum) != expected.lower():
                failed.append(name)
        except ERRORS:
            missing.append(name)
    return dict(total=len(entries), failed=failed, unavailable=missing)


def schema(d, exp, audit):
    require(d['schema_version'] in (1, 2, 3, 4) and type(d['schema_version']) is int, 'schema_version')
    require(d['exp_id'] == exp and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]*', exp),
            'native exp_id mismatch')
    require(isinstance(d['project_id'], str) and d['project_id'].strip(), 'project_id')
    require(d['project_id'].isprintable() and d['project_id'] == d['project_id'].strip(), 'invalid project_id')
    relative(exp)
    require(type(d['revision']) is int and d['revision'] > 0, 'revision')
    require(d['research_mode'] in ('audit','exploratory','confirmatory','reproduction'), 'mode')
    if d['schema_version'] == 3 and d['spec_status'] == 'candidate':
        require(not audit and d['research_mode'] == 'confirmatory'
                and d.get('design_locked') is False and d.get('independent_evaluation') is False,
                'candidate requires explicit unlocked confirmation')
        require(d['origin'] in ('exploration','independent'), 'candidate origin')
        if d['origin'] == 'exploration':
            require(d['parent_exp_id'] != exp and re.fullmatch(r'[\w-]+', d['parent_exp_id']),
                    'invalid parent ID')
            rev, h = d.get('parent_revision'), d.get('parent_sha256')
            require((rev is None and h is None) or
                    (type(rev) is int and rev > 0 and isinstance(h, str) and HASH.fullmatch(h)),
                    'supply both parent revision and digest or neither')
        return
    require(d['spec_status'] in ('draft','frozen','retrospective'), 'spec_status')
    if audit:
        require(d['spec_status'] == 'retrospective' and d['research_mode'] == 'audit',
                'audit requires retrospective audit descriptor')
    else:
        require(d['spec_status'] != 'retrospective', 'use audit for historical checks')
        relative(d['qc_source'])
    if d['schema_version'] == 4:
        require(d['tier'] in ('Standard','Strict'), 'tier')
        if d['tier'] == 'Standard':
            require(d['research_mode'] in ('exploratory','audit') and not {'stages','collect'} & d.keys(),
                    'Standard requires a single exploratory run or audit')
            d['stages'] = {'run': []}
    checks = d['checks']
    require(isinstance(checks, list) and checks, 'empty checks')
    fields = set('id name operator expected severity source path'.split())
    if d['schema_version'] >= 2:
        fields.update(('applies_to', 'on_failure'))
    ids = set()
    if d['schema_version'] == 4:
        fields.add('report')
    if d['schema_version'] >= 3:
        fields.add('phase')
    for c in checks:
        require(isinstance(c, dict) and not set(c)-fields,
                'unknown check field')
        if d['schema_version'] == 4:
            require(type(c.get('report', False)) is bool, 'report must be boolean')
            if d['tier'] == 'Standard':
                c.setdefault('applies_to','run')
                c.setdefault('phase','post')
                require(c['phase']=='post', 'Standard is post only')
        for key in ('id','name','operator','severity'):
            require(isinstance(c[key], str) and c[key].strip(), f'missing {key}')
        require(c['id'] not in ids and c['id'] != 'SPEC_BINDING', 'duplicate/reserved id')
        ids.add(c['id'])
        require(c['severity'] in ('blocking','advisory'), 'bad severity')
        if 'source' in c:
            relative(c['source'])
        if 'path' in c:
            require(isinstance(c['path'], str) and c['path'], 'invalid path')
        op, val = c['operator'], c['expected']
        require(type(val) in (int, float, bool, str), 'expected scalar required')
        if op == 'manifest':
            require(val is True and 'path' not in c, 'manifest expects true, no path')
        elif op == 'sha256':
            require(isinstance(val, str), 'hash or @relative/file required')
            if val.startswith('@'):
                relative(val[1:])
            else:
                require(HASH.fullmatch(val), 'bad sha256')
        else:
            require(op in OPS and (op in ('eq','ne') or type(val) in (int,float)), 'bad operation')


def evaluate(root, c, cache):
    item = dict(c)
    try:
        p = inside(root, c['source'])
        op, exp = c['operator'], c['expected']
        if op == 'manifest':
            v = item['actual'] = manifest(root, p, cache, c['source'])
            item['status'] = 'FAIL' if v['failed'] else 'UNKNOWN' if v['unavailable'] else 'PASS'
            return item
        if op == 'sha256' and 'path' not in c:
            actual = cache.observed(c['source'], digest(p))
        else:
            if p not in cache:
                buf = p.read_bytes()
                cache[p] = decode(buf.decode('utf-8-sig')), hashlib.sha256(buf).hexdigest()
            obj, item['source_sha256'] = cache[p]
            cache.observed(c['source'], item['source_sha256'])
            actual = field(obj, c['path'])
        require(type(actual) in (int,float,bool,str), 'non-scalar result')
        item['actual'] = actual
        if op == 'sha256':
            require(isinstance(actual, str) and HASH.fullmatch(actual), 'invalid observed hash')
            if exp.startswith('@'):
                exp = cache.observed(exp[1:], digest(inside(root, exp[1:])))
                item['computed_sha256'] = exp
            ok = actual.lower() == exp.lower()
        else:
            require(type(actual) == type(exp) or
                    (type(exp) in (int,float) and type(actual) in (int,float)), 'type mismatch')
            ok = OPS[op](actual, exp)
        item['status'] = 'PASS' if ok else 'FAIL'
    except ERRORS as exc:
        item.update(status='UNKNOWN', reason=str(exc))
    return item


def plan(d, target, saving):
    v3 = d['schema_version'] >= 3
    stages = d['stages']
    require(isinstance(stages, dict) and stages, 'missing stages')
    collect = d.get('collect', {}) if v3 else {}
    require(isinstance(collect, dict) and set(collect) <= set(stages), 'invalid collection stage')
    ancestors = {}
    for stage, deps in stages.items():
        require(re.fullmatch(r'[\w-]+', stage) and isinstance(deps, list), 'invalid stage')
        group = {stage}
        optional = collect.get(stage, [])
        require(isinstance(optional, list) and not set(optional).intersection(deps), 'bad collection edges')
        for dep in deps + optional:
            require(dep in ancestors, f'{stage}: dependency must be declared first: {dep}')
            group.update(ancestors[dep])
        ancestors[stage] = group
    require(not any(k in collect for deps in stages.values() for k in deps),
            'collection stages must not authorize operational stages')
    require(target is None or target in stages, 'unknown stage')
    for c in d['checks']:
        stage = c['applies_to']
        require(stage in stages and re.fullmatch(r'[\w-]+', c['id']), 'invalid stage or check ID')
        blocking = c['severity'] == 'blocking'
        if v3:
            require(c['phase'] in ('pre','post'), 'phase must be pre/post')
        negative = v3 and c['on_failure'] == 'record_negative'
        if negative:
            require(blocking and d['research_mode']=='exploratory' and c['phase']=='post'
                    and c['operator'] in ('lt','le','gt','ge') and c.get('path'),
                    'negative route requires exploratory post metric')
        require(negative or c['on_failure'] in (('pause','pause_and_amend') if blocking else ('report',)),
                f"{c['id']}: severity/action mismatch")
        require(c.get('source') and (c['operator'] in ('sha256','manifest') or c.get('path')),
                f"{c['id']}: incomplete locator")
        if d['schema_version']==4 and negative:
            require(c['source'] != d.get('qc_source'), 'separate negative evidence from final QC')
    for stage in stages:
        if d['schema_version']==4 and d['tier']=='Strict' and d['research_mode']!='audit':
            require(any(c['applies_to']==stage and c['phase']=='pre' and c['severity']=='blocking'
                        and c.get('path')=='isolation_ok' and c['operator']=='eq' and c['expected'] is True
                        for c in d['checks']), f'{stage}: missing isolation check')
        require(any(c['applies_to']==stage and c['severity']=='blocking' and (not v3 or c['phase']=='post') for c in d['checks']),
                f'{stage}: missing blocking check')
    if d['research_mode'] == 'exploratory':
        require(d.get('uses_confirmatory_labels') is False, 'reserve independent evaluation labels')
    if d['research_mode'] == 'confirmatory':
        require(saving or (d.get('design_locked') is True and d.get('independent_evaluation') is True),
                'lock design and independent evaluation before confirmation')
        require(d.get('origin') in ('independent','exploration'), 'declare confirmation origin')
        if d['origin'] == 'exploration':
            require(d['parent_exp_id'] != d['exp_id'] and HASH.fullmatch(d['parent_sha256'])
                    and type(d['parent_revision']) is int and d['parent_revision'] > 0
                    and re.fullmatch(r'[\w-]+', d['parent_exp_id']), 'invalid exploration reference')
    return ancestors


def check_parent(root, d):
    if d['research_mode'] != 'confirmatory' or d['origin'] != 'exploration':
        return
    exp, rev = d['parent_exp_id'], d['parent_revision']
    file = inside(root, f'research_specs/{exp}/spec.v{rev}.md')
    raw = file.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == d['parent_sha256'].lower(), 'parent digest mismatch')
    parent = front(raw.decode('utf-8-sig'))
    require(parent['project_id'] == d['project_id'] and parent['exp_id'] == exp
            and parent['revision'] == rev and parent['spec_status'] == 'frozen'
            and parent['research_mode'] == 'exploratory', 'invalid exploration parent')


def check_stages(root, d, graph, info, target, phase):
    cache, stages, negatives, results = EvidenceCache(), {}, {}, []
    skipped, errors = [], []

    def binding(source):
        return evaluate(root, dict(id='SPEC_BINDING', severity='blocking', source=source,
                        path='spec.sha256', operator='sha256', expected=info['sha256']), cache)

    def failed(rows):
        return [r for r in rows if r['severity']=='blocking' and r['status']!='PASS']

    for stage, deps in d['stages'].items():
        if target and stage not in graph[target]:
            continue
        optional = d.get('collect', {}).get(stage, [])
        if (any(stages[k] != 'PASS' for k in deps)
                or any(stages[k] in ('FAIL','UNKNOWN','BLOCKED_ERROR') for k in optional)):
            skipped.append(stage)
            hard = any(stages[k] in ('FAIL','UNKNOWN','BLOCKED_ERROR') for k in deps + optional)
            stages[stage] = 'BLOCKED_ERROR' if hard else 'BLOCKED'
            continue
        checks = [c for c in d['checks'] if c['applies_to']==stage]
        stages[stage] = 'PASS'
        for moment in ('pre','post'):
            if moment == 'post' and target == stage and phase == 'pre':
                break
            active = [c for c in checks if c['phase']==moment]
            rows = [evaluate(root, c, cache) for c in active]
            for source in sorted({c['source'] for c in active if 'path' in c and c['severity']=='blocking'}):
                rows.append(dict(binding(source), applies_to=stage, phase=moment))
            results.extend(rows)
            bad = failed(rows)
            if not bad:
                continue
            if all(r.get('on_failure')=='record_negative' and r['status']=='FAIL' for r in bad):
                stages[stage] = 'NEGATIVE'
                negatives.update({r['id']:r['source_sha256'] for r in bad})
            else:
                stages[stage] = 'FAIL' if any(r['status']=='FAIL' for r in bad) else 'UNKNOWN'
                errors.extend(bad)
            break

    if not target:
        qc = d['qc_source']
        bound = next((r for r in results if r['id']=='SPEC_BINDING' and r['source']==qc), None)
        if bound is None:
            bound = binding(qc)
            results.append(bound)
            errors.extend(failed([bound]))
        if bound['status']=='PASS':
            obj = cache[inside(root, qc)][0]
            archive = obj.get('negative_results', None if d['schema_version']==4 and d['tier']=='Strict' else {})
            valid = isinstance(archive, dict) and set(archive)==set(negatives)
            for key, sha in negatives.items():
                if not valid:
                    break
                record = archive[key]
                valid = (isinstance(record, dict) and record.get('source_sha256')==sha
                         and isinstance(record.get('reason'), str) and bool(record['reason'].strip()))
            if negatives:
                valid = (valid and obj.get('downstream_auto_approved') is False
                         and obj.get('skipped_stages')==skipped)
            if not valid:
                errors.append(dict(id='NEGATIVE_ARCHIVE', status='UNKNOWN' if not archive else 'FAIL',
                                   reason='check negative_results, skipped_stages and downstream_auto_approved'))
                results.append(errors[-1])
    states = {r['status'] for r in errors}
    if target and stages[target] != 'PASS' and negatives and not errors:
        states.add('FAIL')
    status = 'FAIL' if 'FAIL' in states else 'UNKNOWN' if states else 'PASS'
    return dict(info, status=status, scope='stage gate' if target else 'archive verification',
                stage=target, phase=phase, stages=stages, skipped_stages=skipped,
                negative_sources=negatives, checks=results, source_digests=cache.sources,
                archive_status=None if target else 'BLOCKED' if errors else
                'WITH_NEGATIVE_RESULTS' if negatives else 'COMPLETE')


def render(d, sha):
    lines = [f"{d['project_id']} / {d['exp_id']} v{d['revision']} SHA256 {sha}"]
    for c in d['checks']:
        scope = '/'.join(c[k] for k in ('applies_to','phase') if k in c)
        value = json.dumps(c['expected'], ensure_ascii=False)
        lines.append(f"{c['id']} {c['name']} | {scope} | {c.get('source','?')}#{c.get('path','')} "
                     f"{c['operator']} {value} | {c['severity']} {c.get('on_failure','')}"
                     + (' | report' if c.get('report') else ''))
    return dict(status='PASS', lines=lines)


def compact(report):
    report.pop('source_digests', None)
    if 'checks' not in report:
        return report
    rows = report.pop('checks')
    negative = report.get('negative_sources', {})
    details, metrics, counts = [], {}, Counter()
    for row in rows:
        state = 'NEGATIVE' if row['id'] in negative else row['status']
        counts[state] += 1
        if state != 'PASS':
            details.append(dict(row, status=state))
        elif row.get('report'):
            metrics[row['id']] = row['actual']
    stages = report.pop('stages', {})
    report.pop('blocked_by', None)
    report.pop('summary', None)
    return dict(report, counts=dict(counts), metrics=metrics,
                stages={k:v for k,v in stages.items() if v!='PASS'}, checks=details)


def event_exp(e):
    explicit = e.get('context', {}).get('exp_id') or e.get('exp_id')
    if explicit:
        return explicit
    match = re.match(r'^(EXP-?\d+[a-z]?)(?![a-zA-Z0-9])', e.get('title',''))
    return match[1] if match else None


def resume(root, exp):
    current = inside(root, 'research_log/CURRENT.md').read_text(encoding='utf-8-sig')
    events, corrected = {}, Counter()
    for file in sorted(inside(root,'research_log/events').glob('*.json')):
        e = decode(inside(root, file.relative_to(root).as_posix()).read_text(encoding='utf-8-sig'))
        require(isinstance(e,dict) and isinstance(e.get('context',{}),dict), 'invalid event')
        key = e['id']
        require(isinstance(key,str) and key, 'invalid event')
        require(key not in events, f'duplicate event {key}')
        events[key] = e
        if e.get('corrects'):
            corrected[e['corrects']] += 1
    require(not corrected.keys()-events.keys(), 'missing corrected event')
    def timestamp(key):
        time = datetime.fromisoformat(events[key]['timestamp'].replace('Z','+00:00'))
        return time.replace(tzinfo=timezone.utc) if time.tzinfo is None else time
    tasks, live = {}, []
    for key in sorted(events, key=timestamp):
        chain, seen = [], set()
        while key:
            require(key not in seen, 'corrects cycle')
            seen.add(key)
            chain.append(events[key])
            key = chain[-1].get('corrects')
        e = chain[0]
        if e['id'] in corrected:
            continue
        native = next((event_exp(x) for x in chain if event_exp(x)), None)
        task = next((x['task'] for x in chain if x.get('task')), None)
        if task:
            tasks[task['key']] = (task['state'], native, e)
        if not exp or native == exp:
            live.append((e, native, len(chain)-1))
    head = re.search(r'(?m)^\d{4}-\d\d-\d\dT.*\| ([^|\r\n]+)$', current)
    lines = [' '.join(current.splitlines()[0].split())[:100] + ' | ' + (exp or '全项目'),
             f'有效事件 {len(live)} | 全库纠正 {sum(corrected.values())}，分叉 {sum(n>1 for n in corrected.values())}']
    if not exp:
        for key,state,title in re.findall(r'^- ([^|\r\n]+?) \| (active|planned|blocked) \| ([^\r\n]+)', current, re.M):
            if key not in tasks:
                tasks[key] = (state,None,dict(id='CURRENT-only',title=title))
    if not exp and head and live and head[1].strip()!=live[-1][0]['id']:
        lines.append('CURRENT 与最新事件不一致，以有效事件为准')
    for e, native, depth in live[-3:][::-1]:
        title = ' '.join(e['title'].split())[:100]
        lines.append(f"{e['timestamp']} {e['id']} {e['status']} {title}" + (f' (纠正 {depth})' if depth else ''))
    if live and live[-1][0].get('summary'):
        summary = ' '.join(live[-1][0]['summary'].split())
        if len(summary)>200:
            end = max(summary.rfind(mark,0,200) for mark in ('。','！','？','. '))
            summary = summary[:end+1] + '…' if end>=0 else '长句省略，详见最新事件'
        lines.append('日志摘要 ' + summary)
    target = exp or (live[-1][1] if live else None)
    folder = inside(root, 'research_specs')
    if target:
        require(re.fullmatch(r'[\w-]+',target), 'invalid exp_id')
        folder = inside(root, f'research_specs/{target}')
    outcome = 'PASS'
    if not folder.is_dir():
        lines.append('SPEC 未找到目录，SHA256 未知')
    elif not target:
        lines.append('SPEC 无唯一实验编号，请指定 --exp-id')
    else:
        files = [(int(m[1]),p) for p in folder.glob('spec.v*.md')
                 if (m:=re.fullmatch(r'spec\.v([1-9]\d*)\.md',p.name))]
        if not files:
            lines.append('SPEC 未找到冻结文件')
        else:
            rev, file = max(files)
            raw = inside(root, file.relative_to(root).as_posix()).read_bytes()
            meta = front(raw.decode('utf-8-sig'))
            require(meta['exp_id']==target and meta['revision']==rev and meta['spec_status']=='frozen',
                    'invalid frozen spec')
            sha = hashlib.sha256(raw).hexdigest()
            hashes = {item['sha256'].lower() for e, native, _ in live if native==target
                      for item in e.get('evidence',[]) if isinstance(item,dict) and item.get('sha256')
                      and str(item.get('locator','')).replace('\\','/').endswith(f'{target}/{file.name}')}
            state = '未核对事件' if not hashes else '匹配' if hashes=={sha} else 'FAIL 摘要冲突'
            lines.append(f'SPEC {target}/{file.name} SHA256 {sha} {state}')
            if hashes and hashes!={sha}:
                outcome = 'FAIL'
    pending = [(state,key,e) for key,(state,native,e) in tasks.items()
               if state not in ('done','cancelled') and (not exp or native==exp)]
    pending.sort(key=lambda t:(t[0]!='blocked', t[1]))
    lines.append(f'日志未闭环任务 {len(pending)}，阻塞 {sum(x[0]=="blocked" for x in pending)}（未查运行环境）')
    for state,key,e in pending:
        if len(lines)>=39:
            lines.append('其余任务省略')
            break
        lines.append(f"{state} {key} | {e['id']} " + ' '.join(e['title'].split())[:72])
    unresolved = [e for e,_,_ in live if e['status']=='unresolved' and not e.get('task')]
    if unresolved and len(lines)<40:
        lines.append(f'历史 unresolved {len(unresolved)} 条（不代表当前阻塞），最近记录如下')
        for e in reversed(unresolved[-3:]):
            if len(lines)<40:
                lines.append(e['id'] + ' ' + e['title'][:72])
    return dict(status=outcome, lines=[' '.join(x.split()) for x in lines])


def run(a):
    if a.action != 'render-checks':
        require(a.root, 'missing --root')
        root = a.root.resolve(strict=True)
        require(root.is_dir(), 'root must be a directory')
        if a.action == 'resume':
            return resume(root, a.exp_id)
        require(a.exp_id and a.project_id, 'missing --exp-id or --project-id')
    require(a.spec, 'missing spec')
    buf = a.spec.read_bytes()
    text = buf.decode('utf-8-sig')
    d = front(text)
    if a.action == 'render-checks':
        schema(d, d['exp_id'], d['spec_status']=='retrospective')
        require(d['spec_status']!='candidate', 'no checks')
        if d['schema_version'] >= 2:
            plan(d, None, False)
        return render(d, hashlib.sha256(buf).hexdigest())
    schema(d, a.exp_id, a.action == 'audit')
    standard = d['schema_version']==4 and d['tier']=='Standard'
    require(not standard or a.action!='gate', 'use verify for Standard')
    require(d['project_id'] == a.project_id, 'project_id mismatch')
    # An optional log pins the identity. Standalone use never initializes a log.
    meta = inside(root, 'research_log/project.json')
    if meta.exists():
        require(meta == root / 'research_log/project.json', 'redirected project metadata')
        cfg = decode(meta.read_text(encoding='utf-8-sig'))
        require(isinstance(cfg, dict) and cfg.get('project_id', a.project_id) == a.project_id,
                'project_id differs from research_log')
    modern = d['schema_version'] >= 2
    require((a.action == 'gate') == bool(a.stage), 'use gate with --stage only')
    require(modern or a.action not in ('gate','save'), 'requires schema 2')
    v3 = d['schema_version'] >= 3
    candidate = d['spec_status'] == 'candidate'
    require(not candidate or a.action in ('lint','save'), 'candidate cannot freeze or execute')
    require(bool(a.phase) == (v3 and a.action == 'gate'), 'check --phase pre or post for gate')
    if modern and not candidate:
        graph = plan(d, a.stage, a.action == 'save')
        if a.action in ('freeze','verify','gate'):
            check_parent(root, d)
    rev = d['revision']
    name = f'research_specs/{a.exp_id}/spec.v{rev}.md'
    info = dict(project_id=a.project_id, exp_id=a.exp_id, revision=rev, action=a.action,
                sha256=hashlib.sha256(buf).hexdigest())
    if a.card:
        lines = a.card.read_text(encoding='utf-8-sig').splitlines()
        require(lines and lines[0] == '---', 'card frontmatter missing')
        props = lines[1:lines.index('---', 1)]
        ids = [scalar(x.split(':', 1)[1].strip()) for x in props if x.startswith('exp_id:')]
        require(ids == [a.exp_id], 'card exp_id mismatch')
    if a.event:
        event = decode(a.event.read_text(encoding='utf-8-sig'))
        require(event['context']['exp_id'] == a.exp_id, 'event exp_id mismatch')
    if candidate:
        info.update(scope='candidate metadata only', executable=False,
                    pending=['design review','independent evaluation','complete draft and freeze'])
        if d['origin']=='exploration' and not d.get('parent_sha256'):
            info['pending'].append('frozen parent reference')
        if a.action == 'lint':
            return dict(info, status='PASS')
    if a.action in ('save','freeze','verify','gate'):
        dest = inside(root, name)
        require(dest == root/name, 'redirected spec location')
        folder = dest.parent
        if folder.exists():
            require(folder.name in [p.name for p in folder.parent.iterdir()], 'directory case mismatch')
        require(candidate or any(x['severity'] == 'blocking' for x in d['checks']), 'no blocking check')
        draft_name = f"research_specs/{a.exp_id}/{d['spec_status']}.v{rev}.{info['sha256']}.md"
        if a.action == 'save':
            require((candidate or d['spec_status'] == 'draft') and not dest.exists(), 'need unfrozen revision')
            draft = inside(root, draft_name)
            require(draft == root/draft_name, 'redirected draft')
            folder.mkdir(parents=True, exist_ok=True)
            if not draft.exists():
                with draft.open('xb') as f:
                    f.write(buf)
            require(digest(draft) == info['sha256'], 'draft digest mismatch')
            return dict(info, file=draft_name, status='PASS', scope=info.get('scope','draft only'))
        if a.action == 'freeze':
            if modern:
                if rev > 1:
                    previous = inside(root, f'research_specs/{a.exp_id}/spec.v{rev-1}.md')
                    old = front(previous.read_text(encoding='utf-8-sig'))
                    require(old['project_id'] == a.project_id and old['exp_id'] == a.exp_id and
                            old['revision'] == rev-1 and old['spec_status'] == 'frozen',
                            'previous revision identity mismatch')
                    require(old['research_mode'] == d['research_mode'], 'new experiment ID required for mode change')
                require((standard or a.spec.resolve() == root/draft_name) and a.sha256 == info['sha256'],
                        'freeze only the saved draft matching the review --sha256')
            require(d['spec_status'] == 'draft', 'freeze a draft only')
            require('REPLACE_' not in text, 'complete template before freeze')
            versions = [int(m[1]) for p in folder.glob('spec.v*.md')
                        if (m := re.fullmatch(r'spec\.v([1-9]\d*)\.md', p.name))]
            require(rev == max(versions, default=0)+1, 'expected next revision')
            frozen, n = re.subn(r'(?m)^spec_status: draft(?=\r?$)', 'spec_status: frozen', text, count=1)
            require(n and front(frozen) == dict(front(text), spec_status='frozen'), 'use spec_status: draft')
            folder.mkdir(parents=True, exist_ok=True)
            with dest.open('xb') as f:
                f.write(frozen.encode('utf-8'))
            info.update(file=name, sha256=digest(dest))
            require(info['sha256'] == hashlib.sha256(frozen.encode('utf-8')).hexdigest(), 'write mismatch')
        else:
            require(d['spec_status'] == 'frozen' and a.spec.resolve() == dest
                    and dest.name in [p.name for p in folder.iterdir()], 'not canonical frozen spec')
            require(a.sha256 and HASH.fullmatch(a.sha256), 'supply independent freeze --sha256')
            if info['sha256'] != a.sha256.lower():
                return dict(info, status='FAIL', reason='freeze hash mismatch')
            if v3:
                return check_stages(root, d, graph, info, a.stage, a.phase)
            if a.stage:
                d['checks'] = [c for c in d['checks'] if c['applies_to'] in graph[a.stage]]
            if not a.stage:
                d['checks'].insert(0, dict(id='SPEC_BINDING', name='QC spec binding', severity='blocking',
                                       operator='sha256', expected=info['sha256'],
                                       source=d['qc_source'], path='spec.sha256'))
    if a.action in ('lint','freeze'):
        return dict(info, status='PASS', scope='structure only')
    cache = EvidenceCache()
    results = [evaluate(root, c, cache) for c in d['checks']]
    if modern:
        if a.action in ('gate','verify'):
            # Bind each stage's JSON evidence to this run without requiring final QC.
            for source in sorted({c['source'] for c in d['checks'] if 'path' in c and c['severity']=='blocking' and c['id']!='SPEC_BINDING'}):
                if not a.stage and source == d['qc_source']:
                    continue
                results.append(evaluate(root, dict(id='SPEC_BINDING', name='stage QC binding',
                    severity='blocking', operator='sha256', expected=info['sha256'],
                    source=source, path='spec.sha256'), cache))
        info['stage'] = a.stage
        info['blocked_by'] = [r['id'] for r in results if r['severity']=='blocking' and r['status']!='PASS']
    states = {v['status'] for v in results if v['severity'] == 'blocking'}
    status = 'FAIL' if 'FAIL' in states else 'UNKNOWN' if not states or 'UNKNOWN' in states else 'PASS'
    summary = {level: {state: sum(row['severity'] == level and row['status'] == state
                                  for row in results) for state in ('PASS', 'FAIL', 'UNKNOWN')}
               for level in ('blocking', 'advisory')}
    return dict(info, status=status, scope='blocking checks only', summary=summary,
                checks=results, source_digests=cache.sources)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('action', choices=['resume','render-checks','lint','save','freeze','gate','verify','audit'])
    cli.add_argument('spec', nargs='?', type=Path)
    cli.add_argument('--root', type=Path)
    cli.add_argument('--exp-id')
    cli.add_argument('--project-id')
    cli.add_argument('--phase', choices=['pre','post'])
    cli.add_argument('--stage')
    cli.add_argument('--card', type=Path)
    cli.add_argument('--event', type=Path)
    cli.add_argument('--sha256')
    cli.add_argument('--verbose', action='store_true')
    args = cli.parse_args()
    try:
        report = run(args)
        if args.action in ('gate','verify','audit') and not args.verbose:
            report = compact(report)
    except ERRORS as error:
        report = dict(status='UNKNOWN', reason=str(error))
    if 'lines' in report:
        print('\n'.join(report['lines']))
    else:
        print(json.dumps(report, ensure_ascii=False, indent=2 if args.verbose else None))
    sys.exit({'PASS': 0, 'FAIL': 1, 'UNKNOWN': 2}[report['status']])
