"""One-shot, read-only research handoff. No job execution, gates or writes."""
import argparse
import json
from pathlib import Path
import re

from recovery import assess
from status import inspect
from validate_spec import ERRORS, require


def short(text, n=80):
    value = ' '.join(str(text).split())
    return value if len(value) <= n else value[:n-1]+'…'


def sample(values):
    values = list(values)
    return '、'.join(short(v, 32) for v in values[:3]) + ('…' if len(values)>3 else '')


def compact(r):
    """Fixed number of fields: no raw summaries, command lines, notes or evidence bodies."""
    rows = [f"{short(r['project'],40)} · {short(r['exp_id'] or '未定位',32)} · {r['state']}"]
    if not r['exp_id'] and r['candidates']:
        rows.append(f"候选 {len(r['candidates'])} 个 · "+sample(r['candidates']))
    if len(r.get('revisions',[])) > 1:
        rows.append('可用版本 '+sample(r['revisions']))
    if r['spec']:
        spec = r['spec']
        rows.append(f"{spec['tier']} v{spec['revision']} · 冻结比对 {spec['binding']} · "
                    f"QC {r['qc']} · 有后置证据 {len(r['post_found'])}/{len(r.get('stages',{}))} 阶段")
    if len(r.get('stages', {})) > 1:
        rows.append('有后置证据 '+(sample(r['post_found']) or '无')+
                    ' · 后置证据缺项 '+(sample(r['missing_post']) or '无'))
    if r['latest']:
        e = r['latest']
        attr = '其他版本' if e.get('other_revision') else '最近事件'
        rows.append(f"{attr} {short(e['id'],80)} · {short(e['title'],56)}")
    runs = r.get('runs',[])
    if r['exp_id']:
        sampled = next((x for x in runs if x['state'] == r['runtime']), {})
        runtime = r['runtime'] + (' · 调度快照' if sampled.get('source')=='snapshot' else '')
        if sampled.get('stage'):
            runtime += ' · '+short(sampled['stage'],32)
        if sampled.get('progress'):
            runtime += ' · '+short(sampled['progress'],24)
        rows.append(f"运行 {runtime} · 待办 {len(r['pending'])} · 历史审批 {len(r['approvals'])} · 更正 {r['corrections']}")
    if r['pending'] or r['closed']:
        done = sum(task['state']=='done' for task in r['closed'])
        rows.append(f"日志已完成 {done} · 待办 "+(sample(x['key'] for x in r['pending']) or '无'))
    if r['approvals']:
        approval = r['approvals'][-1]
        rows.append('历史审批 '+short(approval['event'],28)+' · '+short(approval['scope'],52))
    if r['gates']:
        rows.append('历史门控 '+sample(k+' '+v for k,v in r['gates'].items()))
    if r['matches']:
        rows.append('摘要匹配 '+' · '.join(k[3:]+' '+str(n) for k,n in r['matches'].items()))
    if r['archive']:
        a = r['archive']
        totals = {key:sum(len(x[key]) for x in r['archives']) for key in ('negative','skipped')}
        rows.append(f"归档 {len(r['archives'])} 条 · 最近 {a['kind']} · {short(a['execution'],24)} / {short(a['qc'],16)} · "
                    f"共含负结果 {totals['negative']} · 跳过 {totals['skipped']} · 卡片 {r['card']}")
    for key, label in [('conflicts','冲突'),('stops','停止点'),('unknown','待核对')]:
        if r[key]:
            rows.append(f"{label} {len(r[key])} · "+sample(r[key]))
    rows.append('下一步 · '+r['next'])
    rows.append('只读快照，不授予开跑或过门权限。')
    return '\n'.join(rows)


def run():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('--start','--root', type=Path, default=Path.cwd())
    parser.add_argument('--exp-id')
    parser.add_argument('--project-id')
    parser.add_argument('--revision', type=int, help='Explicit frozen revision')
    parser.add_argument('--sha256', dest='receipt', help='Independent freeze digest')
    parser.add_argument('--snapshot', type=Path, help='Explicit, scoped scheduler observation JSON')
    parser.add_argument('--card', type=Path, help='Explicit experiment card path for journal cross-check')
    parser.add_argument('--max-mib', type=int, default=16, help='Total byte budget for QC and artifacts')
    parser.add_argument('--verbose','--json', action='store_true', help='Structured audit details')
    args = vars(parser.parse_args())
    verbose = args.pop('verbose')
    try:
        require(args['max_mib'] > 0, 'max-mib must be positive')
        report = assess(inspect(**args))
        print(json.dumps(report, ensure_ascii=False, separators=(',',':')) if verbose else compact(report))
        return 1 if report['state'] == 'CONFLICT' else 2 if report['state'] in (
            'UNKNOWN','AMBIGUOUS','HOLD') else 0
    except ERRORS + (AttributeError,) as exc:
        # Never echo unknown payloads or a raw line from a malformed spec.
        reason = short(exc) if re.fullmatch(r'[\w ._-]{1,80}', str(exc)) else type(exc).__name__
        stop = dict(state='UNKNOWN', launch_allowed=False, reason=reason,
                    next='核对项目、原始事件和输入格式，不启动任务。')
        print(json.dumps(stop, ensure_ascii=False) if verbose else
              'UNKNOWN · '+reason+'\n'+stop['next'])
        return 2


if __name__ == '__main__':
    raise SystemExit(run())
