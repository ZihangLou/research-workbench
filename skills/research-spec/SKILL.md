---
name: research-spec
description: 科研实验状态核对、跨会话续接、设计、冻结、证据验收与获准归档。普通查数、写作和改图不立项。
---
# 科研实验规格 · Research SPEC

## 续接与分档
- Lite 查进度或续接。有项目日志时只运行一次 `python -X utf8 -B scripts/handoff.py --start ROOT [--exp-id ID]`。默认短摘要，不读参考、不跑门控。未使用日志时，仅按指定的课题和实验号只读查看规格和证据。一般讨论不查项目。缺证据说未知，多候选不猜。仅适配运行记录或排查异常时查 [续接规则](references/recovery-rules.md)。
- Standard 探索、消融。开跑前确认，结束一次 verify。Strict 论文主图表、大规模重训、正式验证。冻结摘要、验证隔离、逐阶段 pre/post gate、完整 verify 与负结果清单。仅设计、冻结、验收时读 [规格规则](references/spec-rules.md)。
- 需要联动归档时查 [归档规则](references/archive-rules.md)。执行 `python -X utf8 -B scripts/archive.py discover --start ROOT`，核对 grant 或 revoke。已获准登记长任务时，按续接规则将运行身份、输入摘要和停止点记入原有事件。终态且授权有效由当前负责端执行 archive --apply 并回读日志、验收回执和已授权的卡片。正常结束由 archive 内部调用 verify 一次。失败和中止如实记录。禁止在真实项目试写。

## 边界
- 续接、讨论、只读和 audit 不写入。先核实原生编号、版本、授权与人工停止点。续接不启动任务、不推定许可。已有任务优先核对，严禁盲目重跑。归档授权只覆盖归档。
- 规格冻结须明确授权，冻结后不可改。隔离验证标签、训练折与截点后信息；所有阻断检查须有实测证据，缺证据报 UNKNOWN，不凭自报通过放行。数字回到原件（写作或封盘时按需只读核对正文、图表与源表一致性，不另立项），保留负结果、失败和不可检验项，分开报告执行、技术验收与科学判断。

## 规格命令
从本技能目录执行。沿用项目已有的原生编号规则，项目 ID 应与日志配置完全一致。独立使用可直接验收，无需安装其他组件。

`python -X utf8 -B scripts/validate_spec.py` 接以下命令。旧 `resume --root ROOT [--exp-id ID]` 保留，仅查日志和规格。
- `render-checks FILE`
- 以下均加 `--root ROOT --project-id PROJECT --exp-id ID`
- `lint FILE` · `save FILE` · `freeze FILE --sha256 REVIEW_HASH`
- `gate FILE --sha256 FROZEN_HASH --stage STAGE --phase pre|post`
- `verify FILE --sha256 FROZEN_HASH` · `audit FILE`
- gate、verify、audit 默认摘要，`--verbose` 取完整 JSON。
