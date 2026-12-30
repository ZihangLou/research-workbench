'use strict';
const { ItemView, TFile } = require('obsidian');
const { VIEW_TYPE_LIT_GALLERY, PATHS, openNoteByPath } = require('./base.cjs');
const { NewLiteratureModal } = require('./modals.cjs');
const { collectLiteratureCards, renderLitCardElement, getProjectFilesMap } = require('./collections.cjs');
const brand = require('../brand.cjs');

/* ---------- Literature Gallery View ---------- */

class RwLiteratureGalleryView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.groupBy = 'project'; // project | topic | evidence | all
    this.evidenceFilter = 'all'; // all | 已核验 | 已读全文 | 题录摘要
    this.sourceFilter = 'all'; // all | human | ai
    this.annotatedOnly = false;
    this.searchQuery = '';
    this.collapsedGroups = new Set();
    this.refreshTimer = null;
    this.currentCards = [];
    this.currentProjectFiles = new Map();
    this.summaryEl = null;
    this.bodyEl = null;
  }

  getViewType() {
    return VIEW_TYPE_LIT_GALLERY;
  }

  getDisplayText() {
    return brand.label+'文献卡片库';
  }

  getIcon() {
    return 'book-open';
  }

  setGroupBy(mode) {
    if (mode && ['project', 'topic', 'evidence', 'all'].includes(mode)) {
      this.groupBy = mode;
      this.collapsedGroups.clear();
    }
  }

  async onOpen() {
    this.contentEl.empty();
    this.contentEl.addClass('rw-wb');

    const scheduleRefresh = () => {
      if (this.refreshTimer) clearTimeout(this.refreshTimer);
      this.refreshTimer = setTimeout(() => this.reloadAndRenderBody(), 300);
    };

    this.registerEvent(this.app.vault.on('create', scheduleRefresh));
    this.registerEvent(this.app.vault.on('delete', scheduleRefresh));
    this.registerEvent(this.app.vault.on('rename', scheduleRefresh));
    this.registerEvent(this.app.vault.on('modify', scheduleRefresh));
    this.registerEvent(this.app.metadataCache.on('resolved', scheduleRefresh));

    await this.renderFull();
  }

  async onClose() {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  async loadData() {
    this.currentCards = await collectLiteratureCards(this.app);
    this.currentProjectFiles = getProjectFilesMap(this.app);
  }

  async reloadAndRenderBody() {
    await this.loadData();
    this.renderBodyOnly();
  }

  getFilteredCards() {
    const q = this.searchQuery.trim().toLowerCase();
    return this.currentCards.filter((lit) => {
      if (this.evidenceFilter !== 'all' && lit.evidenceLevel !== this.evidenceFilter) return false;
      if (this.sourceFilter === 'human' && lit.aiDraft) return false;
      if (this.sourceFilter === 'ai' && !lit.aiDraft) return false;
      if (this.annotatedOnly && !(lit.annotationCount > 0)) return false;
      if (!q) return true;
      const hay = [
        lit.name,
        lit.title,
        lit.venue,
        lit.year,
        lit.zoteroKey,
        lit.doi,
        lit.citekey,
        ...lit.projects,
        ...lit.tags,
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }

  buildGroups(filtered) {
    if (this.groupBy === 'all') {
      return [{ key: '__all__', title: '全部文献卡片', cards: filtered, projectFile: null, flat: true }];
    }

    if (this.groupBy === 'project') {
      const known = new Set(this.currentProjectFiles.keys());
      const configured = this.plugin.settings.preferredProjects;
      const preferred = Array.isArray(configured) ? [...new Set(configured.filter(name => known.has(name)))] : [];
      const order = [
        ...preferred.filter((n) => known.has(n)),
        ...Array.from(known)
          .filter((n) => !preferred.includes(n))
          .sort((a, b) => a.localeCompare(b, 'zh-CN')),
      ];
      const map = new Map(order.map((n) => [n, []]));
      const unassigned = [];
      for (const lit of filtered) {
        if (!lit.projects.length) {
          unassigned.push(lit);
        } else {
          for (const pn of lit.projects) {
            if (!map.has(pn)) map.set(pn, []);
            map.get(pn).push(lit);
          }
        }
      }
      const groups = [];
      for (const [pn, list] of map.entries()) {
        groups.push({
          key: `proj:${pn}`,
          title: pn,
          cards: list,
          projectFile: this.currentProjectFiles.get(pn) || null,
          emptyHint: `暂无匹配「${pn}」的文献卡（可通过 + 文献卡 关联，或从 Zotero 筛选导入）。`,
        });
      }
      if (unassigned.length || !filtered.length) {
        groups.push({
          key: 'proj:__none__',
          title: '通用 / 未关联课题',
          cards: unassigned,
          projectFile: null,
          emptyHint: '暂无未关联课题的文献卡。',
        });
      }
      return groups;
    }

    if (this.groupBy === 'topic') {
      const map = new Map();
      const untagged = [];
      for (const lit of filtered) {
        if (!lit.topicTags.length) {
          untagged.push(lit);
        } else {
          for (const tt of lit.topicTags) {
            if (!map.has(tt)) map.set(tt, []);
            map.get(tt).push(lit);
          }
        }
      }
      const groups = Array.from(map.entries())
        .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'zh-CN'))
        .map(([tag, list]) => ({
          key: `topic:${tag}`,
          title: tag,
          cards: list,
          projectFile: null,
        }));
      if (untagged.length) {
        groups.push({
          key: 'topic:__none__',
          title: '未标注 T/ 主题',
          cards: untagged,
          projectFile: null,
        });
      }
      return groups;
    }

    // evidence grouping
    const levels = ['已核验', '已读全文', '题录摘要'];
    return levels.map((lvl) => ({
      key: `ev:${lvl}`,
      title: lvl,
      cards: filtered.filter((l) => l.evidenceLevel === lvl),
      projectFile: null,
      emptyHint: `当前暂无「${lvl}」级别的文献卡片。`,
    }));
  }

  async renderFull() {
    await this.loadData();
    const container = this.contentEl;
    container.empty();
    const shell = container.createDiv({ cls: 'rw-wb-shell' });

    // Header Card
    const header = shell.createDiv({ cls: 'rw-wb-card rw-wb-gal-header' });
    const hLeft = header.createDiv({ cls: 'rw-wb-gal-header-left' });
    const backBtn = hLeft.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-soft rw-wb-btn-sm',
      text: '← 返回工作台',
      attr: { type: 'button' },
    });
    backBtn.addEventListener('click', () => this.plugin.activateView());
    hLeft.createEl('h1', { cls: 'rw-wb-gal-title', text: '文献卡片库' });
    this.summaryEl = hLeft.createDiv({ cls: 'rw-wb-gal-summary' });

    const hRight = header.createDiv({ cls: 'rw-wb-card-actions' });
    for (const [title,path] of [['阅读队列',PATHS.readingQueue], ['Zotero 入口',PATHS.zoteroEntry], ['历史资料复核',PATHS.archiveHistory]]) {
      if (!(this.app.vault.getAbstractFileByPath(path) instanceof TFile)) continue;
      const link = hRight.createEl('button',{ cls: 'rw-wb-btn rw-wb-btn-soft rw-wb-btn-sm', text: title + ' ↗', attr: { type: 'button' } });
      link.addEventListener('click',()=>openNoteByPath(this.app,path));
    }
    const newBtn = hRight.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-amber rw-wb-btn-sm',
      text: '+ 新建文献卡',
      attr: { type: 'button' },
    });
    newBtn.addEventListener('click', () =>
      new NewLiteratureModal(this.app, () => this.reloadAndRenderBody()).open()
    );

    // Toolbar Card
    const toolbar = shell.createDiv({ cls: 'rw-wb-card rw-wb-gal-toolbar' });
    const row1 = toolbar.createDiv({ cls: 'rw-wb-gal-tool-row' });
    const groupWrap = row1.createDiv({ cls: 'rw-wb-gal-filter-group' });
    groupWrap.createSpan({ cls: 'rw-wb-gal-label', text: '分类方式' });
    const groupPills = groupWrap.createDiv({ cls: 'rw-wb-pills' });
    const groupButtons = [];
    for (const opt of [
      { id: 'project', label: '按课题分组' },
      { id: 'topic', label: '按主题 T/ 分组' },
      { id: 'evidence', label: '按证据层次' },
      { id: 'all', label: '全部平铺' },
    ]) {
      const btn = groupPills.createEl('button', {
        cls: `rw-wb-pill${this.groupBy === opt.id ? ' is-active' : ''}`,
        text: opt.label,
        attr: { type: 'button' },
      });
      groupButtons.push({ id: opt.id, btn });
      btn.addEventListener('click', () => {
        this.groupBy = opt.id;
        this.collapsedGroups.clear();
        for (const gb of groupButtons) gb.btn.toggleClass('is-active', gb.id === this.groupBy);
        this.renderBodyOnly();
      });
    }

    const collapseOps = row1.createDiv({ cls: 'rw-wb-card-actions' });
    const expandAllBtn = collapseOps.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-soft',
      text: '全部展开',
      attr: { type: 'button' },
    });
    expandAllBtn.addEventListener('click', () => {
      this.collapsedGroups.clear();
      this.renderBodyOnly();
    });
    const collapseAllBtn = collapseOps.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-soft',
      text: '全部收起',
      attr: { type: 'button' },
    });
    collapseAllBtn.addEventListener('click', () => {
      const groups = this.buildGroups(this.getFilteredCards());
      for (const g of groups) {
        if (!g.flat) this.collapsedGroups.add(g.key);
      }
      this.renderBodyOnly();
    });

    const row2 = toolbar.createDiv({ cls: 'rw-wb-gal-tool-row' });
    const searchInput = row2.createEl('input', {
      cls: 'rw-wb-input rw-wb-gal-search',
      attr: {
        type: 'text',
        placeholder: '按题名、作者、期刊、条目键、DOI 或标签实时筛选…',
      },
    });
    searchInput.value = this.searchQuery;
    searchInput.addEventListener('input', () => {
      this.searchQuery = searchInput.value;
      this.renderBodyOnly();
    });

    const evWrap = row2.createDiv({ cls: 'rw-wb-gal-filter-group' });
    evWrap.createSpan({ cls: 'rw-wb-gal-label', text: '证据' });
    const evPills = evWrap.createDiv({ cls: 'rw-wb-pills' });
    const evBtns = [];
    for (const opt of [
      { id: 'all', label: '全部' },
      { id: '已核验', label: '已核验' },
      { id: '已读全文', label: '已读全文' },
      { id: '题录摘要', label: '题录摘要' },
    ]) {
      const btn = evPills.createEl('button', {
        cls: `rw-wb-pill${this.evidenceFilter === opt.id ? ' is-active' : ''}`,
        text: opt.label,
        attr: { type: 'button' },
      });
      evBtns.push({ id: opt.id, btn });
      btn.addEventListener('click', () => {
        this.evidenceFilter = opt.id;
        for (const eb of evBtns) eb.btn.toggleClass('is-active', eb.id === this.evidenceFilter);
        this.renderBodyOnly();
      });
    }

    const srcWrap = row2.createDiv({ cls: 'rw-wb-gal-filter-group' });
    srcWrap.createSpan({ cls: 'rw-wb-gal-label', text: '来源' });
    const srcPills = srcWrap.createDiv({ cls: 'rw-wb-pills' });
    const srcBtns = [];
    for (const opt of [
      { id: 'all', label: '全部' },
      { id: 'human', label: '人工' },
      { id: 'ai', label: 'AI草稿' },
    ]) {
      const btn = srcPills.createEl('button', {
        cls: `rw-wb-pill${this.sourceFilter === opt.id ? ' is-active' : ''}`,
        text: opt.label,
        attr: { type: 'button' },
      });
      srcBtns.push({ id: opt.id, btn });
      btn.addEventListener('click', () => {
        this.sourceFilter = opt.id;
        for (const sb of srcBtns) sb.btn.toggleClass('is-active', sb.id === this.sourceFilter);
        this.renderBodyOnly();
      });
    }

    const annTotal = this.currentCards.filter((l) => l.annotationCount > 0).length;
    const annToggleBtn = row2.createEl('button', {
      cls: `rw-wb-pill${this.annotatedOnly ? ' is-active' : ''}`,
      text: `仅看有批注 (${annTotal})`,
      attr: { type: 'button' },
    });
    annToggleBtn.addEventListener('click', () => {
      this.annotatedOnly = !this.annotatedOnly;
      annToggleBtn.toggleClass('is-active', this.annotatedOnly);
      this.renderBodyOnly();
    });

    // Dynamic Body (kept separate so typing in search never loses focus)
    this.bodyEl = shell.createDiv({ cls: 'rw-wb-gal-body' });
    this.renderBodyOnly();
  }

  renderBodyOnly() {
    if (!this.bodyEl) return;
    const filtered = this.getFilteredCards();
    const total = this.currentCards.length;
    const vCount = this.currentCards.filter((l) => l.evidenceLevel === '已核验').length;
    const rCount = this.currentCards.filter((l) => l.evidenceLevel === '已读全文').length;
    const sCount = this.currentCards.filter((l) => l.evidenceLevel === '题录摘要').length;
    const aCount = this.currentCards.filter((l) => l.annotationCount > 0).length;
    if (this.summaryEl) {
      this.summaryEl.setText(
        `显示 ${filtered.length} / ${total} 篇 · 含批注 ${aCount} · 已核验 ${vCount} · 已读全文 ${rCount} · 题录摘要 ${sCount}`
      );
    }

    this.bodyEl.empty();
    if (!total) {
      this.bodyEl.createDiv({
        cls: 'rw-wb-card rw-wb-empty',
        text: `${PATHS.litCardsDir}/ 暂无文献卡片。请先点击「+ 新建文献卡」添加。`,
      });
      return;
    }

    if (!filtered.length) {
      this.bodyEl.createDiv({
        cls: 'rw-wb-card rw-wb-empty',
        text: '当前筛选条件下没有命中的文献卡片，请尝试清空关键词或调整筛选条件。',
      });
      return;
    }

    const groups = this.buildGroups(filtered);
    for (const g of groups) {
      if (g.flat) {
        const card = this.bodyEl.createDiv({ cls: 'rw-wb-card' });
        const grid = card.createDiv({ cls: 'rw-wb-lit-grid' });
        for (const lit of g.cards) renderLitCardElement(grid, this.app, lit);
        continue;
      }

      const collapsed = this.collapsedGroups.has(g.key);
      const section = this.bodyEl.createDiv({ cls: `rw-wb-card rw-wb-gal-group${collapsed ? ' is-collapsed' : ''}` });
      const gHead = section.createDiv({ cls: 'rw-wb-gal-group-head' });
      const gLeft = gHead.createDiv({ cls: 'rw-wb-gal-group-title-wrap' });
      gLeft.createSpan({ cls: 'rw-wb-gal-chevron', text: collapsed ? '▸' : '▾' });
      gLeft.createSpan({ cls: 'rw-wb-gal-group-title', text: g.title });
      const countCls = g.cards.length > 0 ? 'is-blue' : 'is-amber';
      gLeft.createSpan({ cls: `rw-wb-badge ${countCls}`, text: `${g.cards.length} 篇` });

      if (g.projectFile) {
        const pBtn = gHead.createEl('button', {
          cls: 'rw-wb-link rw-wb-gal-proj-link',
          text: '打开课题主页 ↗',
          attr: { type: 'button' },
        });
        pBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this.app.workspace.getLeaf(false).openFile(g.projectFile);
        });
      }

      gHead.addEventListener('click', () => {
        if (this.collapsedGroups.has(g.key)) this.collapsedGroups.delete(g.key);
        else this.collapsedGroups.add(g.key);
        this.renderBodyOnly();
      });

      if (!collapsed) {
        const gBody = section.createDiv({ cls: 'rw-wb-gal-group-body' });
        if (!g.cards.length) {
          gBody.createDiv({
            cls: 'rw-wb-empty',
            text: g.emptyHint || '该分组暂无匹配文献。',
          });
        } else {
          const grid = gBody.createDiv({ cls: 'rw-wb-lit-grid' });
          for (const lit of g.cards) renderLitCardElement(grid, this.app, lit);
        }
      }
    }
  }
}

module.exports = { RwLiteratureGalleryView };
