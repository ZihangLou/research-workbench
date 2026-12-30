"""Project discovery and explicit, retryable archiving. Python 3.10+, stdlib."""
import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from collections import Counter
from contextlib import contextmanager

from validate_spec import decode, digest, event_exp, front, inside, require

TAG = '[research-spec:auto-archive]'
TOOL = Path(__file__).resolve().parents[2] / 'research-project-log/scripts/project_log.py'
TOOL_SHA = '70d399b5da45bc0ff13b9ed5386e9cb8a56db60c345c81ee2fe370219c6443d7'
AGENTS = ('codex', 'antigravity')
FIELDS = ('question', 'data', 'results', 'limits', 'conclusion', 'next_step')


def read(p):
    return decode(p.read_text(encoding='utf-8-sig'))


def local(root, rel):
    p = inside(root, rel)
    require(p == root / rel, 'redirected path: ' + rel)
    return p


def project(start):
    start = start.resolve(strict=True)
    roots = [p for p in (start, *start.parents) if (p/'research_log').exists()]
    require(len(roots) == 1, 'need one project ancestor with research_log')
    root = roots[0]
    log = local(root, 'research_log')
    cfg = read(local(log, 'project.json'))
    name = cfg['project']
    require(cfg['schema_version'] == 1 and name.strip() and
            not re.search(r'[\r\n]', name), 'invalid project')
    require(local(log, 'events').is_dir(), 'missing events')
    for n in ('CURRENT.md', 'index.html'):
        local(log, n)
    return root, log, name, cfg.get('project_id')


def events(log):
    out = []
    for p in (log/'events').glob('*.json'):
        e = read(local(log, 'events/' + p.name))
        require(e['id'] == p.stem, 'invalid event filename')
        out.append(e)
    return sorted(out, key=lambda e: (dt.datetime.fromisoformat(
        e['timestamp'].replace('Z', '+00:00')), e['id']))


def policy(rows):
    marks = [e for e in rows if TAG in e['summary'] or
             e.get('context', {}).get('rs_action') in ('grant', 'revoke')]
    if not marks:
        return {}, 'unconfigured'
    e = marks[-1]
    c = e.get('context', {})
    if (e['type'] != 'decision' or e.get('status') not in ('reported', 'verified') or
            not e.get('decision_source', '').strip() or e['summary'] != TAG+' '+c.get('rs_action', '') or
            any(r.get('corrects') == e['id'] for r in rows)):
        return {}, 'review'
    if c.get('rs_action') == 'revoke':
        return {}, 'revoked'
    if c.get('rs_action') != 'grant':
        return {}, 'review'
    if c.get('until') and dt.date.fromisoformat(c['until']) < dt.date.today():
        return c, 'expired'
    return c, 'granted'


def identity(path):
    # A local binding detects moved roots without storing absolute paths in the journal.
    return hashlib.sha256(os.path.normcase(str(path)).encode('utf-8')).hexdigest()


def binding(root, name, vault, cards_dir, pid, agents, until):
    require(isinstance(pid, str) and pid.strip() and not re.search(r'[\r\n]', pid)
            and agents in (*AGENTS, 'both'), 'invalid binding')
    require((vault is None) == (cards_dir is None), 'supply --vault and --cards-dir together')
    granted = dict(root_id=identity(root), project=name, project_id=pid,
                   agents=agents, until=until, rs_action='grant', targets='log+receipt')
    if vault is not None:
        vault = vault.resolve(strict=True)
        require(local(vault, '.obsidian').is_dir(), 'not a vault')
        require(not re.search(r'[/\\:\[\]"|\r\n]', name), 'invalid project link')
        cards = local(vault, cards_dir)
        require(not any(part.startswith('.') or part.lower() in ('research_log', 'research_specs')
                        for part in cards_dir.split('/')), 'reserved card directory')
        require(cards.parent.is_dir() and (not cards.exists() or cards.is_dir()),
                'invalid card directory or missing parent')
        granted.update(vault_id=identity(vault), cards_dir=cards_dir, targets='log+receipt+cards')
    return granted


def supported():
    return TOOL.is_file() and TOOL.resolve() == TOOL and digest(TOOL) == TOOL_SHA


def head(rows):
    data = json.dumps(sorted(rows, key=lambda row: row['id']), ensure_ascii=False,
                      sort_keys=True, separators=(',', ':')).encode('utf-8')
    return hashlib.sha256(data).hexdigest()


