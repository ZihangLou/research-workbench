'use strict';
const { Modal, Notice, normalizePath } = require('obsidian');
const { ALL_STAGES, PROJECT_STATUSES, EXP_STATUSES, MS_STAGES, MD_STATUSES, ADVISOR_TASK_STATUSES, PATHS, noteLink, formatYMD, formatHM, sanitizeName, sanitizeNoSpaces, yamlQuote, genId, ensureFolder, parseTasksFromContent, getNextExpNumber, createLabeledField, addModalFooter, getProjectNames, projectLocation } = require('./base.cjs');
const { appendToSectionOrEnd } = require('./collections.cjs');

/* ---------- Creation & Management Modals ---------- */

class QuickCaptureModal extends Modal {
  constructor(app, onDone) {
    super(app);
    this.onDone = onDone;
  }

  onOpen() {
    this.modalEl.addClass('rw-wb-modal');
    this.setTitle('随手记 → 快速收集');
    const form = this.contentEl.createEl('form', { cls: 'rw-wb-form' });
    const { el: textEl } = createLabeledField(form, '内容（将作为待办追加到「快速收集.md」）', 'textarea', {
      placeholder: '记录想法、灵感、待核实问题或临时摘录…',
    });
    const { el: asTaskEl } = createLabeledField(form, '格式', 'select');
    asTaskEl.createEl('option', { value: 'task', text: '待办勾选（- [ ] ...）' });
    asTaskEl.createEl('option', { value: 'bullet', text: '普通条目（- ...）' });

    addModalFooter(form, this, '写入收件箱', async () => {
      const val = textEl.value.trim();
      if (!val) {
        new Notice('请输入内容');
        return;
      }
      const stamp = `${formatYMD()} ${formatHM()}`;
      const prefix = asTaskEl.value === 'task' ? '- [ ]' : '-';
      const entry = `${prefix} ${stamp} · ${val.replace(/\r?\n/g, ' ')}`;
      if (!this.app.vault.getAbstractFileByPath(PATHS.inboxNote)) {
        await ensureFolder(this.app.vault, PATHS.inboxDir);
        await this.app.vault.create(PATHS.inboxNote, '# 快速收集\n\n## 待整理\n');
      }
      await appendToSectionOrEnd(this.app, PATHS.inboxNote, '## 待整理', entry, true);
      new Notice('已写入快速收集');
      this.close();
      if (this.onDone) this.onDone();
    });
    setTimeout(() => textEl.focus(), 40);
  }
}

class NewLiteratureModal extends Modal {
  constructor(app, onDone) {
    super(app);
    this.onDone = onDone;
  }

