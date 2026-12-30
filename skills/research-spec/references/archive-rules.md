# 归档与续接

归档用于保存终态证据。实验许可、规格冻结、自动归档和写入 Obsidian 分别核对。只读、讨论、Lite 续接、历史 audit 或等待人工审阅时不写入。按项目指令核对原始决定、撤销、更正和停止点。已有明确授权只覆盖原范围。脚本无法判断自然语言授权、发言人身份或历史补录许可。

## 安装和定位

使用 Python 3.10+ 标准库。以下命令以本 Skill 目录为起点。把大写占位符换成实值，含空格的路径加引号。两个 Skill 可独立使用。自动归档需把同一发行版本的两个 Skill 放在同一父目录，脚本只调用固定 SHA-256 的同级 `research-project-log/scripts/project_log.py`。脚本缺失或字节不同请核对发行包，保留原文件并从可信来源重新安装匹配版本。不要从课题目录探测脚本或跳过校验。

```text
python -X utf8 -B scripts/archive.py discover --start ROOT
```

从当前路径向上查找唯一含 `research_log` 的项目，核对 `project.json` 的名称及可选 `project_id`、已冻结规格中的 ID、授权状态和 `tool_supported`。传统日志缺 ID 时从明确的项目资料或唯一一致的冻结规格确认。项目迁移、旧授权无回执范围、授权过期、纠正或多 ID 冲突时先核对原件。路径和任务名称相似不足以证明项目相同。

## 明确归档范围

仅在研究者明确允许该项目长期归档和登记决定后使用 `grant`。单次授权按其具体范围处理，不自动转成长期授权。默认目标为当前项目的唯一研究日志和验收回执，不要求安装 Obsidian。授权不允许改动冻结规格、科研产物或其他项目。

```text
python -X utf8 -B scripts/archive.py grant --start ROOT --project NAME --project-id ID --agents CLIENTS --source SOURCE --apply
python -X utf8 -B scripts/archive.py revoke --start ROOT --project NAME --source SOURCE --apply
```

- `NAME` 与日志登记的课题名完全一致。`CLIENTS` 取 `codex`、`antigravity` 或明确允许双方时的 `both`。`SOURCE` 简述真实授权出处，不放凭据。可用 `--until YYYY-MM-DD` 指定有效期，含本地当天，省略时延续到撤销。
- 如同时获准写卡片，在 `grant` 后追加 `--vault VAULT --cards-dir RELATIVE_FOLDER`。指定已有库根目录和相对该库的卡片目录，使用正斜杠。允许创建最后一级文件夹，父目录需存在。避开隐藏目录、日志及规格目录。授权事件只存项目和库路径的本地摘要、卡片相对目录及授权范围。
- 授权与撤销通过 `decision` 事件追加，保留标记 `[research-spec:auto-archive]`。变更有效绑定先撤销再授权。撤销立即生效，即使无法登记也要先停写，并说明原因。项目临时禁写优先。
- 所有动作去掉 `--apply` 即预演。预演不写文件，归档预演会执行只读验收。不要为了演示在真实项目试写。

## 准备归档输入

在授权范围内，由负责端根据实测证据准备 UTF-8 JSON 对象。只接受已冻结的 Standard 或 Strict 正式规格。正常完成、零结果、失败、中止都要保留原始状态。仍在运行、等待门控或人工复核的任务不能标记为终态。

| 字段 | 内容 |
| --- | --- |
| `project_id`、`exp_id`、`revision` | 稳定项目 ID、原生实验号和正整数版本 |
| `spec_sha256` | 独立冻结回执的 SHA-256，不从待验文件反推 |
| `execution` | 正常结束含负结果用 `completed`，失败或终止用 `failed`、`terminated` |
| `title`、`question`、`data` | 可作文件名的短标题、问题和假设、数据版本、对照及样本分母 |
| `results`、`limits` | 各假设的实测值、效应与区间、负结果、偏离、隔离依据、跳过和未核验事项 |
| `conclusion`、`next_step` | 科学判断及下一步，写清不适用的范围 |
| `evidence` | 对象数组，每项有项目内相对路径 `locator` 和核验过的 `sha256`。正常结束需提供证据，失败和中止可为空数组 |

