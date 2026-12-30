# 科研项目日志

记录可追溯的科研进展、负结果、决策、纠正与任务。日志保存在本机文件中，随时可生成 Markdown 续接摘要和可在浏览器打开的离线时间线。

## 开始使用

1. 将整个 `research-project-log` 文件夹放入支持 `SKILL.md` 的 Agent 所配置的技能目录。也可以直接运行 `scripts/project_log.py`，需要 Python 3.9 或更新版本。
2. 确定要维护的课题和唯一日志目录。已有日志时直接沿用。新建日志时，可用与实验规格相同的稳定课题标识。
3. 记录第一个有证据的检查点，再生成视图并验证日志结构。命令、字段和状态见[记录格式与命令](references/record-format.md)。

升级时保留课题中的 `research_log`、历史事件和实验标识。Obsidian 工作台可绑定已有课题目录并读取日志与规格。日志 CLI 可独立运行。

测试脚本见源码包。在源码包的本技能目录运行 `python -X utf8 -B -m unittest discover -s scripts` 可检查常用操作。