  onOpen() {
    this.modalEl.addClass('rw-wb-modal');
    this.setTitle('新建文献卡片（无空格命名）');
    const form = this.contentEl.createEl('form', { cls: 'rw-wb-form' });

    const row1 = form.createDiv({ cls: 'rw-wb-field-row' });
    const { el: yearEl } = createLabeledField(row1, '年份', 'input', {
      type: 'number',
      value: String(new Date().getFullYear()),
      min: '1900',
      max: '2100',
    });
    const { el: authorEl } = createLabeledField(row1, '第一作者（姓或中文名）', 'input', {
      type: 'text',
      placeholder: '填写第一作者姓名或姓氏',
    });

    const { el: shortEl } = createLabeledField(form, '短标题（自动去除空格）', 'input', {
      type: 'text',
      placeholder: '填写便于检索的短标题',
    });

    const previewWrap = form.createDiv({ cls: 'rw-wb-field' });
    previewWrap.createEl('label', { cls: 'rw-wb-label', text: '生成路径预览' });
    const previewEl = previewWrap.createDiv({ cls: 'rw-wb-preview' });

    const updatePreview = () => {
      const y = sanitizeNoSpaces(yearEl.value || 'YYYY');
      const a = sanitizeNoSpaces(authorEl.value || 'FirstAuthor');
      const s = sanitizeNoSpaces(shortEl.value || 'ShortTitle');
      previewEl.setText(`${PATHS.litCardsDir}/${y}_${a}_${s}.md`);
    };
    yearEl.addEventListener('input', updatePreview);
    authorEl.addEventListener('input', updatePreview);
    shortEl.addEventListener('input', updatePreview);
    updatePreview();

    const row2 = form.createDiv({ cls: 'rw-wb-field-row' });
    const { el: zKeyEl } = createLabeledField(row2, 'Zotero 条目键（8 位，可空）', 'input', {
      type: 'text',
      placeholder: '填写 8 位条目键',
    });
    const { el: zLibEl } = createLabeledField(row2, 'Zotero 库号（可空）', 'input', {
      type: 'text',
      placeholder: '个人库可留空',
    });

    const row3 = form.createDiv({ cls: 'rw-wb-field-row' });
    const { el: doiEl } = createLabeledField(row3, 'DOI（可空）', 'input', {
      type: 'text',
      placeholder: '填写论文 DOI',
    });
    const { el: citekeyEl } = createLabeledField(row3, '引用键（可空）', 'input', {
      type: 'text',
      placeholder: 'Better BibTeX citekey',
    });

    const { el: evEl } = createLabeledField(form, '证据层次', 'select');
    for (const lvl of ['题录摘要', '已读全文', '已核验']) {
      evEl.createEl('option', { value: lvl, text: lvl });
    }

    const projWrap = form.createDiv({ cls: 'rw-wb-field' });
    projWrap.createEl('label', { cls: 'rw-wb-label', text: '关联课题（可多选）' });
    const projGrid = projWrap.createDiv({ cls: 'rw-wb-checkbox-grid' });
    const selectedProjects = new Set();
    for (const pname of getProjectNames(this.app)) {
      const chip = projGrid.createEl('label', { cls: 'rw-wb-checkbox-chip' });
      const cb = chip.createEl('input', { attr: { type: 'checkbox' } });
      chip.createSpan({ text: pname });
      cb.addEventListener('change', () => {
        if (cb.checked) selectedProjects.add(pname);
        else selectedProjects.delete(pname);
      });
    }

    addModalFooter(form, this, '创建文献卡', async () => {
      const y = sanitizeNoSpaces(yearEl.value);
      const a = sanitizeNoSpaces(authorEl.value);
      const s = sanitizeNoSpaces(shortEl.value);
      if (!y || !a || !s) {
        new Notice('请填写年份、第一作者与短标题');
        return;
      }
      const base = `${y}_${a}_${s}`;
      const path = normalizePath(`${PATHS.litCardsDir}/${base}.md`);
      if (this.app.vault.getAbstractFileByPath(path)) {
        new Notice(`文件已存在：${path}`);
        return;
      }
      await ensureFolder(this.app.vault, PATHS.litCardsDir);
      const projYaml = selectedProjects.size
        ? '\n' + Array.from(selectedProjects).map((p) => `  - ${yamlQuote('[[' + p + ']]')}`).join('\n')
        : ' []';
      const today = formatYMD();
      const zKey = zKeyEl.value.trim();
      const zLink = zKey ? `zotero://select/library/items/${zKey}` : '';
      const content = `---
type: literature
citekey: ${yamlQuote(citekeyEl.value.trim())}
zotero_library: ${yamlQuote(zLibEl.value.trim())}
zotero_key: ${yamlQuote(zKey)}
doi: ${yamlQuote(doiEl.value.trim())}
year: ${y}
projects:${projYaml}
evidence_level: ${evEl.value}
ai_draft: false
created: ${today}
tags:
  - 文献
---

# ${base}

${today} · ${noteLink('readingQueue', '阅读队列')} · [[文献卡片规范]]

## 题录

库号与条目键：${zLibEl.value.trim() ? `${zLibEl.value.trim()} / ` : ''}${zKey}

DOI 与版本：${doiEl.value.trim()}

Zotero 链接：${zLink ? `[打开 Zotero 条目](${zLink})` : ''}

## 科学问题与识别方法

## 原文证据与页码

## 局限、反例和我的判断

（本节仅记录人工核验后的判断，AI 不得擅自覆写）

核验状态：${evEl.value}

## AI 辅助梳理（待核验）

> [!note] AI 草稿隔离区
> 若本卡由大模型辅助生成或初筛，请将 \`ai_draft\` 设为 \`true\`，且内容仅写入本节，待人工对照原文核验后再迁移至上方正文并更新 \`evidence_level\`。
`;
      const created = await this.app.vault.create(path, content);
      await this.app.workspace.getLeaf(false).openFile(created);
      new Notice(`已创建文献卡：${base}.md`);
      this.close();
      if (this.onDone) this.onDone();
    });
    setTimeout(() => authorEl.focus(), 40);
  }
}

class NewExperimentModal extends Modal {
  constructor(app, presetProject, onDone) {
    super(app);
    this.presetProject = presetProject || '';
    this.onDone = onDone;
  }