def journal(log, command, event=None, expected=None):
    require(supported(), 'missing or unreviewed sibling research-project-log/scripts/project_log.py')
    opts = ['--expect-head', expected] if command == 'add' else []
    require(command != 'add' or expected, 'missing journal head')
    r = subprocess.run([sys.executable, '-I', '-B', '-X', 'utf8', str(TOOL),
                        '--log', str(log), command, *opts], encoding='utf-8',
                       input=json.dumps(event, ensure_ascii=False), capture_output=True)
    require(r.returncode == 0, r.stderr.strip() or command)
    return r.stdout.strip()


@contextmanager
def lock(log, apply):
    if not apply:
        yield
        return
    p = log/'.research-spec-archive.lock'
    with p.open('x') as f:
        f.write(str(os.getpid()))
    try:
        yield
    finally:
        p.unlink()


def commit(log, rows, event, existing=None):
    if existing:
        require(events(log) == rows, 'journal changed before retry')
    eid = existing or journal(log, 'add', event, head(rows))
    print('event_id=' + eid, file=sys.stderr, flush=True)
    journal(log, 'render')
    validation = journal(log, 'validate')
    saved = read(local(log, 'events/'+eid+'.json'))
    require(all(saved[k] == v for k, v in event.items()), 'journal readback mismatch')
    return dict(event_id=eid, validation=validation, added=not existing)


def verify(root, spec, x):
    """Keep every check. Never synthesize a successful response, or reuse a stale one."""
    r = subprocess.run([sys.executable, '-I', '-B', '-X', 'utf8',
        str(Path(__file__).with_name('validate_spec.py')), 'verify', str(spec),
        '--root', str(root), '--project-id', x['project_id'], '--exp-id', x['exp_id'],
        '--sha256', x['spec_sha256'], '--verbose'], capture_output=True, encoding='utf-8')
    report = decode(r.stdout)
    require(report.get('status') in ('PASS', 'FAIL', 'UNKNOWN') and
            r.returncode == {'PASS': 0, 'FAIL': 1, 'UNKNOWN': 2}[report['status']],
            'invalid verify response')
    expected = dict(project_id=x['project_id'], exp_id=x['exp_id'], revision=x['revision'],
                    action='verify', sha256=x['spec_sha256'])
    if report['status'] == 'UNKNOWN' and set(report) == {'status', 'reason'}:
        # The CLI can report an error before constructing its identity block.
        report.update(expected, identity_source='request')
    require(all(report.get(k) == v for k, v in expected.items()), 'verify identity mismatch')
    checks = report.get('checks', [])
    require(report['status'] != 'PASS' or checks, 'missing checks')
    sources = report.get('source_digests', {})
    require(isinstance(sources, dict) and (report['status'] != 'PASS' or sources),
            'missing evidence digests')
    for row in checks:
        if 'source_sha256' in row:
            require(sources.get(row['source']) == row['source_sha256'], 'check digest mismatch')
    negatives = report.get('negative_sources', {})
    counts = Counter('NEGATIVE' if row['id'] in negatives else row['status'] for row in checks)
    report.update(experiment_id=x['exp_id'], frozen_sha256=x['spec_sha256'], counts=dict(counts))
    payload = (json.dumps(report, ensure_ascii=False, sort_keys=True, indent=2) + '\n').encode()
    sha = hashlib.sha256(payload).hexdigest()
    rel = spec.with_name(f"verify_v{x['revision']}_{sha[:24]}.json").relative_to(root).as_posix()
    print('verify=' + report['status'], file=sys.stderr, flush=True)
    return report, dict(locator=rel, revision=str(x['revision']), sha256=sha), payload


def save_receipt(root, ref, payload, apply):
    p = local(root, ref['locator'])
    action = 'existing' if p.exists() else 'planned'
    if apply and not p.exists():
        with p.open('xb') as f:
            f.write(payload)
            f.flush()
            os.fsync(f.fileno())
        action = 'created'
    if apply or p.exists():
        require(p.is_file() and digest(p) == ref['sha256'], 'receipt changed; will not overwrite')
    if apply:
        print('receipt=' + ref['locator'] + ' ' + action, file=sys.stderr, flush=True)
    return dict(**ref, action=action)


