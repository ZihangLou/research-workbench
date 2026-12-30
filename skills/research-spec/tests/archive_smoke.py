"""Offline contract checks. Only ephemeral technical inputs in a fresh temporary area."""
from argparse import Namespace
from contextlib import redirect_stderr
from datetime import datetime
import hashlib
from io import StringIO
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest.mock import patch

skill = Path(__file__).resolve().parents[1]
script = skill/'scripts/archive.py'
tool = skill.parent/'research-project-log/scripts/project_log.py'
validator = skill/'scripts/validate_spec.py'
sys.path.insert(0, str(skill/'scripts'))
import archive


def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def read(p):
    return json.loads(p.read_text(encoding='utf-8'))


def write(p, data):
    p.write_text(json.dumps(data), encoding='utf-8')


def invoke(*args, fail=False):
    r = subprocess.run([sys.executable, '-X', 'utf8', '-B', *map(str, args)],
                       capture_output=True, encoding='utf-8')
    if (r.returncode != 0) != fail:
        raise RuntimeError(str(args)+'\n'+r.stdout+r.stderr)
    return r.stderr if fail else r.stdout


def frozen(root, exp, negative=False):
    raw = (skill/'assets/spec-template.md').read_text(encoding='utf-8')
    for a, b in [('REPLACE_PROJECT', 'check'), ('REPLACE_ID', exp), ('REPLACE_RUN', exp),
                 ('REPLACE_', 'test_')]:
        raw = raw.replace(a, b)
    if exp == 'T6':
        for name in ('target.bin', 'reference.bin', 'member.bin'):
            (root/name).write_bytes(b'123')
        write(root/'manifest.json', {'member.bin': sha(root/'member.bin')})
        raw = raw.replace('checks:\n', '''checks:
  - id: direct
    name: direct
    source: target.bin
    operator: sha256
    expected: "@reference.bin"
    severity: blocking
    on_failure: pause
  - id: inventory
    name: inventory
    source: manifest.json
    operator: manifest
    expected: true
    severity: blocking
    on_failure: pause
''')
    if negative:
        raw = raw.replace('tier: Standard', 'tier: Strict').split('checks:\n')[0]
        raw += 'stages:\n  first: []\n  next: ["first"]\nchecks:\n'
        for stage in ('first', 'next'):
            for phase in ('pre', 'post'):
                pre = phase == 'pre'
                raw += ('  - id: '+stage+'_'+phase+'\n    name: check\n    applies_to: '+stage+
                        '\n    phase: '+phase+'\n    source: outputs/'+exp+'/'+stage+'.json\n'+
                        ('    path: isolation_ok\n    operator: eq\n    expected: true\n' if pre else
                         '    path: value\n    operator: gt\n    expected: 0\n')+
                        '    severity: blocking\n    on_failure: '+
                        ('pause' if pre else 'record_negative')+'\n')
        raw += '---\n# check\n'
    inp = root/'draft.md'
    inp.write_text(raw, encoding='utf-8')
    opts = ['--root', root, '--project-id', 'check', '--exp-id', exp]
    check = json.loads(invoke(validator, 'lint', inp, *opts))
    saved = json.loads(invoke(validator, 'save', inp, *opts))
    final = json.loads(invoke(validator, 'freeze', root/saved['file'], *opts,
                              '--sha256', check['sha256']))
    assert final['sha256'] == sha(root/final['file'])
    return final


