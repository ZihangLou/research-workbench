"""Run both native CLIs, then read their exact output using the workbench core."""
import json
import sys
import tempfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root/'skills/research-spec/tests'))
from archive_smoke import frozen, invoke, read, script, sha, tool, write


def snapshot(folder):
    import subprocess
    output = subprocess.run(['node', str(root/'tools/snapshot.mjs'), str(folder)],
                            capture_output=True, encoding='utf-8', check=True)
    return json.loads(output.stdout)


def check(folder):
    log = folder/'research_log'
    args = [tool, '--log', log]
    invoke(*args, 'init', '--project', 'check', '--project-id', 'check')
    assert snapshot(folder)['stats']['events'] == 0
    invoke(script, 'grant', '--start', folder, '--project', 'check', '--source', 'test',
           '--project-id', 'check', '--agents', 'codex', '--apply')
    payload = folder/'input.json'
    for exp, verdict in [('A_1','PASS'), ('A-1','FAIL'), ('T3','UNKNOWN'), ('T4','NEGATIVE')]:
        spec = frozen(folder, exp, negative=verdict=='NEGATIVE')
        proof = dict(locator=spec['file'], sha256=spec['sha256'], revision='1')
        context = dict(action='freeze', project_id='check', exp_id=exp,
                       spec_revision='1', frozen_sha256=spec['sha256'])
        write(payload, dict(type='decision', status='verified', title='freeze',
              summary='check', decision_source='test', verification='sha256',
              context=context, evidence=[proof]))
        invoke(*args, 'add', '--input', payload)
        qc = folder/'outputs'/exp/'qc.json'
        qc.parent.mkdir(parents=True)
        data = dict(spec=dict(sha256=spec['sha256']), protected_inputs_changed=int(verdict=='FAIL'))
        if verdict == 'UNKNOWN':
            data.pop('protected_inputs_changed')
        if verdict == 'NEGATIVE':
            obs = qc.with_name('first.json')
            write(obs, dict(spec=data['spec'], isolation_ok=True, value=-1))
            data.update(negative_results=dict(first_post=dict(source_sha256=sha(obs),
                        reason='test')), downstream_auto_approved=False, skipped_stages=['next'])
        write(qc, data)
        write(payload, dict(project_id='check', exp_id=exp, revision=1, spec_sha256=spec['sha256'],
              title='check', question='q', data='d', results='r', limits='l', conclusion='c',
              next_step='n', execution='completed',
              evidence=[dict(locator=qc.relative_to(folder).as_posix(), sha256=sha(qc))]))
        result = json.loads(invoke(script, 'archive', '--start', folder, '--input', payload,
                                  '--agent', 'codex', '--apply'))
        path = folder/result['receipt']['locator']
        record = read(path)
        assert record['source_digests'][qc.relative_to(folder).as_posix()] == sha(qc)
        full = snapshot(folder)
        assert not full['warnings'], full['warnings']
        d = next(doc for doc in full['docs'] if doc['exp']==exp)
        assert d['freezePath'] and d['sha']==spec['sha256']
        assert d['verifyPath']==result['receipt']['locator'] and d['verifyStatus']==record['status']
        assert d['verifyStatus']==('PASS' if verdict=='NEGATIVE' else verdict)
        if verdict=='NEGATIVE':
            assert d['counts']['NEGATIVE']==1 and '负结果' in d['qc'] and 'next' in d['trace']
            assert any(c.get('negative') and c['status']=='FAIL' for c in d['checks'])
        print('PASS native → plugin', verdict)
    invoke(*args, 'validate')
    assert full['stats']['events']==9 and full['stats']['pass']==2 and full['stats']['frozen']==4
    path.write_bytes(path.read_bytes()+b' ')
    changed = snapshot(folder)
    assert changed['warnings'] and changed['stats']['pass']==1
    path.unlink()
    missing = snapshot(folder)
    doc = next(d for d in missing['docs'] if d['exp']=='T4')
    assert not doc['verifyStatus'] and '验收摘要' in doc['trace']
    print('PASS modified or missing receipt cannot produce PASS from a summary')


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Tests require Python assertions')
    with tempfile.TemporaryDirectory() as tmp:
        check(Path(tmp).resolve())