  onOpen() {
    this.modalEl.addClass('rw-wb-modal');
    this.setTitle('新建实验记录');
    const form = this.contentEl.createEl('form', { cls: 'rw-wb-form' });
    const projects = getProjectNames(this.app);
    if (!projects.length) {
      form.createEl('p', { text: '实验卡保存在课题主页所在目录。请先新建主页，或给已有笔记添加 type 属性并设为 project。' });
      const create = form.createEl('button', { cls: 'mod-cta', text: '新建课题主页', attr: { type: 'button' } });
      create.onclick = () => { this.close(); new NewProjectModal(this.app, this.onDone).open(); };
      return;
    }

    const { el: projEl } = createLabeledField(form, '所属课题', 'select');
    for (const p of projects) {
      const opt = projEl.createEl('option', { value: p, text: p });
      if (p === this.presetProject) opt.selected = true;
    }

    const row1 = form.createDiv({ cls: 'rw-wb-field-row' });
    const { el: expIdEl } = createLabeledField(row1, '实验编号（请核对）', 'input', { type: 'text' });
    form.createEl('p', { cls: 'setting-item-description', text: '建议编号只参考库内实验卡。已有日志或规格时请填原编号。创建卡片不会改动研究日志和规格。' });
    const { el: statusEl } = createLabeledField(row1, '状态', 'select');
    for (const st of EXP_STATUSES) {
      statusEl.createEl('option', { value: st, text: st });
    }

    const { el: descEl } = createLabeledField(form, '简短描述', 'input', {
      type: 'text',
      placeholder: '概括本次实验的目的',
    });

    const previewWrap = form.createDiv({ cls: 'rw-wb-field' });
    previewWrap.createEl('label', { cls: 'rw-wb-label', text: '生成路径预览（按需创建 实验/）' });
    const previewEl = previewWrap.createDiv({ cls: 'rw-wb-preview' });

    const refreshIdAndPreview = (recalcId) => {
      const proj = projEl.value;
      try { projectLocation(this.app, proj); }
      catch (error) { previewEl.setText(error.message); return; }
      if (recalcId) expIdEl.value = getNextExpNumber(this.app, proj);
      const id = sanitizeNoSpaces(expIdEl.value || 'EXP-01');
      const desc = sanitizeName(descEl.value || '实验描述').replace(/\s+/g, '_');
      previewEl.setText(`${projectLocation(this.app, proj)}/实验/${id}_${desc}.md`);
    };
    projEl.addEventListener('change', () => refreshIdAndPreview(true));
    expIdEl.addEventListener('input', () => refreshIdAndPreview(false));
    descEl.addEventListener('input', () => refreshIdAndPreview(false));
    refreshIdAndPreview(true);

    const { el: hypoEl } = createLabeledField(form, '假设与停止条件（可选）', 'textarea', {
      placeholder: '本次实验验证的核心假设…',
    });

    addModalFooter(form, this, '创建实验卡', async () => {
      const proj = projEl.value;
      const id = expIdEl.value.trim();
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)) {
        new Notice('实验编号请以英文字母或数字开头，仅使用英文字母、数字、连字符和下划线');
        return;
      }
      const desc = sanitizeName(descEl.value).replace(/\s+/g, '_');
      if (!proj || !id || !desc) {
        new Notice('请选择课题并填写编号与简短描述');
        return;
      }
      const dir = normalizePath(`${projectLocation(this.app, proj)}/实验`);
      const title = `${id}_${desc}`;
      const path = normalizePath(`${dir}/${title}.md`);
      if (this.app.vault.getAbstractFileByPath(path)) {
        new Notice(`文件已存在：${path}`);
        return;
      }
      await ensureFolder(this.app.vault, dir);
      const today = formatYMD();
      const content = `---
type: experiment
exp_id: ${yamlQuote(id)}
project: ${yamlQuote('[[' + proj + ']]')}
status: ${statusEl.value}
created: ${today}
ai_draft: false
tags:
  - 实验
---

# ${title}

${today} · [[${proj}]] · ${noteLink('expIndex', '实验索引')}

## 项目与实验编号

- 课题：[[${proj}]]
- 编号：${id}

## 假设和停止条件

${hypoEl.value.trim()}

## 数据版本、样本和时间窗

## 脚本、参数和输出路径

## 估计结果、区间与诊断

## 决策与下一步
`;
      const created = await this.app.vault.create(path, content);
      await this.app.workspace.getLeaf(false).openFile(created);
      new Notice(`已创建实验卡：${title}.md`);
      this.close();
      if (this.onDone) this.onDone();
    });
    setTimeout(() => descEl.focus(), 40);
  }
}

class NewProjectModal extends Modal {
  constructor(app, onDone) {
    super(app);
    this.onDone = onDone;
  }