def exercise(td):
    root, vault = td/'r', td/'v'
    log = root/'research_log'
    invoke(tool, '--log', log, 'init', '--project', '技术检查', '--project-id', 'check')
    old = root/'.agents/skills/research-project-log/scripts/project_log.py'
    old.parent.mkdir(parents=True)
    old.write_text('raise RuntimeError("project code must never run")', encoding='utf-8')
    (vault/'.obsidian').mkdir(parents=True)
    folder = vault/'cards'
    inp = root/'archive.json'
    auth = ['--project', '技术检查', '--source', 'test']
    grant = [*auth, '--agents', 'both', '--project-id', 'check']
    options = ['--input', inp, '--agent', 'codex']

    def call(action, *args, fail=False):
        out = invoke(script, action, '--start', log, *args, fail=fail)
        return out if fail else json.loads(out)

    def count():
        return len(list((log/'events').glob('*.json')))

    def inputs(exp, state='PASS'):
        spec = frozen(root, exp, negative=state=='NEGATIVE')
        qc = root/'outputs'/exp/'qc.json'
        qc.parent.mkdir(parents=True)
        obj = dict(protected_inputs_changed=int(state=='FAIL'), spec=dict(sha256=spec['sha256']))
        if state == 'NEGATIVE':
            evidence = qc.with_name('first.json')
            write(evidence, dict(spec=obj['spec'], isolation_ok=True, value=-1))
            obj.update(negative_results=dict(first_post=dict(source_sha256=sha(evidence),
                       reason='check')), downstream_auto_approved=False, skipped_stages=['next'])
        if state == 'UNKNOWN':
            obj = {}
        write(qc, obj)
        x = dict(project_id='check', exp_id=exp, revision=1, spec_sha256=spec['sha256'],
                 title='检查', question='q', data='d', results='r', limits='l',
                 conclusion='c', next_step='n', execution='completed',
                 evidence=[dict(locator=qc.relative_to(root).as_posix(), sha256=sha(qc))])
        write(inp, x)
        return x, qc

    def receipt(result, x):
        row = read(log/'events'/(result['event_id']+'.json'))
        assert datetime.fromisoformat(row['timestamp'].replace('Z', '+00:00')).tzinfo
        ref = result['receipt']
        path = root/ref['locator']
        assert ref['sha256'] == sha(path)
        assert {k:ref[k] for k in ('locator','revision','sha256')} in row['evidence']
        raw = read(path)
        assert raw['action'] == 'verify' and raw['project_id'] == x['project_id']
        assert raw['exp_id'] == raw['experiment_id'] == x['exp_id']
        assert raw['sha256'] == raw['frozen_sha256'] == x['spec_sha256']
        assert raw['revision'] == x['revision'] and raw['checks']
        assert result['qc'] == row['context']['qc'] == raw['status']
        context = json.loads(row['context']['verification_summary'])
        assert context['counts'] == raw['counts']
        assert row['status'] == ('reported' if raw['status']=='PASS' else 'unresolved')
        assert row['type'] == ('result' if raw['status']=='PASS' else 'attempt')
        return path, raw

    info = call('discover')
    assert info['project_ids'] == ['check'] and info['tool_supported']
    with patch.object(archive, 'TOOL', old):
        assert not archive.supported()
    x, qc = inputs('T1')
    call('archive', *options, '--apply', fail=True)
    call('grant', *grant[:-1], 'wrong', '--apply', fail=True)
    call('grant', *grant, '--vault', vault, '--cards-dir', '../r', '--apply', fail=True)
    call('grant', *grant, '--vault', vault, '--cards-dir', '.obsidian', '--apply', fail=True)
    assert call('grant', *grant)['preview']['context']['targets'] == 'log+receipt'
    assert count() == 0
    grant_id = call('grant', *grant, '--apply')['event_id']
    assert not call('grant', *grant, '--apply')['added']
    decision = read(log/'events'/(grant_id+'.json'))
    assert archive.policy([dict(decision, status='proposal')])[1] == 'review'
    assert archive.policy([decision, dict(summary='', corrects=grant_id)])[1] == 'review'
    granted = decision['context']
    assert str(root) not in granted.values()
    preview = call('archive', *options)
    assert preview['preview']['context']['qc'] == 'PASS' and count() == 1
    assert not (root/preview['receipt']['locator']).exists() and not folder.exists()
    print('PASS project metadata, trusted sibling, grant, traversal rejection and read-only preview')

    first = call('archive', *options, '--apply')
    assert first['action'] == 'disabled' and not folder.exists() and first['added']
    path, raw = receipt(first, x)
    assert raw['status'] == 'PASS'
    original = path.read_bytes()
    protected = [path, log/'events'/(first['event_id']+'.json'), root/'research_specs/T1/spec.v1.md']
    before = [(sha(p), p.stat().st_mtime_ns) for p in protected]
    retry = call('archive', *options, '--apply')
    assert count() == 2 and not retry['added'] and retry['receipt']['action'] == 'existing'
    assert [(sha(p), p.stat().st_mtime_ns) for p in protected] == before
    path.write_bytes(b'{}')
    assert 'will not overwrite' in call('archive', *options, '--apply', fail=True)
    assert path.read_bytes() == b'{}' and count() == 2
    path.write_bytes(original)
    write(qc, {})
    call('archive', *options, '--apply', fail=True)
    print('PASS lint, save, freeze, verify, immutable log and digest-bound receipt, evidence drift')

    for exp, state in [('T2', 'FAIL'), ('T3', 'UNKNOWN'), ('T4', 'NEGATIVE')]:
        x, qc = inputs(exp, state)
        result = call('archive', *options, '--apply')
        path, raw = receipt(result, x)
        if state == 'NEGATIVE':
            assert raw['status'] == 'PASS' and raw['archive_status'] == 'WITH_NEGATIVE_RESULTS'
            assert raw['skipped_stages'] == ['next'] and 'first_post' in raw['negative_sources']
            assert raw['counts']['NEGATIVE'] == 1 and raw['counts'].get('FAIL', 0) == 0
            assert any(r['id']=='first_post' and r['status']=='FAIL' for r in raw['checks'])
        else:
            assert raw['status'] == state
            if state == 'FAIL':
                previous = count()
                write(qc, dict(protected_inputs_changed=0, spec=dict(sha256=x['spec_sha256'])))
                x['evidence'][0]['sha256'] = sha(qc)
                write(inp, x)
                assert 'event conflict' in call('archive', *options, '--apply', fail=True)
                assert count() == previous and read(path)['status'] == 'FAIL'
    x.update(execution='terminated', evidence=[])
    write(inp, x)
    outcome = call('archive', *options, '--apply')
    assert outcome['receipt'] is None
    assert read(log/'events'/(outcome['event_id']+'.json'))['type'] == 'attempt'
    print('PASS FAIL, UNKNOWN, strict negative result with skipped branch, termination without verify')

    call('revoke', *auth, '--apply')
    call('archive', *options, '--apply', fail=True)
    call('grant', *grant, '--vault', vault, '--cards-dir', 'cards', '--apply')
    x, qc = inputs('T5')
    call('archive', *options, '--apply', fail=True)
    options += ['--vault', vault]
    previous = count()
    args = Namespace(start=root, action='archive', agent='codex', vault=vault,
                     cards_dir=None, input=inp, apply=True)
    buf = StringIO()
    with patch.object(archive, 'write_card', side_effect=OSError('test')), redirect_stderr(buf):
        try:
            archive.run(args)
        except RuntimeError as exc:
            assert 'journal committed, card pending' in str(exc)
        else:
            raise AssertionError('expected partial failure')
    partial = json.loads(buf.getvalue().splitlines()[-1])
    assert partial['action'] == 'pending' and count() == previous + 1
    repaired = call('archive', *options, '--apply')
    p = Path(repaired['card'])
    assert repaired['action']=='created' and repaired['event_id'] == partial['event_id']
    assert count() == previous + 1 and not repaired['added']
    summary = [skill/'scripts/handoff.py','--start',qc.parent,'--exp-id','T5','--card',p,'--json']
    found = json.loads(invoke(*summary))
    assert found['state']=='RECORDED' and found['card']=='LINKED' and not found['launch_allowed']
    assert found['archive']['event']==repaired['event_id']
    missing = json.loads(invoke(*summary[:-2],p.with_name('missing.md'),'--json'))
    assert missing['state']=='CARD_PENDING'
    print('PASS optional cards, partial commit, same-event repair and read-only handoff')

    original = p.read_bytes()+b'\nManual'
    p.write_bytes(original)
    options[3] = 'antigravity'
    assert call('archive', *options, '--apply')['action'] == 'existing' and p.read_bytes() == original
    other = p.with_name('duplicate.md')
    other.write_bytes(original)
    call('archive', *options, '--apply', fail=True)
    other.unlink()
    x.update(execution='failed', evidence=[], results='failed')
    write(inp, x)
    result = call('archive', *options, '--apply')
    assert result['action']=='appended' and p.read_bytes().startswith(original)
    (log/'.research-spec-archive.lock').touch()
    call('archive', *options, '--apply', fail=True)
    (log/'.research-spec-archive.lock').unlink()
    call('revoke', *auth, '--apply')
    call('archive', *options, '--apply', fail=True)
    assert call('discover')['policy'] == 'revoked'
    print('PASS manual content, duplicate conflict, cross-agent retry, failure, lock and revoke')

    call('grant', *grant, '--apply')
    x, qc = inputs('T6')
    previous = count()
    args.vault = None
    original_save = archive.save_receipt
    original_journal = archive.journal

    def change_after_save(*params):
        saved = original_save(*params)
        record = read(root/saved['locator'])
        assert record['status'] == 'PASS'
        assert all(record['source_digests'][key] == sha(root/key) for key in
                   ('manifest.json', 'member.bin', 'target.bin', 'reference.bin'))
        (root/'member.bin').write_bytes(b'456')
        return saved

    def race_before_add(log, cmd, event=None, expected=None):
        if cmd == 'add':
            assert expected == archive.head(archive.events(log))
            other = root/'revoke.json'
            write(other, dict(type='decision', status='reported', title='stop',
                              summary=archive.TAG+' revoke', decision_source='test',
                              context=dict(rs_action='revoke')))
            invoke(tool, '--log', log, 'add', '--input', other)
        return original_journal(log, cmd, event, expected)

    def interrupted(field, wrapper, message):
        with patch.object(archive, field, wrapper), redirect_stderr(StringIO()):
            try:
                archive.run(args)
            except RuntimeError as exc:
                assert message in str(exc), exc
            else:
                raise AssertionError('stale archive must fail')

    interrupted('save_receipt', change_after_save, 'evidence changed: member.bin')
    assert count() == previous
    (root/'member.bin').write_bytes(b'123')
    interrupted('journal', race_before_add, 'journal head changed')
    assert count() == previous + 1 and call('discover')['policy'] == 'revoked'
    assert not any(e.get('context', {}).get('exp_id')=='T6' for e in archive.events(log))
    call('archive', *options[:4], '--apply', fail=True)
    print('PASS manifest member drift and concurrent revoke between verification and add')


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Tests require Python assertions')
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp).resolve())
