"""Pure, conservative routing for a read-only handoff. No execution authority."""
from collections import Counter


def decide(r):
    if r['conflicts']:
        return 'CONFLICT', '先核对冲突的原件，保留现有任务和文件。'
    if r['stops']:
        return 'HOLD', '保留停止点，核对阻塞原因或研究者的解除决定。'
    if r.get('ambiguous_revision'):
        return 'AMBIGUOUS', '按运行所用冻结回执限定 --revision 或 --sha256。'
    if not r['exp_id']:
        if r['candidates']:
            return 'AMBIGUOUS', '依据任务或研究者指定的原生实验号，用 --exp-id 限定。'
        return 'UNKNOWN', '核对项目位置和原生实验号。'
    if r['runtime'] == 'RUNNING':
        return 'RUNNING', '仅跟踪现有进程或作业，核实进度。'
    if r['runtime'] == 'QUEUED':
        return 'QUEUED', '查看原作业排队状态，避免重复提交。'
    if not r['spec'] or r['spec']['binding'] == 'UNCONFIRMED':
        return 'UNKNOWN', '查找独立冻结回执并核对原生编号和版本。'
    if r['unknown']:
        return 'UNKNOWN', '核实未确认的证据或作业状态。'
    if len(r['archives']) > 1:
        return 'MIXED_HISTORY', '核对历次结果、失败及对应产物，勿用最近一条覆盖历史。'
    arc = r['archive']
    if arc:
        if arc['kind'] == 'attempt':
            return 'ATTEMPT', '保留失败或中止记录，先核对失败原因和停止条件。'
        if arc['negative'] or arc['skipped']:
            return 'NEGATIVE_RECORDED', '保留负结果和跳过分支，核对原验收记录。'
        if r.get('card') == 'MISSING':
            return 'CARD_PENDING', '核对原事件和归档授权，只补缺失的卡片内容。'
        return 'RECORDED', '核对已有结果事件与卡片，保留原结果。'
    if r['runtime'] == 'EXITED':
        if r['qc'] == 'BOUND':
            return 'PROCESS_EXITED', '核实退出码和产物完整性，再按原规格处理验收。'
        if r['matches'].get('rs:checkpoint'):
            return 'PROCESS_EXITED', '查明退出原因，核对检查点、输入、审批和阶段回执。'
        return 'PROCESS_EXITED', '查退出码与末尾日志，确认是否中断及缺失步骤。'
    if r['qc'] == 'BOUND' or r['post_found'] or r['matches'].get('rs:output'):
        return 'OUTPUTS_FOUND', '先排查仍在运行的作业，再核对产物和既有验收回执。'
    return 'UNKNOWN', '核对任务对应的主机、进程身份或调度系统回执。'


def assess(r):
    r['matches'] = dict(Counter(a['role'] for a in r['artifacts'] if a['state']=='MATCH'))
    skipped = {stage for a in r['archives'] for stage in a['skipped']}
    r['missing_post'] = [k for k in r.get('stages',{}) if k not in r['post_found'] and k not in skipped]
    r['launch_allowed'] = False
    r['state'], r['next'] = decide(r)
    return r