  onOpen() {
    this.modalEl.addClass('rw-wb-modal');
    this.setTitle('新建研究课题');
    const form = this.contentEl.createEl('form', { cls: 'rw-wb-form' });
    const { el: nameEl } = createLabeledField(form, '课题名称', 'input', {
      type: 'text',
      placeholder: '课题名称也将用于文件夹和主页命名',
    });
    const row1 = form.createDiv({ cls: 'rw-wb-field-row' });
    const { el: domainEl } = createLabeledField(row1, '领域标签', 'input', {
      type: 'text',
      placeholder: '填写研究领域',
    });
    const { el: stageEl } = createLabeledField(row1, '当前阶段', 'select');
    for (const s of ALL_STAGES) stageEl.createEl('option', { value: s, text: s });

    const { el: qEl } = createLabeledField(form, '核心科学问题', 'textarea', {
      placeholder: '只填写你实际准备研究的问题…',
    });
    const row2 = form.createDiv({ cls: 'rw-wb-field-row' });
    const { el: nextEl } = createLabeledField(row2, '下一步具体动作（可空）', 'input', {
      type: 'text',
      placeholder: '写下准备采取的下一步行动',
    });
    const { el: ddlEl } = createLabeledField(row2, 'DDL（可空）', 'input', { type: 'date' });

    addModalFooter(form, this, '创建课题', async () => {
      const name = sanitizeName(nameEl.value);
      if (!name) {
        new Notice('请填写课题名称');
        return;
      }
      if (name.startsWith('.') || name.endsWith('.') || /[\[\]#^]/.test(name) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
        new Notice('课题名不能使用隐藏或系统保留名称，请避开方括号、井号、脱字符和末尾的点');
        return;
      }
      if (getProjectNames(this.app).some(other => other.normalize().toLowerCase() === name.normalize().toLowerCase())) {
        new Notice('库内已有同名课题主页，请使用现有主页或另取名称');
        return;
      }
      const dir = normalizePath(`${PATHS.projectsDir}/${name}`);
      const path = normalizePath(`${dir}/${name}.md`);
      if (this.app.vault.getAbstractFileByPath(path)) {
        new Notice(`课题已存在：${name}`);
        return;
      }
      await ensureFolder(this.app.vault, dir);
      const today = formatYMD();
      const content = `---
type: project
status: 进行中
stage: ${stageEl.value}
domain: ${yamlQuote(domainEl.value.trim())}
next_step: ${yamlQuote(nextEl.value.trim())}
ddl: ${yamlQuote(ddlEl.value)}
created: ${today}
tags:
  - 课题
---

${noteLink('expIndex', '实验索引')} · ${noteLink('readingQueue', '阅读队列')}

# ${name}

## 科学问题

${qEl.value.trim()}

## 核查重点

## 研究记录

| 日期 | 假设或决策 | 实验与证据 | 下一步 |
| --- | --- | --- | --- |

## 本课题实验

\`\`\`dataview
TABLE WITHOUT ID file.link AS "实验", exp_id AS "编号", status AS "状态", dateformat(file.mtime, "MM-dd") AS "更新"
FROM ${JSON.stringify(PATHS.projectsDir)}
WHERE type = "experiment" AND (project = this.file.link OR project = this.file.name OR startswith(file.folder, this.file.folder))
SORT exp_id ASC, file.mtime DESC
\`\`\`

## 本课题稿件与产出

\`\`\`dataview
TABLE WITHOUT ID file.link AS "稿件/基金", stage AS "阶段", target_venue AS "目标期刊", dateformat(file.mtime, "MM-dd") AS "更新"
FROM ${JSON.stringify(PATHS.projectsDir)}
WHERE (type = "manuscript" OR type = "grant") AND (project = this.file.link OR project = this.file.name OR startswith(file.folder, this.file.folder))
SORT file.mtime DESC
\`\`\`

## 关联文献

\`\`\`dataview
TABLE WITHOUT ID file.link AS "文献", evidence_level AS "证据层次", zotero_key AS "条目键", choice(ai_draft, "AI草稿", "人工") AS "来源"
FROM ${JSON.stringify(PATHS.litCardsDir)}
WHERE type = "literature" AND (contains(projects, this.file.link) OR contains(projects, this.file.name))
SORT evidence_level DESC, file.name ASC
\`\`\`

## 资料入口

${noteLink('readingQueue', '阅读队列')} · ${noteLink('expIndex', '实验索引')} · ${noteLink('methodIndex', '方法手册')} · ${noteLink('dataIndex', '数据目录')} · ${noteLink('msIndex', '稿件进度')}
`;
      const created = await this.app.vault.create(path, content);
      await this.app.workspace.getLeaf(false).openFile(created);
      new Notice(`已创建课题：${name}`);
      this.close();
      if (this.onDone) this.onDone();
    });
    setTimeout(() => nameEl.focus(), 40);
  }
}

class NewAdvisorTaskModal extends Modal {
  constructor(app, onDone) {
    super(app);
    this.onDone = onDone;
  }

