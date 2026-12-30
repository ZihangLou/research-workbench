# 实验续接与运行记录

## 一次读取
从技能目录运行 `python -X utf8 -B scripts/handoff.py --start ROOT`，ROOT 可为项目子目录。新会话只需要短摘要。默认不访问远程、Obsidian、项目脚本和其他客户端，不创建文件。运行时按需追加参数。

- `--exp-id ID --revision N --project-id PROJECT --sha256 HASH` 均可选。摘要来自独立冻结回执。多个候选先根据当前请求、真实任务与原生编号定位，无法消歧才请研究者选择。未指定时优先未结束任务和停止点，有运行记录时保留其版本。范围含原生实验号和版本，不能依靠更新的规格推断旧运行已结束。JOURNAL 只说明与记录一致，RECEIPT 说明与所给摘要一致。
- `--verbose` 或 `--json` 返回同一份结构化证据，主要查 pending、stops、runs、sources、stages、gates、artifacts、archives、superseded。控制上下文时只取需要的字段，不粘贴整份日志。每次读取有效事件及纠正链，不按 CURRENT.md 或时间戳推断完成。
- `--max-mib N` 控制本次 QC 和产物读取总量，默认 16 MiB。日志、规格和显式指定的卡片及快照另计。预算不足为 OVER_BUDGET。证据只接受项目内相对路径，不跟随重定向。缺失、变化或无法读取须核证。
- `--card FILE` 仅在已获准读取时给出明确的实验卡片。LINKED 只表示项目、编号、事件标记与规格摘要关联。MISSING 仅说明指定文件或段缺失。先检查目标路径、查重及归档权限，再按归档规则用相同输入补缺。禁止据此新建重复卡。
- 返回码 0 表示已识别观察状态，1 表示冲突，2 表示未知、歧义或暂停。所有结果都禁止据返回码开跑。指令、项目规则和研究者的人工停止点始终优先。核对原始决定、授权范围、输入、运行环境和阶段门控后方可另行处理已授权步骤。

## 复用已有记录
沿用唯一 research_log，不新增状态库。仅当项目已授权记日志，才在原有事件中按需附这些字段。只读续接禁止补写。使用原项目 project_log.py 完成 add、render、validate 和回读。结构化标识无法替代自然语言指令。旧项目未记录的字段按未知处理。

- context 内均为字符串。基本字段 project_id、exp_id、spec_revision、spec_sha256 绑定实际运行的冻结版本。项目名取 research_log/project.json，项目 ID 同时核对项目元数据和规格。旧元数据无 ID 时以规格为准。
- 正在执行的 task 沿用稳定 task.key 和原生 task.state。每次启动使用新的 rs_run_id。rs_stage 取原生阶段名，Standard 为 run。rs_host 为实际主机名。启动后仅对已确认归属的本机 PID 调用 `python -X utf8 -B scripts/local_probe.py PID`。把输出的 host、pid、token 分别写入 rs_host、rs_pid、rs_token。token 是操作系统启动标识，不含凭据。禁止仅凭旧 PID 事后补认身份。Windows 与 Linux 支持本机探测，Linux 粒度为系统时钟 tick。
- 远端任务用 rs_host、rs_job_id 和同样的实验、运行、阶段绑定。项目适配器在授权范围内只读获取调度记录，传入 `--snapshot FILE`。脚本不 SSH、不调用调度器。快照 JSON 必填 project_id、exp_id、revision（整数）、spec_sha256、run_id、stage、host、job_id、observed_at 和 state。只使用实际调度记录。
- 快照必须与日志绑定一致，带时区，时间在最近 300 秒内且不来自未来。状态取 RUNNING、QUEUED 或 EXITED。done 和 total 为可选的整数进度，不代表验收。快照仅供瞬时核对，过期或断连不能推定任务中断。
- 人工暂停、审阅和停止用 rs_stop 记 pause、review 或 stop。task.state 为 blocked 也阻断。明确解除后依据原决定追加 correction，带 corrects、rs_stop 为 cleared 和 decision_source。历史 decision 中的 rs_approval 简述批准范围并带 decision_source。不得从历史范围推断下一阶段许可。
- evidence 沿用 locator、sha256、revision。detail 可标记 rs:input、rs:checkpoint、rs:output 或 rs:gate。门控回执为原 gate JSON，优先保留 --verbose 的源摘要。PASS_RECORDED 仅代表历史记录，PASS_RECORDED_WITH_HASH 表示另比对了回执附带的来源摘要，不代表重新验收。输入和检查点需逐项核对完整性、版本与可恢复性，不能仅凭文件存在重启。

## 如何解释
HOLD 或 CONFLICT 保留停止点或冲突，先看对应原件。RUNNING 表示指定进程存在或作业快照有效，不能证明 GPU 活跃、没有卡死或任务成功。PROCESS_EXITED 只确认退出。OUTPUTS_FOUND 只说明有后置证据，BOUND 只核对内嵌规格摘要。门控显示历史结论，续接不跑 gate 或 verify。检查完整上游依赖和隔离材料，不用缺失文件推断某步必须重跑。

RECORDED 表示存在匹配的历史结果事件，未检查卡片时显示 UNCHECKED。ATTEMPT 保留失败记录。MIXED_HISTORY 逐条核对同版多次记录。NEGATIVE_RECORDED 保留负结果和跳过分支，禁止据此放行下游。UNKNOWN 时说明缺什么证据。无论何种状态，单独报告运行、技术验收与科学判断。
