"""Offline fixtures only. Run: python -B -X utf8 -m unittest discover -s tests."""
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import tempfile
import unittest

SKILL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SKILL/'scripts'))

from handoff import compact
import local_probe
from recovery import assess
from status import inspect


def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def write(p, data):
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')
    return p


def tree(root):
    return {str(p.relative_to(root)): (p.stat().st_mtime_ns, sha(p)) if p.is_file() else None
            for p in root.rglob('*')}


class Fixture(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()/'tmp'
        self.log = self.root/'research_log'
        write(self.log/'project.json', dict(project='unit',schema_version=1))
        (self.log/'events').mkdir()
        self.spec = self.root/'research_specs/EXP-01/spec.v1.md'
        self.spec.parent.mkdir(parents=True)
        self.template = (SKILL/'assets/spec-template.md').read_text(encoding='utf-8')
        for a,b in [('REPLACE_PROJECT','unit'),('REPLACE_ID','EXP-01'),('spec_status: draft','spec_status: frozen'),
                    ('REPLACE_RUN','sim'),('REPLACE_','Test')]:
            self.template = self.template.replace(a,b)
        self.spec.write_text(self.template, encoding='utf-8')
        self.qc = self.root/'outputs/sim/qc.json'
        self.seq = 0
        self.bind = dict(project_id='unit',exp_id='EXP-01',spec_revision='1',spec_sha256=sha(self.spec))
        self.freeze = self.event(type='decision',decision_source='fixture freeze',
                                 evidence=[dict(locator='research_specs/EXP-01/spec.v1.md',
                                                sha256=sha(self.spec))])

    def event(self, context=None, **kwargs):
        self.seq += 1
        ts = datetime(2020,1,1,tzinfo=timezone.utc)+timedelta(seconds=self.seq)
        e = dict(timestamp=ts.isoformat(),id=f'e{self.seq}',type='note',title='unit',status='reported',
                 summary='fixture',context=dict(self.bind) if context is None else context)
        e.update(kwargs)
        write(self.log/'events'/(e['id']+'.json'),e)
        return e['id']

    def run_info(self, **kwargs):
        ctx = dict(self.bind,rs_run_id='r1',rs_host=platform.node(),rs_stage='run')
        ctx.update(kwargs)
        return ctx

    def artifact(self, rel, role, digest=None):
        p = self.root/rel
        return self.event(evidence=[dict(detail=role,locator=rel,sha256=digest or sha(p))])

    def job(self, key, state, exp='EXP-01'):
        return self.event(context=dict(exp_id=exp), type='task', task=dict(key=key,state=state))

    def status(self, **kwargs):
        r = assess(inspect(self.spec.parent, **kwargs))
        self.assertIs(r['launch_allowed'],False)
        return r

    def cli(self,*args):
        return subprocess.run([sys.executable,'-X','utf8','-B',str(SKILL/'scripts/handoff.py'),
                               '--start',str(self.spec.parent),*map(str,args)],
                              encoding='utf-8',capture_output=True,timeout=15)

    def test_unknown_and_no_writes(self):
        before = tree(self.root)
        self.assertEqual(self.status()['state'],'UNKNOWN')
        r = self.cli('--json')
        self.assertEqual(r.returncode,2,r.stderr)
        self.assertEqual(json.loads(r.stdout)['runtime'],'UNKNOWN')
        self.assertEqual(before,tree(self.root))

    def test_missing_frozen_spec(self):
        self.spec.unlink()
        self.assertEqual(self.status()['state'],'UNKNOWN')

    def test_sha_mismatch_and_wrong_project(self):
        self.assertEqual(self.status(project_id='other')['state'],'CONFLICT')
        self.assertEqual(self.status(receipt='0'*64)['state'],'CONFLICT')
        self.spec.write_bytes(self.spec.read_bytes()+b' ')
        self.assertEqual(self.status()['state'],'CONFLICT')

    def test_new_version_needs_receipt(self):
        self.spec.with_name('spec.v2.md').write_text(self.template.replace('revision: 1','revision: 2'))
        self.assertEqual(self.status()['spec']['binding'],'UNCONFIRMED')

    def test_unrelated_latest_and_old_index(self):
        self.job('train','active')
        self.event(context=dict(exp_id='EXP-09'))
        (self.log/'CURRENT.md').write_text('# stale index\n- stale | active | old')
        r = self.status()
        self.assertEqual(r['exp_id'],'EXP-01')
        self.assertEqual(len(r['pending']),1)

    def test_ambiguity(self):
        self.job('t1','active')
        self.job('t2','blocked','EXP-02')
        self.assertEqual(self.status()['state'],'AMBIGUOUS')
        self.assertEqual(self.status(exp_id='EXP-02')['state'],'HOLD')
        self.assertEqual(self.status(exp_id='EXP-01')['state'],'UNKNOWN')

    def test_corrections(self):
        note = self.event(context=dict(self.bind,rs_stop='review'))
        self.event(type='correction',corrects=note,title='补充说明',context={})
        self.assertEqual(self.status()['state'],'HOLD')
        self.event(type='correction',corrects=note,context=dict(self.bind,rs_stop='cleared'),
                   decision_source='fixture')
        self.assertEqual(self.status()['state'],'CONFLICT')

    def test_scoped_release(self):
        note = self.event(context=dict(self.bind,rs_stop='stop'))
        self.event(type='correction',corrects=note,context=dict(self.bind,rs_stop='cleared'),
                   decision_source='fixture')
        self.assertFalse(self.status()['stops'])
        self.event(context={'rs_stop':'pause'})
        self.assertEqual(self.status()['state'],'HOLD')

    def test_bad_history(self):
        self.event(type='correction',corrects='e3')
        self.event(type='correction',corrects='e2')
        r = self.cli('--verbose')
        self.assertEqual(json.loads(r.stdout)['state'],'UNKNOWN')
        self.assertFalse(r.stderr)

    def test_bounded_default(self):
        for i in range(60):
            self.job('unit'+str(i),'active')
        self.event(title='A'*5000,summary='secret'*1000)
        txt = compact(self.status())
        self.assertNotIn('secret',txt)
        self.assertLess(len(txt),800)
        self.assertLessEqual(len(txt.splitlines()),13)

    def test_qc_binding_not_verify(self):
        write(self.qc,dict(spec=dict(sha256=sha(self.spec)),protected_inputs_changed=9))
        self.assertEqual(self.status()['state'],'OUTPUTS_FOUND')
        write(self.qc,dict(spec=dict(sha256='a'*64)))
        self.assertEqual(self.status()['state'],'CONFLICT')
        write(self.qc,{})
        self.assertEqual(self.status()['state'],'UNKNOWN')

    def test_evidence_safety_and_budget(self):
        p = write(self.root/'input.json',dict(values=[1,2,3]))
        self.artifact('input.json','rs:input')
        self.assertEqual(self.status()['matches']['rs:input'],1)
        write(p,dict(values=[2,3,4]))
        self.assertEqual(self.status()['state'],'CONFLICT')
        big = self.root/'large.bin'
        big.write_bytes(b'A'*(1024*1024+1))
        self.artifact('large.bin','rs:checkpoint')
        self.assertEqual(self.status(max_mib=1)['artifacts'][-1]['state'],'OVER_BUDGET')
        self.event(evidence=[dict(detail='rs:output',locator='../other.json',sha256='1'*64)])
        self.assertEqual(self.status()['artifacts'][-1]['state'],'UNREADABLE')

    @unittest.skipUnless(sys.platform in ('win32','linux'), 'Windows and Linux only')
    def test_identity_and_pid_reuse(self):
        pid = os.getpid()
        self.event(context=self.run_info(rs_pid=str(pid),rs_token=local_probe.token(pid)))
        self.assertEqual(self.status()['state'],'RUNNING')
        self.event(context=self.run_info(rs_pid=str(pid),rs_token='bad'))
        self.assertEqual(self.status()['state'],'CONFLICT')

    def test_no_token(self):
        self.event(context=self.run_info(rs_pid=str(os.getpid())))
        self.assertEqual(self.status()['runtime'],'UNKNOWN')

    def remote(self, age=15, **kw):
        snap = dict(project_id='unit',exp_id='EXP-01',revision=1,spec_sha256=sha(self.spec),
                    run_id='r1',stage='run',host='compute',job_id='job1',state='RUNNING',
                    observed_at=(datetime.now(timezone.utc)-timedelta(seconds=age)).isoformat())
        snap.update(kw)
        return write(self.root/'obs.json',snap)

    def test_remote(self):
        self.event(context=self.run_info(rs_host='compute',rs_job_id='job1'))
        self.assertEqual(self.status()['runtime'],'UNKNOWN')
        for t in (301,-30):
            self.assertEqual(self.status(snapshot=self.remote(t))['runtime'],'UNKNOWN')
        self.assertEqual(self.status(snapshot=self.remote(job_id='no'))['state'],'CONFLICT')
        self.assertEqual(self.status(snapshot=self.remote(state='QUEUED'))['state'],'QUEUED')
        r = self.status(snapshot=self.remote(done=8,total=10))
        self.assertIn('8/10',compact(r))
        self.assertEqual(r['state'],'RUNNING')
        self.event(context=dict(self.bind,rs_stop='pause'))
        self.assertEqual(self.status(snapshot=self.remote())['state'],'HOLD')

    def test_exit_with_checkpoint(self):
        self.event(context=self.run_info(rs_host='compute',rs_job_id='job1'))
        write(self.root/'ckpt.json',{'id':3})
        self.artifact('ckpt.json','rs:checkpoint')
        r = self.status(snapshot=self.remote(state='EXITED'))
        self.assertEqual(r['state'],'PROCESS_EXITED')
        self.assertIn('检查点',r['next'])

    def strict(self):
        raw = self.template.split('checks:')[0].replace('tier: Standard','tier: Strict')
        raw += 'stages:\n  fit: []\n  predict: ["fit"]\nchecks:\n'
        for stage in ('fit','predict'):
            for phase in ('pre','post'):
                name = 'isolation_ok' if phase=='pre' else 'artifacts_ready'
                raw += f'''  - id: {stage}_{phase}
    name: {name}
    source: outputs/{stage}_{phase}.json
    path: {name}
    operator: eq
    expected: true
    severity: blocking
    on_failure: pause
    applies_to: {stage}
    phase: {phase}
'''
        self.spec.write_text(raw+'---\n# Fixture\n',encoding='utf-8')
        self.bind['spec_sha256'] = sha(self.spec)
        write(self.log/'events/e1.json',dict(id='e1',timestamp='2020-01-01T00:00:01Z',
              type='decision',context=self.bind,title='冻结',summary='fixture',
              decision_source='fixture',status='reported'))
        for phase in ('pre','post'):
            write(self.root/f'outputs/fit_{phase}.json',
                  dict(isolation_ok=True,artifacts_ready=True,spec={'sha256':sha(self.spec)}))

    def test_true_strict_gate(self):
        self.strict()
        r = subprocess.run([sys.executable,'-X','utf8','-B',str(SKILL/'scripts/validate_spec.py'),
                           'gate',str(self.spec),'--stage','fit','--phase','post','--root',
                           str(self.root),'--project-id','unit','--exp-id','EXP-01',
                           '--sha256',sha(self.spec)],capture_output=True,text=True,
                           encoding='utf-8',timeout=15)
        self.assertEqual(r.returncode,0,r.stdout+r.stderr)
        write(self.root/'gate.json',json.loads(r.stdout))
        self.artifact('gate.json','rs:gate')
        report = self.status()
        self.assertEqual(report['gates'],{'fit.post':'PASS_RECORDED'})
        self.assertEqual(report['post_found'],['fit'])
        self.assertNotEqual(report['state'],'RECORDED')
        self.event(type='decision',context=dict(self.bind,rs_approval='fit'),decision_source='fixture')
        self.assertEqual(self.status()['approvals'][0]['scope'],'fit')
        json_gate = subprocess.run([sys.executable,'-X','utf8','-B',str(SKILL/'scripts/validate_spec.py'),
                            'gate',str(self.spec),'--stage','fit','--phase','post','--root',
                            str(self.root),'--project-id','unit','--exp-id','EXP-01',
                            '--sha256',sha(self.spec),'--verbose'],capture_output=True,
                            encoding='utf-8',timeout=15)
        write(self.root/'full-gate.json',json.loads(json_gate.stdout))
        self.artifact('full-gate.json','rs:gate')
        self.assertEqual(self.status()['gates']['fit.post'],'PASS_RECORDED_WITH_HASH')
        source = self.root/'outputs/fit_pre.json'
        backup = source.read_bytes()
        write(source,dict(spec={'sha256':sha(self.spec)},isolation_ok=False))
        self.assertEqual(self.status()['state'],'CONFLICT')
        source.write_bytes(backup)
        (self.root/'outputs/fit_post.json').unlink()
        self.assertEqual(self.status()['state'],'UNKNOWN')

    def test_strict_hold(self):
        self.strict()
        write(self.root/'fail.json',dict(action='gate',stage='fit',phase='post',exp_id='EXP-01',
              revision=1,project_id='unit',sha256=sha(self.spec),status='FAIL'))
        self.artifact('fail.json','rs:gate')
        self.assertEqual(self.status()['state'],'HOLD')

    def archived(self, kind='result', **summary):
        write(self.qc,dict(spec={'sha256':sha(self.spec)}))
        ctx = dict(self.bind, rs_archive='0.6',execution='completed' if kind=='result' else 'failed',
                   qc='PASS' if kind=='result' else '未完成验收',verification_summary=json.dumps(summary))
        return self.event(type=kind,context=ctx,evidence=[
            dict(locator='research_specs/EXP-01/spec.v1.md',sha256=sha(self.spec)),
            dict(locator='outputs/sim/qc.json',sha256=sha(self.qc))])

    def test_archived_attempt(self):
        self.archived('attempt')
        self.assertEqual(self.status()['state'],'ATTEMPT')

    def test_negative(self):
        self.strict()
        self.archived(archive_status='WITH_NEGATIVE_RESULTS',negative_sources={'fit_post':'a'*64},
                      skipped_stages=['predict'],stages={'fit':'NEGATIVE','predict':'BLOCKED'})
        r = self.status()
        self.assertEqual(r['state'],'NEGATIVE_RECORDED')
        self.assertEqual(r['archive']['skipped'],['predict'])

    def test_card_repair_boundary(self):
        eid = self.archived()
        self.assertEqual(self.status()['state'],'RECORDED')
        card = self.root/'card.md'
        self.assertEqual(self.status(card=card)['state'],'CARD_PENDING')
        note = '---\ntype: experiment\nexp_id: EXP-01\nproject: "[[unit]]"\n---\n'
        body = f'<!-- research-spec:{eid} -->\n{sha(self.spec)}\n<!-- /research-spec:{eid} -->\n'
        card.write_text(note+body,encoding='utf-8')
        before = tree(self.root)
        self.assertEqual(self.status(card=card)['card'],'LINKED')
        self.assertEqual(before,tree(self.root))
        card.write_text(note+body+body,encoding='utf-8')
        self.assertEqual(self.status(card=card)['state'],'CONFLICT')

    def test_fake_archive_note_and_incomplete_result(self):
        self.event(context=dict(self.bind,rs_archive='0.6'))
        self.assertEqual(self.status()['state'],'UNKNOWN')
        self.assertFalse(self.status()['archives'])
        self.event(type='result',context=dict(self.bind,rs_archive='0.6',qc='PASS',execution='completed'),
                   evidence=[dict(locator='research_specs/EXP-01/spec.v1.md',sha256=sha(self.spec))])
        self.assertEqual(self.status()['state'],'UNKNOWN')

    def test_mixed_history(self):
        first = self.archived()
        second = self.archived('attempt')
        report = self.status()
        self.assertEqual(report['state'],'MIXED_HISTORY')
        self.assertEqual([x['event'] for x in report['archives']],[first,second])

    def test_old_run_survives_new_freeze_and_correction(self):
        origin = self.event(context=self.run_info(rs_host='compute',rs_job_id='job1'))
        self.spec.with_name('spec.v2.md').write_text(self.template.replace('revision: 1','revision: 2'))
        self.assertEqual(self.status(snapshot=self.remote())['state'],'RUNNING')
        self.event(type='correction',context={},corrects=origin,title='改正标题')
        r = self.status(snapshot=self.remote(),receipt=sha(self.spec))
        self.assertEqual(r['runtime'],'RUNNING')
        self.assertEqual(r['spec']['revision'],1)
        self.assertEqual(r['superseded'][0]['replaces'],[origin])
        self.event(context=dict(self.bind,spec_revision='2',rs_run_id='r2'))
        self.assertEqual(self.status()['state'],'AMBIGUOUS')
        self.assertEqual(self.status(revision=1,snapshot=self.remote())['state'],'RUNNING')

    def test_legacy_schema_gate(self):
        self.strict()
        lines = self.spec.read_text(encoding='utf-8').replace('schema_version: 4','schema_version: 2')
        self.spec.write_text('\n'.join(line for line in lines.splitlines()
                                      if 'phase:' not in line and 'tier:' not in line),encoding='utf-8')
        self.bind['spec_sha256'] = sha(self.spec)
        original = json.loads((self.log/'events/e1.json').read_text(encoding='utf-8'))
        write(self.log/'events/e1.json',dict(original,context=self.bind))
        for phase in ('pre','post'):
            write(self.root/f'outputs/fit_{phase}.json',
                  dict(isolation_ok=True,artifacts_ready=True,spec={'sha256':sha(self.spec)}))
        r = subprocess.run([sys.executable,'-X','utf8','-B',str(SKILL/'scripts/validate_spec.py'),
                           'gate',str(self.spec),'--stage','fit','--root',
                           str(self.root),'--project-id','unit','--exp-id','EXP-01',
                           '--sha256',sha(self.spec)],capture_output=True,text=True,
                           encoding='utf-8',timeout=15)
        self.assertEqual(r.returncode,0,r.stdout+r.stderr)
        write(self.root/'legacy.json',json.loads(r.stdout))
        self.artifact('legacy.json','rs:gate')
        self.assertEqual(self.status()['gates']['fit.post'],'PASS_RECORDED')

    def test_same_task_key_different_experiments(self):
        self.job('fit','active')
        self.job('fit','active',exp='EXP-02')
        self.assertEqual(self.status()['state'],'AMBIGUOUS')

    def test_conflicting_run_identity(self):
        self.event(context=self.run_info(rs_host='compute',rs_job_id='job1'))
        self.event(context=self.run_info(rs_host='compute',rs_job_id='job2'))
        self.assertEqual(self.status(snapshot=self.remote())['state'],'CONFLICT')

    def test_summary_omits_progress_on_stale_input(self):
        self.strict()
        self.job('prepare','done')
        self.job('fit','active')
        self.event(context=self.run_info(rs_host='compute',rs_job_id='job1',rs_stage='fit'))
        self.event(context=dict(self.bind,rs_stop='review'))
        snapshot = self.remote(age=350,stage='fit',done=8,total=10)
        before = tree(self.root)
        r = self.cli('--snapshot',snapshot)
        self.assertEqual(r.returncode,2)
        self.assertNotIn('8/10',r.stdout)
        self.assertIn('HOLD',r.stdout)
        self.assertIn('predict',r.stdout)
        self.assertEqual(before,tree(self.root))

    def test_invalid_snapshot_source(self):
        self.event(context=self.run_info(rs_host='compute',rs_job_id='job1'))
        s = self.remote(observed_at='2026-01-01T00:00:00')
        r = self.cli('--json','--snapshot',s)
        self.assertEqual(json.loads(r.stdout)['state'],'UNKNOWN')
        self.assertFalse(r.stderr)

    def test_old_index_absent_does_not_recreate(self):
        self.job('review','blocked')
        r = self.cli('--json')
        self.assertEqual(json.loads(r.stdout)['state'],'HOLD')
        self.assertFalse((self.log/'CURRENT.md').exists())

    def test_explicit_experiment_does_not_widen_scope(self):
        self.event(context=dict(exp_id='EXP-02',rs_stop='review'))
        self.assertEqual(self.status(exp_id='EXP-01')['stops'],[])
        self.assertTrue(self.status(exp_id='EXP-02')['stops'])
        self.assertEqual(self.cli('--exp-id','../outside').returncode,2)