  onOpen() {
    this.modalEl.addClass('rw-wb-modal');
    this.setTitle('新建导师交办任务');
    const form = this.contentEl.createEl('form', { cls: 'rw-wb-form' });

    const { el: titleEl } = createLabeledField(form, '任务主题', 'input', {
      type: 'text',
      placeholder: '填写任务主题',
    });

    const row1 = form.createDiv({ cls: 'rw-wb-field-row' });
    const { el: statusEl } = createLabeledField(row1, '状态', 'select');
    for (const s of ADVISOR_TASK_STATUSES) {
      statusEl.createEl('option', { value: s, text: s });
    }
    const { el: ddlEl } = createLabeledField(row1, '截止日期（DDL，可空）', 'input', {
      type: 'date',
    });

    const row2 = form.createDiv({ cls: 'rw-wb-field-row' });
    const { el: deliverableEl } = createLabeledField(row2, '交付物（可空）', 'input', {
      type: 'text',
      placeholder: '填写预期交付的材料',
    });
    const { el: sourceEl } = createLabeledField(row2, '来源（可空）', 'input', {
      type: 'text',
      placeholder: '填写任务来源',
    });

    const { el: projEl } = createLabeledField(form, '关联课题（可选）', 'select');
    projEl.createEl('option', { value: '', text: '不绑定特定课题' });
    for (const p of getProjectNames(this.app)) {
      projEl.createEl('option', { value: p, text: p });
    }

    const { el: noteEl } = createLabeledField(form, '任务要求简述（可空）', 'textarea', {
      rows: 3,
      placeholder: '记下老师的关键要求、格式或注意事项…',
    });

    addModalFooter(form, this, '创建任务卡', async () => {
      const title = sanitizeName(titleEl.value);
      if (!title) {
        new Notice('请填写任务主题');
        return;
      }
      const today = formatYMD();
      const dir = normalizePath(PATHS.advisorTaskDir);
      const path = normalizePath(`${dir}/${today}_${title}.md`);
      if (this.app.vault.getAbstractFileByPath(path)) {
        new Notice(`文件已存在：${path}`);
        return;
      }
      await ensureFolder(this.app.vault, dir);
      const proj = projEl.value;
      const projVal = proj ? yamlQuote('[[' + proj + ']]') : '""';
      const ddlVal = ddlEl.value ? ddlEl.value.trim() : '';
      const delivVal = deliverableEl.value.trim();
      const srcVal = sourceEl.value.trim();
      const reqText = noteEl.value.trim();

      const content = `---
type: advisor_task
status: ${statusEl.value}
ddl: ${yamlQuote(ddlVal)}
deliverable: ${yamlQuote(delivVal)}
source: ${yamlQuote(srcVal)}
project: ${projVal}
created: ${today}
tags:
  - 导师任务
---

# ${title}

${today}${proj ? ` · [[${proj}]]` : ''}

## 任务背景与要求

- 安排来源：${srcVal || '待补充'}
- 核心要求：${reqText || '待补充'}
- 截止时间：${ddlVal || '待定'}
- 交付形式：${delivVal || '待定'}

## 交付清单

- [ ] 明确要求与完成标准
- [ ] 完成初版材料
- [ ] 自查并发送老师
- [ ] 根据反馈修改定稿

## 过程记录与版本链接

- 

## 老师反馈与修改记录

- 
`;
      const created = await this.app.vault.create(path, content);
      await this.app.workspace.getLeaf(false).openFile(created);
      new Notice(`已创建导师任务：${title}`);
      this.close();
      if (this.onDone) this.onDone();
    });
    setTimeout(() => titleEl.focus(), 40);
  }
}

class NewManuscriptModal extends Modal {
  constructor(app, onDone) {
    super(app);
    this.onDone = onDone;
  }

  onOpen() {
    this.modalEl.addClass('rw-wb-modal');
    this.setTitle('新建稿件 / 基金构思');
    const form = this.contentEl.createEl('form', { cls: 'rw-wb-form' });
    const row1 = form.createDiv({ cls: 'rw-wb-field-row' });
    const { el: typeEl } = createLabeledField(row1, '类型', 'select');
    typeEl.createEl('option', { value: 'manuscript', text: '论文稿件（manuscript）' });
    typeEl.createEl('option', { value: 'grant', text: '基金构思（grant）' });

    const { el: projEl } = createLabeledField(row1, '所属课题', 'select');
    projEl.createEl('option', { value: '', text: '跨课题（存入 基金与选题/）' });
    for (const p of getProjectNames(this.app)) {
      projEl.createEl('option', { value: p, text: p });
    }

    const { el: titleEl } = createLabeledField(form, '标题', 'input', {
      type: 'text',
      placeholder: '填写稿件或基金标题',
    });

    const row2 = form.createDiv({ cls: 'rw-wb-field-row' });
    const { el: stageEl } = createLabeledField(row2, '阶段', 'select');
    for (const s of MS_STAGES) stageEl.createEl('option', { value: s, text: s });
    const { el: venueEl } = createLabeledField(row2, '目标期刊 / 项目类别（可空）', 'input', {
      type: 'text',
      placeholder: '填写目标期刊或基金项目',
    });

    addModalFooter(form, this, '创建文档', async () => {
      const title = sanitizeName(titleEl.value);
      if (!title) {
        new Notice('请填写标题');
        return;
      }
      const proj = projEl.value;
      const isGrant = typeEl.value === 'grant';
      const dir = proj && !isGrant
        ? normalizePath(`${projectLocation(this.app, proj)}/写作`)
        : normalizePath(PATHS.grantsDir);
      const path = normalizePath(`${dir}/${title}.md`);
      if (this.app.vault.getAbstractFileByPath(path)) {
        new Notice(`文件已存在：${path}`);
        return;
      }
      await ensureFolder(this.app.vault, dir);
      const today = formatYMD();
      const projVal = proj ? yamlQuote('[[' + proj + ']]') : '""';
      const content = `---
type: ${typeEl.value}
project: ${projVal}
stage: ${stageEl.value}
target_venue: ${yamlQuote(venueEl.value.trim())}
created: ${today}
tags:
  - 写作${isGrant ? '\n  - 基金' : ''}
---

# ${title}

${today} · ${noteLink('msIndex', '稿件进度')}${proj ? ` · [[${proj}]]` : ''}

## 核心论点与贡献

## 结构大纲

## 论点与证据矩阵

| 论点 | 原文或实验 | 图表和字段 | 不确定性与边界 |
| --- | --- | --- | --- |

## 审稿与返修记录

| 轮次/意见 | 决定 | 修改位置 | 核验状态 |
| --- | --- | --- | --- |
`;
      const created = await this.app.vault.create(path, content);
      await this.app.workspace.getLeaf(false).openFile(created);
      new Notice(`已创建：${title}.md`);
      this.close();
      if (this.onDone) this.onDone();
    });
    setTimeout(() => titleEl.focus(), 40);
  }
}

class NewMeetingModal extends Modal {
  constructor(app, onDone) {
    super(app);
    this.onDone = onDone;
  }

