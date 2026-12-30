'use strict';
const { ItemView, Modal, Notice, normalizePath } = require('obsidian');
const { validatePath, inspectInput } = require('../paths.cjs');
const { VIEW_TYPE_MANUSCRIPTS, PAPER_STATUSES, PATHS, pad2, formatYMD, ensureFolder, createLabeledField } = require('./base.cjs');

/* ---------- Manuscript Library ---------- */

function formatFileSizeMB(bytes) {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatShortDateTime(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function classifyDocxRole(relPath) {
  const name = relPath.split(/[\\/]/).pop().toLowerCase();
  if (/cover.?letter|response|rebuttal|回复|意见回复/.test(name)) return 'cover';
  if (/^(si[_\s-]|supplementary|supporting)/.test(name) || /_si[_\s.-]|supplement/.test(name)) return 'si';
  return 'ms';
}

function resolveManuscriptDir(app, settings) {
  const req = typeof window.require === 'function' ? window.require : null;
  if (!req) return String(settings?.manuscriptLibraryDir || '').trim();
  let fs;
  let pathMod;
  let os;
  try {
    fs = req('fs');
    pathMod = req('path');
    os = req('os');
  } catch {
    return String(settings?.manuscriptLibraryDir || '').trim();
  }
  const isMac = typeof process !== 'undefined' && process.platform === 'darwin';
  if (!isMac) {
    return String(settings?.manuscriptLibraryDir || '').trim();
  }
  const explicitMac = String(settings?.manuscriptLibraryDirMac || '').trim();
  if (explicitMac) {
    return explicitMac.startsWith('~/')
      ? pathMod.join(os.homedir(), explicitMac.slice(2))
      : explicitMac;
  }
  return '';
}

function scanManuscriptFolder(rootDir) {
  const req = typeof window.require === 'function' ? window.require : null;
  if (!req) return { ok: false, error: '当前环境不支持读取本地磁盘目录。', folders: [], rootFiles: [] };
  let fs;
  let pathMod;
  try {
    fs = req('fs');
    pathMod = req('path');
  } catch {
    return { ok: false, error: '无法加载文件系统模块。', folders: [], rootFiles: [] };
  }
  const cleanRoot = String(rootDir || '').trim();
  const problem = error => ({ ok: false, error, folders: [], rootFiles: [] });
  if (!cleanRoot) return problem('尚未配置稿件库，请在插件设置中指定本机文件夹。');
  if (!validatePath(cleanRoot)) return problem('请填写稿件库的本机绝对路径，不能使用磁盘根目录或网络路径。');
  try {
    if (!inspectInput(cleanRoot)?.isDirectory()) return problem('未找到稿件库目录，请检查路径和磁盘连接。');
  } catch (error) {
    return problem(error.code ? '无法访问稿件库，请检查读取权限。' : error.message);
  }

  const walk = (dir, base, out) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('~$') || ent.name.startsWith('.')) continue;
      const full = pathMod.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === '__pycache__') continue;
        walk(full, base, out);
      } else if (ent.isFile()) {
        let stat;
        try {
          stat = fs.lstatSync(full);
          if (!stat.isFile()) continue;
        } catch {
          continue;
        }
        out.push({
          full,
          rel: pathMod.relative(base, full),
          name: ent.name,
          ext: pathMod.extname(ent.name).toLowerCase(),
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        });
      }
    }
  };

  let topEntries = [];
  try {
    topEntries = fs.readdirSync(cleanRoot, { withFileTypes: true });
  } catch (err) {
    return { ok: false, error: `读取目录失败：${err.message}`, folders: [], rootFiles: [] };
  }

  const folders = [];
  const rootFiles = [];
  for (const ent of topEntries) {
    if (ent.name.startsWith('~$') || ent.name.startsWith('.') || ent.name === 'node_modules' || ent.name === '__pycache__') continue;
    const full = pathMod.join(cleanRoot, ent.name);
    if (ent.isDirectory()) {
      const files = [];
      walk(full, full, files);
      const totalBytes = files.reduce((s, f) => s + f.size, 0);
      const docs = files
        .filter((f) => f.ext === '.docx' || f.ext === '.doc')
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      const latestMs = docs.find((d) => classifyDocxRole(d.rel) === 'ms' && !/old version/i.test(d.rel))
        || docs.find((d) => classifyDocxRole(d.rel) === 'ms')
        || docs[0]
        || null;
      const latestSi = docs.find((d) => classifyDocxRole(d.rel) === 'si' && !/old version/i.test(d.rel))
        || docs.find((d) => classifyDocxRole(d.rel) === 'si')
        || null;
      const latestCover = docs.find((d) => classifyDocxRole(d.rel) === 'cover') || null;
      const lastMtime = files.reduce((m, f) => Math.max(m, f.mtimeMs), 0);
      folders.push({
        name: ent.name,
        fullPath: full,
        totalFiles: files.length,
        totalBytes,
        docs,
        latestMs,
        latestSi,
        latestCover,
        lastMtime,
      });
    } else if (ent.isFile()) {
      try {
        const stat = fs.lstatSync(full);
        if (!stat.isFile()) continue;
        rootFiles.push({
          name: ent.name,
          full,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        });
      } catch {
        // ignore unreadable file
      }
    }
  }
  folders.sort((a, b) => b.lastMtime - a.lastMtime);
  rootFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return { ok: true, root: cleanRoot, folders, rootFiles };
}