def prepare(root, c, x):
    exp, rev = x['exp_id'], x['revision']
    require(re.fullmatch('[A-Za-z0-9][A-Za-z0-9_-]*', exp) and
            type(rev) is int and rev > 0, 'invalid native ID or revision')
    spec = local(root, f'research_specs/{exp}/spec.v{rev}.md')
    d = front(spec.read_text(encoding='utf-8-sig'))
    require(d['project_id'] == c['project_id'] == x['project_id'] and
            d['exp_id'] == exp and d['revision'] == rev and
            d['tier'] in ('Standard', 'Strict') and d['research_mode'] != 'audit'
            and d['spec_status'] == 'frozen' and digest(spec) == x['spec_sha256'],
            'spec identity, tier or hash mismatch')
    for k in (*FIELDS, 'title'):
        require(x[k].strip() and '<!--' not in x[k], 'missing or unsafe ' + k)
    require(not re.search(r'[\\/:*?"<>|\r\n]', x['title']), 'unsafe title')
    state = x['execution']
    require(state in ('completed', 'failed', 'terminated'), 'not final')
    report = {}
    qc = '未完成验收'
    receipt = None
    payload = None
    evidence = [dict(locator=spec.relative_to(root).as_posix(),
                     revision=str(rev), sha256=x['spec_sha256'])]
    require(TAG not in x['results'], 'reserved decision marker')
    require(isinstance(x['evidence'], list) and (x['evidence'] or state != 'completed'),
            'missing evidence')
    for item in x['evidence']:
        p = local(root, item['locator'])
        require(p.is_file() and digest(p) == item['sha256'], 'changed evidence')
        evidence.append(dict(locator=item['locator'], sha256=item['sha256'], revision=str(rev)))
    if state == 'completed':
        report, receipt, payload = verify(root, spec, x)
        qc = report['status']
    if receipt:
        known = {i['locator']: i['sha256'] for i in evidence}
        sources = {row['source']: row['source_sha256'] for row in report.get('checks', [])
                   if row.get('source_sha256')}
        src = local(root, d['qc_source'])
        if d['qc_source'] not in sources and src.is_file():
            sources[d['qc_source']] = digest(src)
        for locator, sha in sorted(sources.items()):
            require(known.get(locator, sha) == sha, 'source evidence mismatch')
            if locator not in known:
                evidence.append(dict(locator=locator, revision=str(rev), sha256=sha))
        require(not any(i['locator'] == receipt['locator'] for i in evidence), 'duplicate receipt')
        evidence.append(receipt)
    ctx = dict(spec_sha256=x['spec_sha256'], project_id=c['project_id'], exp_id=exp, spec_revision=str(rev),
               research_mode=d['research_mode'], execution=state, qc=qc,
               data=x['data'], limits=x['limits'], conclusion=x['conclusion'],
               rs_archive='1', verification_summary=json.dumps({
                   k:report[k] for k in ('archive_status','stages','negative_sources',
                   'skipped_stages','reason','counts') if k in report}, ensure_ascii=False,
                   sort_keys=True))
    event = dict(type='result' if qc == 'PASS' else 'attempt',
                status='reported' if qc == 'PASS' else 'unresolved',
                title=x['title'], question=x['question'], summary=x['results'],
                next_step=x['next_step'], evidence=evidence, context=ctx)
    # A large manifest stays in the receipt, not in the journal event.
    expected = dict(report.get('source_digests', {}))
    for ref in evidence:
        if ref is not receipt:
            require(expected.setdefault(ref['locator'], ref['sha256']) == ref['sha256'],
                    'conflicting evidence digest')
    return event, receipt, payload, expected


def check_evidence(root, expected):
    for name, sha in expected.items():
        require(digest(local(root, name)) == sha, 'evidence changed: '+name)


def card_files(folder):
    if not folder.exists():
        return
    def fail(error):
        raise error
    for sub, dirs, files in os.walk(folder, onerror=fail):
        for d in dirs:
            local(folder, (Path(sub) / d).relative_to(folder).as_posix())
        for filename in files:
            if filename.lower().endswith('.md'):
                yield local(folder, (Path(sub) / filename).relative_to(folder).as_posix())