  onOpen() {
    this.modalEl.addClass('rw-wb-modal');
    this.setTitle('新建会议记录');
    const form = this.contentEl.createEl('form', { cls: 'rw-wb-form' });
    const row1 = form.createDiv({ cls: 'rw-wb-field-row' });
    const { el: dateEl } = createLabeledField(row1, '日期', 'input', { type: 'date', value: formatYMD() });
    const { el: scopeEl } = createLabeledField(row1, '归属范围', 'select');
    scopeEl.createEl('option', { value: '', text: `跨课题综合会议（${PATHS.meetingDir}/）` });
    for (const p of getProjectNames(this.app)) {
      scopeEl.createEl('option', { value: p, text: `单课题：${p}` });
    }

    const { el: topicEl } = createLabeledField(form, '简短主题', 'input', {
      type: 'text',
      placeholder: '概括会议议题',
    });

    addModalFooter(form, this, '创建会议记录', async () => {
      const date = dateEl.value || formatYMD();
      const topic = sanitizeName(topicEl.value).replace(/\s+/g, '_');
      if (!topic) {
        new Notice('请填写会议主题');
        return;
      }
      const proj = scopeEl.value;
      const dir = proj
        ? normalizePath(`${projectLocation(this.app, proj)}/会议`)
        : normalizePath(PATHS.meetingDir);
      const title = `${date}_${topic}`;
      const path = normalizePath(`${dir}/${title}.md`);
      if (this.app.vault.getAbstractFileByPath(path)) {
        new Notice(`文件已存在：${path}`);
        return;
      }
      await ensureFolder(this.app.vault, dir);
      const projYaml = proj ? `\n  - ${yamlQuote('[[' + proj + ']]')}` : ' []';
      const content = `---
type: meeting
date: ${date}
projects:${projYaml}
ai_draft: false
tags:
  - 会议
---

# ${title}

${date} · ${noteLink('meetingIndex', '会议与汇报')}${proj ? ` · [[${proj}]]` : ''}

## 议题与项目

## 决定及依据

## 负责人和期限
`;
      const created = await this.app.vault.create(path, content);
      await this.app.workspace.getLeaf(false).openFile(created);
      new Notice(`已创建会议记录：${title}.md`);
      this.close();
      if (this.onDone) this.onDone();
    });
    setTimeout(() => topicEl.focus(), 40);
  }
}

class NewMethodDataModal extends Modal {
  constructor(app, onDone) {
    super(app);
    this.onDone = onDone;
  }

  onOpen() {
    this.modalEl.addClass('rw-wb-modal');
    this.setTitle('新建方法 / 数据集卡');
    const form = this.contentEl.createEl('form', { cls: 'rw-wb-form' });
    const row1 = form.createDiv({ cls: 'rw-wb-field-row' });
    const { el: typeEl } = createLabeledField(row1, '类型', 'select');
    typeEl.createEl('option', { value: 'method', text: '通用方法（方法/）' });
    typeEl.createEl('option', { value: 'dataset', text: '独立数据集（数据/）' });
    const { el: statusEl } = createLabeledField(row1, '状态', 'select');
    for (const s of MD_STATUSES) statusEl.createEl('option', { value: s, text: s });

    const { el: nameEl } = createLabeledField(form, '名称', 'input', {
      type: 'text',
      placeholder: '填写方法或数据集名称',
    });
    const { el: catEl } = createLabeledField(form, '类别/方向（可空）', 'input', {
      type: 'text',
      placeholder: '填写类别或研究方向',
    });

    addModalFooter(form, this, '创建卡片', async () => {
      const name = sanitizeName(nameEl.value);
      if (!name) {
        new Notice('请填写名称');
        return;
      }
      const isMethod = typeEl.value === 'method';
      const dir = normalizePath(isMethod ? PATHS.methodsSubDir : PATHS.dataSubDir);
      const path = normalizePath(`${dir}/${name}.md`);
      if (this.app.vault.getAbstractFileByPath(path)) {
        new Notice(`文件已存在：${path}`);
        return;
      }
      await ensureFolder(this.app.vault, dir);
      const today = formatYMD();
      const content = `---
type: ${typeEl.value}
category: ${yamlQuote(catEl.value.trim())}
status: ${statusEl.value}
created: ${today}
tags:
  - 方法与数据
---

# ${name}

${today} · ${noteLink('methodIndex', '方法手册')} · ${noteLink('dataIndex', '数据目录')}

## 适用前提与边界

## 数据版本与路径（如为数据集）

- 版本与时间范围：
- 下载日期与引用：
- 校验值：
- 本地路径 / 服务器路径：
- 使用实验：

## 常见陷阱与失败条件

## 实际使用案例
`;
      const created = await this.app.vault.create(path, content);
      await this.app.workspace.getLeaf(false).openFile(created);
      new Notice(`已创建：${name}.md`);
      this.close();
      if (this.onDone) this.onDone();
    });
    setTimeout(() => nameEl.focus(), 40);
  }
}

class ProjectEditModal extends Modal {
  constructor(app, project, onDone) {
    super(app);
    this.project = project;
    this.onDone = onDone;
  }