class EditPaperMetaModal extends Modal {
  constructor(app, paperName, meta, onSave) {
    super(app);
    this.paperName = paperName;
    this.meta = Object.assign({ status: '', venue: '', note: '' }, meta || {});
    this.onSave = onSave;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('rw-wb-modal');
    contentEl.createEl('h2', { text: `编辑稿件信息 · ${this.paperName}` });
    const form = contentEl.createDiv({ cls: 'rw-wb-form' });
    const { el: statusEl } = createLabeledField(form, '当前状态', 'select');
    for (const status of ['', ...PAPER_STATUSES]) statusEl.createEl('option', { value: status, text: status || '待归类' });
    statusEl.value = this.meta.status || '';
    const { el: venueEl } = createLabeledField(form, '目标 / 发表期刊', 'input', {
      placeholder: '填写期刊或会议名称',
      value: this.meta.venue || '',
    });
    const { el: noteEl } = createLabeledField(form, '简短备注', 'textarea', {
      placeholder: '记录审稿进度、截止日期或发表信息',
      value: this.meta.note || '',
    });
    const footer = form.createDiv({ cls: 'rw-wb-modal-footer' });
    const cancel = footer.createEl('button', { cls: 'rw-wb-btn', text: '取消', attr: { type: 'button' } });
    cancel.addEventListener('click', () => this.close());
    const save = footer.createEl('button', { cls: 'rw-wb-btn rw-wb-btn-primary', text: '保存', attr: { type: 'button' } });
    save.addEventListener('click', async () => {
      await this.onSave({
        status: statusEl.value,
        venue: venueEl.value.trim(),
        note: noteEl.value.trim(),
      });
      this.close();
    });
  }
}

