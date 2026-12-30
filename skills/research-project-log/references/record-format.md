# 记录格式与命令

## 日志目录

一个课题使用一个权威日志目录，通常为课题根目录中的 `research_log`。目录包含以下文件。

| 路径 | 用途 |
| --- | --- |
| `project.json` | 版本、课题显示名，以及可选的稳定课题标识 |
| `events/*.json` | 按事件 ID 保存的原始记录，仅追加，通过新事件做纠正 |
| `CURRENT.md` | 最近 20 条事件与当前任务的派生摘要 |
| `index.html` | 可搜索、按类型筛选的离线时间线和任务日期视图 |

本机写入使用独占锁 `.write.lock`。多台机器使用项目自身的同步流程并从同一权威副本串行写入。若进程异常退出后留下锁，先核对写入进程，再由有权维护日志的人处理。日志历史可由项目存储和备份保护。

## 命令

需要 Python 3.9 或更新版本与标准库。命令中的尖括号参数请替换成实际值。Windows 上也能用 `py -3` 调用。

```sh
python -X utf8 -B "<skill>/scripts/project_log.py" --log "<日志目录>" init --project "<课题显示名>" --project-id "<稳定课题标识>"
python -X utf8 -B "<skill>/scripts/project_log.py" --log "<日志目录>" add --input "<事件JSON>"
python -X utf8 -B "<skill>/scripts/project_log.py" --log "<日志目录>" render
python -X utf8 -B "<skill>/scripts/project_log.py" --log "<日志目录>" validate
```

- `init` 只创建新目录。可选的 `--project-id` 写到 `project.json` 顶层，便于与实验规格关联。它应为无首尾空白的非空单行可打印文本，与实验规格的 `project_id` 完全一致。已有日志可原地继续使用。旧日志缺少项目 ID 时，工作台可在绑定配置中提供课题标识。
- `add` 接收一个 UTF-8 JSON 对象。可从 `--input` 指定的文件或标准输入读取。需补记历史时，在 `context` 注明发生时间。已存在的事件 ID 会被拒绝。写入成功后返回事件 ID。
- 多步骤流程可为 `add` 指定 `--expect-head`。值为读取到的全部事件按 ID 排序，使用 `json.dumps(events, ensure_ascii=False, sort_keys=True, separators=(',', ':'))` 序列化后所得 UTF-8 字节的 SHA-256。工具在写锁内比较摘要，摘要变化时拒绝追加。调用者应重新读取并核对新事件后再决定是否提交。
- `render` 重建两个派生视图。可在一批写入后执行。若事件已提交而视图重建失败，修复原因后重试 `render` 和 `validate`，随后回读原事件。
- `validate` 检查日志结构、约束、纠正关系及事件数。科研判断和证据内容应另外核验。

## 事件字段

| 字段 | 格式与用途 |
| --- | --- |
| `type` | 必填。可用类型为 `result`、`decision`、`attempt`、`correction`、`task`、`note` |
| `status` | 必填。可用状态为 `proposal`、`reported`、`verified`、`unresolved` |
| `title`、`summary` | 必填的文字标题和摘要 |
| `id`、`timestamp` | 可选的事件 ID 和带时区的记录时间。新增事件显式传入时间时使用 `YYYY-MM-DDTHH:MM:SS`，加可选的 1 至 6 位小数秒，再加 `Z` 或 `±HH:MM`。省略时由工具生成。既有事件沿用原读取规则 |
| `question`、`rationale`、`next_step` | 可选文字。问题、理由和下一步 |
| `verification`、`decision_source` | 文字。核验范围和决策来源。核验记录、决策记录分别需要对应字段 |
| `context` | 可选的文字键值映射，值为字符串。可记录样本、时期、单位、版本或局限。日志元数据已有 `project_id` 且新事件也显式提供该项时，两者必须一致 |
| `evidence` | 证据对象列表。结果记录和 `verified` 记录必须填写 |
| `corrects` | 仅适用于 `correction`，必填并指向已存在的事件 ID |
| `task` | 仅适用于 `task`，必填，结构见下文 |

事件 ID 和任务键长 1 至 80 个字符，以 ASCII 字母或数字开头，其后可使用同类字符、下划线或连字符。

每个证据对象必须有文字 `locator`，可用路径、普通来源 URL 或成果标识。可选文字字段有 `environment`、`detail`、`revision`、`commit`、`sha256`、`checked_at`。校验时间应带时区。填入的 SHA-256 须来自实际核验的文件，共 64 个十六进制字符。记录同时保存文件身份与核验范围，以便区分本机和远程副本。

纠正可以继续引用之前的纠正。派生视图保留纠正链及并列分支，待研究者判断。保留历史事件字节。

任务对象必填 `key` 与 `state`。状态可用 `planned`、`active`、`blocked`、`done`、`cancelled`。可填 `start`、`end`，采用 `YYYY-MM-DD`。每次更新是一个新事件，使用同一个任务键。最新且未被纠正的事件决定显示状态，同时存在多条时按时间与事件 ID 顺序确定。日期视图仅使用登记的起止时间。

## 与实验规格及工作台配合

保持一个权威日志。已冻结的规格保留原生标识和修订。关联实验时沿用原生实验 ID，附上已核实的规格路径与回执。课题显示名可独立调整，工作台按稳定课题标识关联规格。

离线视图把证据路径呈现为文字，运行时只需要浏览器。准备共享前检查日志、摘要和 HTML 中的路径、项目资料与其他敏感内容。