  onOpen() {
    this.modalEl.addClass('rw-wb-modal');
    this.setTitle(`更新课题状态 · ${this.project.name}`);
    const form = this.contentEl.createEl('form', { cls: 'rw-wb-form' });
    const row1 = form.createDiv({ cls: 'rw-wb-field-row' });
    const { el: stageEl } = createLabeledField(row1, '当前阶段', 'select');
    for (const s of ALL_STAGES) {
      const opt = stageEl.createEl('option', { value: s, text: s });
      if (s === this.project.stage) opt.selected = true;
    }
    const { el: statusEl } = createLabeledField(row1, '课题状态', 'select');
    for (const st of PROJECT_STATUSES) {
      const opt = statusEl.createEl('option', { value: st, text: st });
      if (st === this.project.status) opt.selected = true;
    }
    const { el: nextEl } = createLabeledField(form, '下一步具体动作', 'textarea', {
      placeholder: '写入 YAML next_step 字段…',
    });
    nextEl.value = this.project.nextStep || '';

    const { el: ddlEl } = createLabeledField(form, 'DDL 日期（可空）', 'input', {
      type: 'date',
      value: this.project.ddl ? String(this.project.ddl).slice(0, 10) : '',
    });

    const { el: wsIdEl } = createLabeledField(form, '工程台项目 ID（workspace_project_id，可空）', 'input', {
      type: 'text',
      placeholder: '填写外部工程台的项目标识',
      value: this.project.workspaceProjectId || '',
    });

    addModalFooter(form, this, '保存到 YAML', async () => {
      await this.app.fileManager.processFrontMatter(this.project.file, (fm) => {
        fm.stage = stageEl.value;
        fm.status = statusEl.value;
        fm.next_step = nextEl.value.trim();
        fm.ddl = ddlEl.value || '';
        fm.workspace_project_id = wsIdEl.value.trim();
      });
      new Notice(`已更新课题：${this.project.name}`);
      this.close();
      if (this.onDone) this.onDone();
    });
  }
}

class ProjectTasksModal extends Modal {
  constructor(app, project, onToggleTask, onDone) {
    super(app);
    this.project = project;
    this.onToggleTask = onToggleTask;
    this.onDone = onDone;
  }

  async onOpen() {
    this.modalEl.addClass('rw-wb-modal');
    this.setTitle(`${this.project.name} · 任务清单`);
    await this.renderBody();
  }

  async renderBody() {
    this.contentEl.empty();
    const content = await this.app.vault.cachedRead(this.project.file);
    const tasks = parseTasksFromContent(this.project.file, content);

    const addForm = this.contentEl.createEl('form', { cls: 'rw-wb-task-add-row' });
    const input = addForm.createEl('input', {
      cls: 'rw-wb-input',
      attr: { type: 'text', placeholder: '添加新任务到该课题主页「## 课题任务」…' },
    });
    addForm.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-amber rw-wb-btn-sm',
      text: '+ 添加',
      attr: { type: 'submit' },
    });
    addForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      await appendToSectionOrEnd(this.app, this.project.file.path, '## 课题任务', `- [ ] ${text}`, false);
      input.value = '';
      await this.renderBody();
      if (this.onDone) this.onDone();
    });

    const list = this.contentEl.createDiv({ cls: 'rw-wb-modal-list' });
    if (!tasks.length) {
      list.createDiv({ cls: 'rw-wb-empty', text: '当前课题主页暂无待办任务，可以在上方直接添加。' });
    } else {
      for (const t of tasks) {
        const row = list.createDiv({ cls: `rw-wb-modal-task-row${t.completed ? ' is-done' : ''}` });
        const cb = row.createEl('input', { attr: { type: 'checkbox' } });
        cb.checked = t.completed;
        row.createSpan({ text: t.text });
        cb.addEventListener('change', async () => {
          await this.onToggleTask(t);
          await this.renderBody();
        });
      }
    }

    const foot = this.contentEl.createDiv({ cls: 'rw-wb-modal-footer' });
    const openBtn = foot.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-soft',
      text: '打开课题主页',
      attr: { type: 'button' },
    });
    openBtn.addEventListener('click', () => {
      this.app.workspace.getLeaf(false).openFile(this.project.file);
      this.close();
    });
    const closeBtn = foot.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-primary',
      text: '关闭',
      attr: { type: 'button' },
    });
    closeBtn.addEventListener('click', () => this.close());
  }
}