class RwManuscriptLibraryView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.filterStatus = 'ALL';
    this.searchQuery = '';
    this.expandedHistory = new Set();
    this.collapsedGroups = new Set(['已发表', '合作/其他']);
    this.scanResult = null;
  }

  getViewType() {
    return VIEW_TYPE_MANUSCRIPTS;
  }

  getDisplayText() {
    return '小论文稿件库';
  }

  getIcon() {
    return 'file-text';
  }

  async onOpen() {
    this.refreshScan();
    this.renderFull();
  }

  refreshScan() {
    this.resolvedDir = resolveManuscriptDir(this.app, this.plugin.settings);
    this.scanResult = scanManuscriptFolder(this.resolvedDir);
  }

  getMeta(name) {
    const map = this.plugin.settings.manuscriptMeta || {};
    return Object.hasOwn(map,name) ? map[name] : { status: '', venue: '', note: '' };
  }

  async setMeta(name, patch) {
    if (!this.plugin.settings.manuscriptMeta) this.plugin.settings.manuscriptMeta = {};
    this.plugin.settings.manuscriptMeta = { ...this.plugin.settings.manuscriptMeta, [name]: { ...this.getMeta(name), ...patch } };
    await this.plugin.saveSettings();
    this.renderBodyOnly();
  }

  async createTrackingNote(folder, meta) {
    const safeTitle = folder.name.replace(/[\\/:*?"<>|]/g, '_');
    const notePath = normalizePath(`${PATHS.grantsDir}/${safeTitle}.md`);
    let file = this.app.vault.getAbstractFileByPath(notePath);
    if (!file) {
      const folderUrl = `file:///${folder.fullPath.replace(/\\/g, '/').split('/').map((seg, i) => (i === 0 && seg.endsWith(':') ? seg : encodeURIComponent(seg))).join('/')}`;
      const body = [
        '---',
        'type: manuscript',
        'project: ""',
        `stage: ${meta.status === '已发表' ? '已接收' : meta.status === '审稿中' ? '返修' : '初稿'}`,
        `target_venue: ${JSON.stringify(String(meta.venue || ''))}`,
        `created: ${formatYMD()}`,
        'tags:',
        '  - 写作',
        '---',
        '',
        '[[稿件进度]]',
        '',
        `# ${folder.name}`,
        '',
        `- 原稿目录：[打开小论文文件夹](${folderUrl})`,
        folder.latestMs ? `- 当前检测主稿：\`${folder.latestMs.rel}\`（${formatShortDateTime(folder.latestMs.mtimeMs)}）` : '- 当前检测主稿：待确认',
        meta.note ? `- 备注：${meta.note}` : '',
        '',
        '## 修改要点与审稿记录',
        '',
        '- [ ] ',
        '',
      ].filter((line) => line !== undefined).join('\n');
      await ensureFolder(this.app, PATHS.grantsDir);
      file = await this.app.vault.create(notePath, body);
      new Notice(`已创建写作跟踪卡：${safeTitle}`);
    } else {
      new Notice(`已存在跟踪卡，正在打开：${safeTitle}`);
    }
    this.app.workspace.getLeaf(false).openFile(file);
  }

  openPath(targetPath) {
    try {
      const info=inspectInput(targetPath);
      if (!info || !(info.isDirectory() || (info.isFile() && /\.(?:docx?|xlsx?|pptx?|pdf|rtf|txt|md|csv|tex|png|jpe?g|tiff?)$/i.test(targetPath)))) {
        return new Notice('请在文件夹中核对该文件后手动打开。');
      }
      const electron = window.require ? window.require('electron') : null;
      if (electron && electron.shell && typeof electron.shell.openPath === 'function') {
        electron.shell.openPath(targetPath).then(error => { if (error) new Notice('无法直接打开，请检查文件及其默认应用。'); });
        return;
      }
    } catch {
      // ignore
    }
    new Notice(`请手动打开：${targetPath}`);
  }

  renderFull() {
    const container = this.containerEl.children[1];
    container.empty();
    container.addClass('rw-wb');
    const shell = container.createDiv({ cls: 'rw-wb-shell' });

    const head = shell.createDiv({ cls: 'rw-wb-section-head' });
    const left = head.createDiv();
    left.createEl('h2', { cls: 'rw-wb-section-title', text: '小论文稿件库' });
    left.createDiv({
      cls: 'rw-wb-gal-sub',
      text: `原位读取 ${this.resolvedDir || resolveManuscriptDir(this.app, this.plugin.settings)} · 按系统自动切换路径，不搬动原文件`,
    });

    const right = head.createDiv({ cls: 'rw-wb-section-meta' });
    const backBtn = right.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-sm rw-wb-btn-soft',
      text: '← 返回工作台',
      attr: { type: 'button' },
    });
    backBtn.addEventListener('click', () => this.plugin.activateView());
    const openRootBtn = right.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-sm rw-wb-btn-soft',
      text: '打开总目录 ↗',
      attr: { type: 'button' },
    });
    openRootBtn.addEventListener('click', () => {
      if (!this.scanResult?.ok) return new Notice('请先检查稿件库目录并重新扫描');
      this.openPath(this.scanResult.root);
    });
    const rescanBtn = right.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-sm rw-wb-btn-amber',
      text: '↻ 重新扫描',
      attr: { type: 'button' },
    });
    rescanBtn.addEventListener('click', () => {
      this.refreshScan();
      this.renderBodyOnly();
      if (this.scanResult.ok) new Notice('已重新扫描稿件库');
    });

    const toolbar = shell.createDiv({ cls: 'rw-wb-ms-toolbar' });
    const search = toolbar.createEl('input', {
      cls: 'rw-wb-input rw-wb-ms-search',
      attr: { type: 'search', placeholder: '搜索论文名称、期刊或备注…' },
    });
    search.value = this.searchQuery;
    search.addEventListener('input', () => {
      this.searchQuery = search.value || '';
      this.renderBodyOnly();
    });

    this.filterBarEl = toolbar.createDiv({ cls: 'rw-wb-ms-filters' });
    this.bodyContainerEl = shell.createDiv({ cls: 'rw-wb-ms-body' });
    this.renderBodyOnly();
  }

  renderBodyOnly() {
    if (!this.bodyContainerEl || !this.filterBarEl) return;
    this.filterBarEl.empty();
    this.bodyContainerEl.empty();

    if (!this.scanResult || !this.scanResult.ok) {
      this.bodyContainerEl.createDiv({
        cls: 'rw-wb-card rw-wb-empty',
        text: this.scanResult?.error || '未能读取小论文目录，请检查插件设置中的路径。',
      });
      return;
    }

    const folders = this.scanResult.folders;
    const countBy = { ALL: folders.length, 待归类: 0 };
    for (const s of PAPER_STATUSES) countBy[s] = 0;
    for (const f of folders) {
      const st = this.getMeta(f.name).status;
      if (PAPER_STATUSES.includes(st)) countBy[st] += 1;
      else countBy['待归类'] += 1;
    }

    for (const key of ['ALL', '写作中', '审稿中', '待归类', '已发表', '合作/其他']) {
      const label = key === 'ALL' ? '全部' : key;
      const btn = this.filterBarEl.createEl('button', {
        cls: `rw-wb-chip${this.filterStatus === key ? ' is-active' : ''}`,
        text: `${label} ${countBy[key] ?? 0}`,
        attr: { type: 'button' },
      });
      btn.addEventListener('click', () => {
        this.filterStatus = key;
        this.renderBodyOnly();
      });
    }

    const q = this.searchQuery.trim().toLowerCase();
    const matched = folders.filter((f) => {
      const meta = this.getMeta(f.name);
      const st = PAPER_STATUSES.includes(meta.status) ? meta.status : '待归类';
      if (this.filterStatus !== 'ALL' && st !== this.filterStatus) return false;
      if (q) {
        const hay = `${f.name} ${meta.venue || ''} ${meta.note || ''} ${f.latestMs?.name || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const groupsOrder = ['写作中', '审稿中', '待归类', '已发表', '合作/其他'];
    if (!matched.length && !(this.scanResult.rootFiles.length && (this.filterStatus === 'ALL' || q))) {
      this.bodyContainerEl.createDiv({ cls: 'rw-wb-card rw-wb-empty', text: folders.length || q || this.filterStatus !== 'ALL'
        ? '没有匹配的稿件，请调整关键词或状态。'
        : '当前目录下还没有稿件。将每篇稿件放在独立的子目录中，再点「重新扫描」。' });
    }
    for (const gName of groupsOrder) {
      const items = matched.filter((f) => {
        const st = this.getMeta(f.name).status;
        return (PAPER_STATUSES.includes(st) ? st : '待归类') === gName;
      });
      if (!items.length) continue;

      const isCollapsed = this.filterStatus === 'ALL' && !q && this.collapsedGroups.has(gName);
      const section = this.bodyContainerEl.createDiv({ cls: 'rw-wb-card rw-wb-ms-group' });
      const gHead = section.createDiv({ cls: 'rw-wb-ms-group-head' });
      gHead.createEl('span', {
        cls: 'rw-wb-ms-group-title',
        text: `${isCollapsed ? '▸' : '▾'} ${gName}`,
      });
      gHead.createSpan({ cls: 'rw-wb-badge', text: `${items.length} 篇` });
      gHead.addEventListener('click', () => {
        if (this.collapsedGroups.has(gName)) this.collapsedGroups.delete(gName);
        else this.collapsedGroups.add(gName);
        this.renderBodyOnly();
      });

      if (isCollapsed) continue;
      const gBody = section.createDiv({ cls: 'rw-wb-ms-list' });

      for (const f of items) {
        const meta = this.getMeta(f.name);
        if (gName === '已发表') {
          this.renderPublishedRow(gBody, f, meta);
        } else {
          this.renderPaperCard(gBody, f, meta);
        }
      }
    }

    if (this.scanResult.rootFiles?.length && (this.filterStatus === 'ALL' || q)) {
      const rSec = this.bodyContainerEl.createDiv({ cls: 'rw-wb-card rw-wb-ms-group' });
      const rHead = rSec.createDiv({ cls: 'rw-wb-ms-group-head' });
      rHead.createEl('span', { cls: 'rw-wb-ms-group-title', text: `根目录散落文件（${this.scanResult.rootFiles.length}）` });
      const rList = rSec.createDiv({ cls: 'rw-wb-ms-rootfiles' });
      for (const rf of this.scanResult.rootFiles) {
        const row = rList.createDiv({ cls: 'rw-wb-ms-compact-row' });
        row.createSpan({ cls: 'rw-wb-ms-compact-name', text: rf.name });
        row.createSpan({ cls: 'rw-wb-ms-meta', text: `${formatShortDateTime(rf.mtimeMs)} · ${formatFileSizeMB(rf.size)}` });
        const openBtn = row.createEl('button', {
          cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-soft',
          text: '打开',
          attr: { type: 'button' },
        });
        openBtn.addEventListener('click', () => this.openPath(rf.full));
      }
    }
  }

  renderPublishedRow(parent, f, meta) {
    const row = parent.createDiv({ cls: 'rw-wb-ms-compact-row' });
    const nameWrap = row.createDiv({ cls: 'rw-wb-ms-compact-main' });
    nameWrap.createSpan({ cls: 'rw-wb-ms-compact-name', text: f.name });
    if (meta.venue) nameWrap.createSpan({ cls: 'rw-wb-badge is-green', text: meta.venue });
    if (meta.note) nameWrap.createSpan({ cls: 'rw-wb-ms-meta', text: meta.note });

    const actions = row.createDiv({ cls: 'rw-wb-ms-actions' });
    actions.createSpan({ cls: 'rw-wb-ms-meta', text: `${f.docs.length} 个稿件 · ${formatFileSizeMB(f.totalBytes)}` });
    const editBtn = actions.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-soft',
      text: '编辑',
      attr: { type: 'button' },
    });
    editBtn.addEventListener('click', () =>
      new EditPaperMetaModal(this.app, f.name, meta, (patch) => this.setMeta(f.name, patch)).open()
    );
    const openBtn = actions.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-soft',
      text: '目录 ↗',
      attr: { type: 'button' },
    });
    openBtn.addEventListener('click', () => this.openPath(f.fullPath));
  }

  renderPaperCard(parent, f, meta) {
    const card = parent.createDiv({ cls: 'rw-wb-ms-card' });
    const top = card.createDiv({ cls: 'rw-wb-ms-card-top' });
    const titleWrap = top.createDiv({ cls: 'rw-wb-ms-title-wrap' });
    titleWrap.createEl('div', { cls: 'rw-wb-ms-title', text: f.name });
    titleWrap.createEl('div', {
      cls: 'rw-wb-ms-meta',
      text: `${f.docs.length} 份 Word · ${f.totalFiles} 个文件 · ${formatFileSizeMB(f.totalBytes)}${f.lastMtime ? ` · 最近更新 ${formatShortDateTime(f.lastMtime)}` : ''}`,
    });

    const statusRow = top.createDiv({ cls: 'rw-wb-ms-status-row' });
    for (const st of PAPER_STATUSES) {
      const active = meta.status === st;
      const pill = statusRow.createEl('button', {
        cls: `rw-wb-ms-status-pill${active ? ` is-active is-${st === '已发表' ? 'green' : st === '审稿中' ? 'blue' : st === '写作中' ? 'amber' : 'muted'}` : ''}`,
        text: st,
        attr: { type: 'button' },
      });
      pill.addEventListener('click', () => this.setMeta(f.name, { status: active ? '' : st }));
    }

    if (meta.venue || meta.note) {
      const noteRow = card.createDiv({ cls: 'rw-wb-ms-note' });
      if (meta.venue) noteRow.createSpan({ cls: 'rw-wb-badge is-blue', text: meta.venue });
      if (meta.note) noteRow.createSpan({ text: meta.note });
    }

    const latestGrid = card.createDiv({ cls: 'rw-wb-ms-latest' });
    const addSlot = (label, fileObj) => {
      if (!fileObj) return;
      const slot = latestGrid.createDiv({ cls: 'rw-wb-ms-slot' });
      slot.createSpan({ cls: 'rw-wb-ms-slot-label', text: label });
      slot.createSpan({ cls: 'rw-wb-ms-slot-name', text: fileObj.name, attr: { title: fileObj.rel } });
      slot.createSpan({ cls: 'rw-wb-ms-meta', text: `${formatShortDateTime(fileObj.mtimeMs)} · ${formatFileSizeMB(fileObj.size)}` });
      const openBtn = slot.createEl('button', {
        cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-primary',
        text: 'Word 打开',
        attr: { type: 'button' },
      });
      openBtn.addEventListener('click', () => this.openPath(fileObj.full));
    };
    addSlot('最新正文', f.latestMs);
    if (f.latestSi) addSlot('最新 SI', f.latestSi);
    if (f.latestCover) addSlot('Cover/回复', f.latestCover);
    if (!f.latestMs && !f.latestSi && !f.latestCover) {
      latestGrid.createDiv({ cls: 'rw-wb-ms-meta', text: '暂未检测到 .docx/.doc 稿件' });
    }

    const footer = card.createDiv({ cls: 'rw-wb-ms-card-foot' });
    const editBtn = footer.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-soft',
      text: '期刊 / 备注',
      attr: { type: 'button' },
    });
    editBtn.addEventListener('click', () =>
      new EditPaperMetaModal(this.app, f.name, meta, (patch) => this.setMeta(f.name, patch)).open()
    );
    const noteBtn = footer.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-amber',
      text: '建写作卡',
      attr: { type: 'button' },
    });
    noteBtn.addEventListener('click', () => this.createTrackingNote(f, meta));
    const folderBtn = footer.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-soft',
      text: '打开文件夹 ↗',
      attr: { type: 'button' },
    });
    folderBtn.addEventListener('click', () => this.openPath(f.fullPath));

    if (f.docs.length > 1) {
      const expanded = this.expandedHistory.has(f.name);
      const histBtn = footer.createEl('button', {
        cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-soft',
        text: `${expanded ? '收起' : '历史版本'} (${f.docs.length})`,
        attr: { type: 'button' },
      });
      histBtn.addEventListener('click', () => {
        if (this.expandedHistory.has(f.name)) this.expandedHistory.delete(f.name);
        else this.expandedHistory.add(f.name);
        this.renderBodyOnly();
      });

      if (expanded) {
        const histList = card.createDiv({ cls: 'rw-wb-ms-history' });
        for (const doc of f.docs) {
          const hRow = histList.createDiv({ cls: 'rw-wb-ms-compact-row' });
          hRow.createSpan({ cls: 'rw-wb-ms-compact-name', text: doc.rel });
          hRow.createSpan({ cls: 'rw-wb-ms-meta', text: `${formatShortDateTime(doc.mtimeMs)} · ${formatFileSizeMB(doc.size)}` });
          const ob = hRow.createEl('button', {
            cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-soft',
            text: '打开',
            attr: { type: 'button' },
          });
          ob.addEventListener('click', () => this.openPath(doc.full));
        }
      }
    }
  }
}

module.exports = { resolveManuscriptDir, RwManuscriptLibraryView };