def card(folder, c, x, event, eid):
    exp = x['exp_id']
    matches = []
    for p in card_files(folder):
        raw = p.read_bytes()
        text = raw.decode('utf-8-sig').replace('\r\n', '\n')
        head = text.split('\n---\n', 1)[0] if text.startswith('---\n') else ''
        def field(key):
            vals = re.findall('^'+key+r':[ \t]*(.*)$', head, re.M)
            return vals[0].strip().strip('\'"') if len(vals) == 1 else ''
        if field('exp_id').lower() == exp.lower() or re.match(
                re.escape(exp)+r'(_|\.md$| )', p.name, re.I):
            require(field('type') == 'experiment' and field('exp_id') == exp and
                    field('project') == '[['+c['project']+']]' and
                    field('status') in ('进行中','待复核','零结果'), 'card conflict: '+str(p))
            matches.append((p, raw))
    require(len(matches) <= 1, 'duplicate cards')
    ctx = event['context']
    refs = '\n'.join('- '+i['locator']+' · SHA-256 '+i['sha256'] for i in event['evidence'])
    marker = '<!-- research-spec:'+eid+' -->'
    body = f"""{marker}
## {exp} · v{x['revision']} · {ctx['execution']} · {ctx['qc']}

> [!summary]
> {x['conclusion']}
> 依据见下方证据。下一步：{x['next_step']}

### 想验证什么
{x['question']}

### 数据与设置
{x['data']}

### 结果
{x['results']}

### 问题与观察
{x['limits']}

### 结论与下一步
{x['conclusion']}

{x['next_step']}

技术验收记录 {ctx['verification_summary']}

日志事件 {eid}
{refs}
<!-- /research-spec:{eid} -->
"""
    if matches:
        p, raw = matches[0]
        if marker.encode() in raw:
            require(raw.count(marker.encode()) == 1 and
                    body.encode() in raw.replace(b'\r\n', b'\n'), 'archived block changed')
            return p, raw, raw
        return p, raw, raw+b'\n\n'+body.encode()
    header = '\n'.join([
        '---', 'type: experiment', 'exp_id: '+json.dumps(exp),
        'project: '+json.dumps('[['+c['project']+']]', ensure_ascii=False),
        'status: 待复核', 'ai_draft: true', 'created: '+dt.date.today().isoformat(),
        '---', '# '+exp+' '+x['title'], '',
    ])
    return local(folder, exp+'_'+x['title']+'.md'), None, (header+'\n'+body).encode()


def write_card(p, old, new):
    if old == new:
        return 'existing'
    p.parent.mkdir(exist_ok=True)
    if old is None:
        with p.open('xb') as f:
            f.write(new)
    else:
        with tempfile.NamedTemporaryFile(dir=p.parent, delete=False) as f:
            tmp = Path(f.name)
            f.write(new)
        try:
            require(p.read_bytes() == old, 'card edited concurrently')
            os.replace(tmp, p)
        finally:
            tmp.unlink(missing_ok=True)
    require(p.read_bytes() == new, 'card readback failed')
    return 'created' if old is None else 'appended'


def project_ids(root, configured):
    ids = set()
    specs = local(root, 'research_specs')
    if configured is not None:
        require(isinstance(configured, str) and configured.strip(), 'invalid project ID')
        ids.add(configured)
    if specs.is_dir():
        for folder in specs.iterdir():
            if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]*', folder.name):
                continue
            for p in local(specs, folder.name).glob('spec.v*.md'):
                if re.fullmatch(r'spec\.v[1-9][0-9]*\.md', p.name):
                    doc = front(local(folder, p.name).read_text(encoding='utf-8-sig'))
                    ids.add(doc['project_id'])
    return sorted(ids)