class ManageDdlModal extends Modal {
  constructor(plugin, onDone) {
    super(plugin.app);
    this.plugin = plugin;
    this.onDone = onDone;
  }

  onOpen() {
    this.modalEl.addClass('rw-wb-modal');
    this.setTitle('管理重要 DDL');
    this.renderBody();
  }

  renderBody() {
    this.contentEl.empty();
    const list = this.contentEl.createDiv({ cls: 'rw-wb-modal-list' });
    const ddls = this.plugin.settings.ddls || [];
    if (!ddls.length) {
      list.createDiv({ cls: 'rw-wb-empty', text: '暂无 DDL，请在下方添加。' });
    } else {
      ddls.forEach((d, idx) => {
        const row = list.createDiv({ cls: 'rw-wb-modal-ddl-row' });
        const info = row.createDiv();
        info.createEl('strong', { text: (idx === 0 ? '★ ' : '') + d.title });
        info.createDiv({
          cls: 'rw-wb-ddl-date',
          text: `${d.date.replace('T', ' ').slice(0, 16)}${d.note ? ` · ${d.note}` : ''}`,
        });
        const ops = row.createDiv({ cls: 'rw-wb-card-actions' });
        if (idx > 0) {
          const pinBtn = ops.createEl('button', {
            cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-soft',
            text: '置顶',
            attr: { type: 'button' },
          });
          pinBtn.addEventListener('click', async () => {
            ddls.splice(idx, 1);
            ddls.unshift(d);
            await this.plugin.saveSettings();
            this.renderBody();
            if (this.onDone) this.onDone();
          });
        }
        const delBtn = ops.createEl('button', {
          cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-danger',
          text: '删除',
          attr: { type: 'button' },
        });
        delBtn.addEventListener('click', async () => {
          ddls.splice(idx, 1);
          await this.plugin.saveSettings();
          this.renderBody();
          if (this.onDone) this.onDone();
        });
      });
    }

    const form = this.contentEl.createEl('form', { cls: 'rw-wb-form' });
    const { el: titleEl } = createLabeledField(form, '新增 DDL 名称', 'input', {
      type: 'text',
      placeholder: '填写截止事项',
    });
    const row = form.createDiv({ cls: 'rw-wb-field-row' });
    const { el: dtEl } = createLabeledField(row, '截止时间', 'input', {
      type: 'datetime-local',
      value: `${formatYMD()}T23:59`,
    });
    const { el: noteEl } = createLabeledField(row, '备注（可空）', 'input', {
      type: 'text',
      placeholder: '填写补充说明',
    });

    addModalFooter(form, this, '添加 DDL', async () => {
      const title = titleEl.value.trim();
      const dt = dtEl.value;
      if (!title || !dt) {
        new Notice('请填写 DDL 名称与截止时间');
        return;
      }
      this.plugin.settings.ddls = this.plugin.settings.ddls || [];
      this.plugin.settings.ddls.unshift({
        id: genId('ddl'),
        title,
        date: dt.length === 16 ? `${dt}:00` : dt,
        note: noteEl.value.trim(),
      });
      await this.plugin.saveSettings();
      new Notice(`已添加 DDL：${title}`);
      this.renderBody();
      if (this.onDone) this.onDone();
    });
  }
}

class AddEventModal extends Modal {
  constructor(plugin, presetDate, onDone) {
    super(plugin.app);
    this.plugin = plugin;
    this.presetDate = presetDate || formatYMD();
    this.onDone = onDone;
  }

  onOpen() {
    this.modalEl.addClass('rw-wb-modal');
    this.setTitle('添加日历日程');
    const form = this.contentEl.createEl('form', { cls: 'rw-wb-form' });
    const row = form.createDiv({ cls: 'rw-wb-field-row' });
    const { el: dateEl } = createLabeledField(row, '日期', 'input', {
      type: 'date',
      value: this.presetDate,
    });
    const { el: timeEl } = createLabeledField(row, '时间（可空）', 'input', {
      type: 'text',
      placeholder: 'HH:mm',
    });
    const { el: titleEl } = createLabeledField(form, '日程内容', 'input', {
      type: 'text',
      placeholder: '填写日程主题',
    });

    addModalFooter(form, this, '保存日程', async () => {
      const title = titleEl.value.trim();
      if (!title || !dateEl.value) {
        new Notice('请填写日期与日程内容');
        return;
      }
      this.plugin.settings.events = this.plugin.settings.events || [];
      this.plugin.settings.events.push({
        id: genId('evt'),
        date: dateEl.value,
        time: timeEl.value.trim(),
        title,
      });
      this.plugin.settings.events.sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
      await this.plugin.saveSettings();
      new Notice(`已添加日程：${title}`);
      this.close();
      if (this.onDone) this.onDone();
    });
    setTimeout(() => titleEl.focus(), 40);
  }
}

module.exports = { QuickCaptureModal, NewLiteratureModal, NewExperimentModal, NewProjectModal, NewAdvisorTaskModal, NewManuscriptModal, NewMeetingModal, NewMethodDataModal, ProjectEditModal, ProjectTasksModal, ManageDdlModal, AddEventModal };
