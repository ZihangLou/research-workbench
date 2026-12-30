# 安装与升级

完整安装包包含 `research-workbench/`、`skills/` 和说明。按需要安装其中一项或多项。源码包中的插件需要先构建。现有用户请先备份当前插件、技能目录和设置。

本地记录与课题标识的对应关系见[联动说明](docs/workflow.md)。另有[工作台使用指南](obsidian/README.md)、[实验规格](skills/research-spec/README.md)和[项目日志](skills/research-project-log/README.md)。回归测试只放在源码包中。

## 桌面工作台

1. 将安装包中的 `research-workbench` 文件夹复制到目标知识库的 `.obsidian/plugins/` 下。源码用户复制 `obsidian/dist/research-workbench`。
2. 确认 `.obsidian/plugins/research-workbench/` 直接包含 `main.js`、`manifest.json`、`styles.css`。在信任的库内启用 Research Workbench。若刚复制后未列出，重新加载该库。
3. 从侧边栏打开「科研工作台」。第一次打开可以直接使用日历和笔记。点「关联本地课题」后填写显示名和本机课题根目录。可选一个库内课题主页，也可留空只看详情。已有图表配置时再填写 JSON 路径。
4. 回到首页，已关联的主页会有日志和规格摘要。未关联主页的课题从顶部快捷栏进入。在课题详情切换实验、查看来源或手动刷新。

插件只支持桌面端。无需安装 Python、启用本地服务器或准备其他知识库。日常功能会按操作创建或编辑笔记。默认自动更新只用于读取关联的研究记录。

## 两个 Agent Skill

1. 需要 Python 3.10+，不需要安装第三方 Python 包。将所需的 `skills/research-spec` 或 `skills/research-project-log` 整个目录复制到客户端实际使用的技能目录。两者联动时，两个目录应为相邻目录，各自包含 `SKILL.md`。不要在项目和全局各放一份不同版本的同名 Skill。
2. 让客户端重新载入技能。可先让 Agent 只读核对课题目录、现有日志、实验号和授权范围。没有现成日志时，由研究者选择位置并允许初始化。
3. 在课题根目录下维护唯一的 `research_log`。新建时给它一个稳定的 `project_id`，实验规格沿用同一个标识。已有课题不要重复初始化，也不必重写旧事件。日志工具可独立生成 `CURRENT.md` 和 `index.html`。
4. 研究规格的草稿、冻结和验收均按项目授权执行。自动归档另需授权。只有明确允许写入指定 Obsidian 库时才启用实验卡。工作台读日志和规格无需开启自动归档。

## 如何确认安装成功

- 空库首次打开的课题数应为零。选择关联后可以取消，不会新建项目。
- 已有日志时，将详情显示的最近一条记录、原生实验号和数量与源文件核对。已有分版规格时，可点开版本核对摘要、回执和证据。
- 在相应的技能目录，运行 `python -X utf8 -B scripts/project_log.py --help` 或 `python -X utf8 -B scripts/validate_spec.py --help`，确认脚本可用。`archive.py discover --start` 后接已有课题路径，可只读确认 `tool_supported`。
- 插件关联信息保存在当前库的 `data.json`。如需停止读取，在设置中移除连接，保留课题文件。控制跨设备同步范围。

## 升级或退回

停用插件，只替换三个插件文件，保留本库的 `data.json`、素材、图表配置与笔记。若本地已有其他标识的定制版，请分库验证，避免同时启用两个工作台。升级 Skill 时先备份再整体替换同一版本，保留原始换行。脚本哈希不匹配时自动归档会停止。历史授权缺少回执范围时需重新核对。回退时恢复备份，不回滚科研记录、历史回执或已冻结的规格。