Strict 还需保留各阶段原始证据、隔离检查、负结果清单及原因、来源摘要和跳过的分支。缺证据照实写，编码为 `UNKNOWN` 的检查不能据此放行。

```text
python -X utf8 -B scripts/archive.py archive --start ROOT --agent CLIENT --input INPUT --apply
```

`CLIENT` 为本次实际负责的 `codex` 或 `antigravity`。启用卡片时还需传入已授权的 `--vault VAULT`，程序核对绑定并沿用已登记的卡片目录。

## 回执与判读

1. `completed` 在本次归档内调用一次 `verify --verbose`，无需再单独验收。输出保存到 `research_specs/<exp_id>/verify_v<revision>_<摘要前24位>.json`。回执包含项目、原生实验号、版本、冻结摘要、原始逐项检查和技术状态。规范字段为 `project_id`、`exp_id`、`revision`、`sha256`，同时提供 `experiment_id`、`frozen_sha256`。若验收器仅返回异常原因和 `UNKNOWN`，以 `identity_source=request` 标明身份来自调用参数。
2. 归档按 `add → render → validate` 登记日志并回读事件。证据含规格及验收回执的相对路径、版本和完整字节摘要。验收器实际读取的证据摘要位于回执的 `source_digests`，包括清单成员和用于比较的文件。落回执前和提交事件前都会复核摘要。日志上下文存字符串，包括 `exp_id`、`spec_revision`、`spec_sha256`、`execution`、`qc` 和 `verification_summary`。执行失败或明确终止只登记未验收的尝试，不生成验收回执。
3. 只有技术验收 `PASS` 登记为 `reported` 的 `result`，其余登记为 `unresolved` 的 `attempt`。预先定义的负结果检查保留逐项 `FAIL`，在汇总中单列 `NEGATIVE` 并记录 `negative_sources` 和 `skipped_stages`。`PASS` 与 `WITH_NEGATIVE_RESULTS` 可以同时出现。归档命令成功只说明写入流程完成，科学判断、下游放行和正式发布各自独立。
4. 冻结决定独立登记。若已获准写入并实际核对冻结依据，使用 `verified` 的 `decision`，填写 `decision_source`、`verification`、规格 `evidence`，在 `context` 以字符串记录 `action=freeze`、`project_id`、`exp_id`、`spec_revision`、`frozen_sha256`。归档程序不会代为认定冻结授权，也不补造旧回执。
5. 已启用卡片时，先检查卡片冲突，日志通过后再写卡片。新卡片由程序创建为待复核草稿。只向唯一匹配且可写的实验卡追加带事件 ID 的段落，保留原属性、状态和人工内容。重复卡片、已封存、不一致或并发编辑时停止。

## 故障与重试

- 标准输出回报事件 ID、日志校验、技术状态、回执和卡片动作。出错时先查看标准错误中的回执位置和 `event_id`。若日志已提交但卡片未完成，返回 `action=pending`。核查已落盘内容和授权后，用相同输入重试。相同回执与事件复用，缺失卡片可补写。请勿手改事件或派生索引。
- 同版本已完成的验收若出现不同内容，停止自动追加。旧回执、旧事件和冻结规格保留原字节。发现同版本多份验收结论冲突时，核实各次运行、版本、证据和产生原因。需要更正须获准并以 `correction` 指向原事件。不能取最新一次 `PASS` 抹去前一次失败。重新设计实验按修订规则另行审阅。
- 添加授权决定、撤销决定和归档事件均使用 `--expect-head`。日志工具取得本地写锁后核对整组事件摘要，期间有其他写入就停止。若回执已生成而事件尚未提交，回执保留，重新核实证据及最新授权后再决定是否续接。检测到撤销须立即停写。
- `research_log/.research-spec-archive.lock` 存在时停止。确认无活动写入且获准后才处理残留锁。本地锁不能保证跨设备互斥，保持一个权威日志写入端。
- 事件、归档输入、验收回执、错误详情和 Obsidian 卡片可能包含本地研究信息。单独保管，公开代码包中不包含这些产物。

在源码包的本技能目录可运行 `python -X utf8 -B tests/archive_smoke.py`。测试使用独立临时目录，退出时清理。