def run(a):
    root, log, name, configured = project(a.start)
    rows = events(log)
    c, state = policy(rows)
    ids = [] if a.action == 'revoke' else project_ids(root, configured)
    if a.action != 'revoke' and state == 'granted' and (
            c.get('root_id') != identity(root) or c.get('project') != name
            or c.get('targets') not in ('log+receipt', 'log+receipt+cards')
            or (ids and ids != [c.get('project_id')])):
        state = 'review'
    if a.action == 'discover':
        return dict(root=str(root), project=name, project_ids=ids, log=str(log),
                    policy=state, binding=c, tool_supported=supported())
    journal(log, 'validate')
    if a.action != 'archive':
        if not a.project_id and len(ids) == 1:
            a.project_id = ids[0]
        require(a.source and a.source.strip() and a.project == name, 'need source and exact --project')
        new = dict(rs_action='revoke', root_id=identity(root), project=name)
        if a.action == 'grant':
            require(a.agents and a.project_id and (not ids or ids == [a.project_id]),
                    'need unambiguous project ID and agents')
            require(not a.until or dt.date.fromisoformat(a.until) >= dt.date.today(), 'expired')
            new = binding(root, name, a.vault, a.cards_dir, a.project_id, a.agents, a.until)
            require(state != 'granted' or c == new, 'revoke previous binding first')
        event = dict(type='decision', status='reported', title='实验自动归档权限',
                     summary=TAG+' '+a.action, decision_source=a.source, context=new)
        if (a.action == 'grant' and c == new and state == 'granted') or (
                a.action == 'revoke' and state == 'revoked'):
            prior = next(e for e in reversed(rows) if TAG in e['summary'])
            if not a.apply:
                return dict(existing=prior['id'])
            with lock(log, True):
                require(events(log) == rows, 'journal changed')
                return commit(log, rows, prior, prior['id'])
        if not a.apply:
            return dict(preview=event)
        with lock(log, True):
            require(events(log) == rows, 'journal changed')
            return commit(log, rows, event)
    require(state == 'granted' and a.agent in AGENTS and c['agents'] in (a.agent, 'both'),
            'no active grant for this agent')
    require(not a.cards_dir or a.cards_dir == c.get('cards_dir'), 'card directory changed')
    require(ids == [c['project_id']] and binding(root, name, a.vault, c.get('cards_dir'),
            c['project_id'], c['agents'], c['until']) == c, 'project binding changed')
    require(a.input, 'need --input')
    x = read(a.input)
    event, receipt, payload, expected = prepare(root, c, x)
    folder = local(a.vault.resolve(strict=True), c['cards_dir']) if a.vault else None
    with lock(log, a.apply):
        require(events(log) == rows, 'journal changed')
        old = [r for r in rows if (r['type'] == event['type'] or
               (receipt and r.get('context', {}).get('rs_archive') and
                r.get('context', {}).get('execution') == 'completed')) and
               event_exp(r) == x['exp_id'] and
               r.get('context', {}).get('spec_revision') in (None, str(x['revision']))]
        require(len(old) <= 1, 'multiple events, review')
        eid = old[0]['id'] if old else None
        if eid:
            require(all(old[0].get(k) == v for k,v in event.items()) and
                    not any(r.get('corrects') == eid for r in rows), 'event conflict or correction')
        plan = card(folder, c, x, event, eid or 'preview') if folder else None
        check_evidence(root, expected)
        require(project(root) == (root, log, name, configured), 'project metadata changed')
        require(events(log) == rows and policy(rows) == (c, 'granted'), 'authorization changed')
        stored = save_receipt(root, receipt, payload, a.apply) if receipt else None
        if not a.apply:
            return dict(preview=event, card=str(plan[0]) if plan else None, existing=eid,
                        receipt=stored)
        try:
            if receipt:
                check_evidence(root, expected)
                check_evidence(root, {receipt['locator']: receipt['sha256']})
            require(project(root) == (root, log, name, configured), 'project metadata changed')
            require(policy(rows) == (c, 'granted'), 'authorization expired')
            result = commit(log, rows, event, eid)
        except Exception as exc:
            raise RuntimeError('journal incomplete; check receipt and event_id before retry: '
                               + str(exc)) from exc
        result.update(receipt=stored, qc=event['context']['qc'], card=None, action='disabled')
        if plan:
            try:
                require(policy(events(log)) == (c, 'granted'), 'authorization changed')
                require(binding(root, name, a.vault, c['cards_dir'], c['project_id'],
                                c['agents'], c['until']) == c, 'binding changed')
                p, before, after = card(folder, c, x, event, result['event_id'])
                require((p, before) == plan[:2], 'card changed; retry')
                result.update(card=str(p), action=write_card(p, before, after))
            except Exception as exc:
                result.update(action='pending', reason=str(exc))
                print(json.dumps(result, ensure_ascii=False), file=sys.stderr, flush=True)
                raise RuntimeError('journal committed, card pending; retry same input') from exc
        return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('action', choices=['discover','grant','revoke','archive'])
    parser.add_argument('--start', type=Path, default=Path.cwd())
    parser.add_argument('--project')
    parser.add_argument('--project-id')
    parser.add_argument('--vault', type=Path, help='Explicit vault root for card mode only')
    parser.add_argument('--cards-dir', help='Vault-relative folder, forward slashes')
    parser.add_argument('--agents', choices=(*AGENTS, 'both'))
    parser.add_argument('--until', default='')
    parser.add_argument('--source')
    parser.add_argument('--agent', choices=AGENTS)
    parser.add_argument('--input', type=Path)
    parser.add_argument('--apply', action='store_true')
    try:
        print(json.dumps(run(parser.parse_args()), ensure_ascii=False, indent=2))
    except Exception as exc:
        parser.exit(2, 'STOP: '+str(exc)+'\n')
