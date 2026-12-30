'use strict';
const { ItemView, Notice, TFile, TFolder, normalizePath } = require('obsidian');
const { VIEW_TYPE_WORKBENCH, HOME_LIT_LIMIT, STAGES, ALL_STAGES, PATHS, pad2, formatYMD, formatHM, formatChineseDate, formatHMS, computeCountdown, stripWikilink, toStringArray, ensureFolder, attachFileContextMenu, openNoteByPath, openExternalUrl, isMacOs, buildWorkspaceUrl, extractSciQuestion, extractLocalProjectUrl, parseTasksFromContent } = require('./base.cjs');
const { QuickCaptureModal, NewLiteratureModal, NewExperimentModal, NewProjectModal, NewAdvisorTaskModal, NewManuscriptModal, NewMeetingModal, NewMethodDataModal, ProjectEditModal, ProjectTasksModal, ManageDdlModal, AddEventModal } = require('./modals.cjs');
const { appendToSectionOrEnd, collectLiteratureCards, renderLitCardElement } = require('./collections.cjs');
const brand = require('../brand.cjs');
const connector = require('../connector.cjs');

/* ---------- Main Workbench View ---------- */

class RwWorkbenchView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.taskFilter = 'all'; // all | today | project
    const now = new Date();
    this.calYear = now.getFullYear();
    this.calMonth = now.getMonth();
    this.timerRunning = false;
    this.lastReminderBucket = 0;
    this.saveCounter = 0;
    this.liveInterval = null;
    this.refreshTimer = null;
    this.domRefs = {};
    this.sidebarCollapsed = false;
    this.sidebarSearch = '';
    this.expandedFolders = new Set([PATHS.inboxDir, PATHS.projectsDir]);
  }

  getViewType() {
    return VIEW_TYPE_WORKBENCH;
  }

  getDisplayText() {
    return brand.title;
  }

  getIcon() {
    return 'layout-dashboard';
  }

  async onOpen() {
    this.contentEl.empty();
    this.contentEl.addClass('rw-wb');

    const scheduleRefresh = () => {
      if (this.refreshTimer) clearTimeout(this.refreshTimer);
      this.refreshTimer = setTimeout(() => this.render(), 300);
    };

    this.registerEvent(this.app.vault.on('create', scheduleRefresh));
    this.registerEvent(this.app.vault.on('delete', scheduleRefresh));
    this.registerEvent(this.app.vault.on('rename', scheduleRefresh));
    this.registerEvent(this.app.vault.on('modify', scheduleRefresh));
    this.registerEvent(this.app.metadataCache.on('resolved', scheduleRefresh));

    this.homeClosed = false;
    this.ensureTimerToday();
    await this.render();

    this.liveInterval = window.setInterval(() => this.onTick(), 1000);
  }

  async onClose() {
    this.homeClosed = true;
    this.plugin.research.closeHome(this);
    if (this.liveInterval) {
      window.clearInterval(this.liveInterval);
      this.liveInterval = null;
    }
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    if (this.timerRunning) {
      this.timerRunning = false;
      await this.plugin.saveSettings();
    }
  }

  ensureTimerToday() {
    const today = formatYMD();
    if (!this.plugin.settings.studyTimer || this.plugin.settings.studyTimer.date !== today) {
      this.plugin.settings.studyTimer = { date: today, elapsedSeconds: 0 };
      this.lastReminderBucket = 0;
      // The first open is read-only. A running timer persists on tick or close.
    }
  }

  onTick() {
    const now = new Date();
    if (this.domRefs.clockEl) this.domRefs.clockEl.setText(formatHM(now));
    if (this.domRefs.dateEl) this.domRefs.dateEl.setText(formatChineseDate(now));

    // Update Study Timer only if running
    if (this.timerRunning) {
      const today = formatYMD(now);
      if (this.plugin.settings.studyTimer.date !== today) {
        this.plugin.settings.studyTimer = { date: today, elapsedSeconds: 0 };
        this.lastReminderBucket = 0;
      }
      this.plugin.settings.studyTimer.elapsedSeconds += 1;
      const elapsed = this.plugin.settings.studyTimer.elapsedSeconds;
      if (this.domRefs.timerDisplayEl) {
        this.domRefs.timerDisplayEl.setText(formatHMS(elapsed));
      }
      const remindMin = Number(this.plugin.settings.restReminderMinutes) || 0;
      if (remindMin > 0) {
        const bucket = Math.floor(elapsed / (remindMin * 60));
        if (bucket > 0 && bucket > this.lastReminderBucket) {
          this.lastReminderBucket = bucket;
          new Notice(`已专注学习 ${bucket * remindMin} 分钟，起身活动休息一下吧 ☕`, 8000);
        }
      }
      this.saveCounter += 1;
      if (this.saveCounter >= 15) {
        this.saveCounter = 0;
        this.plugin.saveSettings();
      }
    }

    // Update DDL Countdown boxes
    const activeDdl = this.getActiveDdl();
    if (this.domRefs.cdNums && activeDdl) {
      const cd = computeCountdown(activeDdl.date);
      this.domRefs.cdNums.days.setText(cd.days);
      this.domRefs.cdNums.hours.setText(cd.hours);
      this.domRefs.cdNums.mins.setText(cd.mins);
      this.domRefs.cdNums.secs.setText(cd.secs);
      if (this.domRefs.cdBoxes) {
        for (const box of this.domRefs.cdBoxes) {
          box.toggleClass('is-overdue', cd.overdue);
        }
      }
    }
  }

  getActiveDdl() {
    const ddls = this.plugin.settings.ddls || [];
    return ddls.length ? ddls[0] : null;
  }

  async dailyBody(ymd) {
    let body = `---\ntype: daily\ndate: ${ymd}\ntags:\n  - 日志\n---\n\n# ${ymd}\n\n## 今日重点\n\n## 今日最重要的问题\n\n## 实验与判断\n\n## 阅读与证据\n\n## 明天第一步\n`;
    const tpl = this.app.vault.getAbstractFileByPath(normalizePath(PATHS.dailyTemplate));
    if (tpl instanceof TFile) {
      const raw = await this.app.vault.cachedRead(tpl);
      body = raw.replace(/\{\{title\}\}/g, ymd).replace(/\{\{date:YYYY-MM-DD\}\}/g, ymd);
    }
    return body;
  }

  async openOrCreateDailyNote(ymd) {
    const path = normalizePath(`${PATHS.dailyDir}/${ymd}.md`);
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) {
      await this.app.workspace.getLeaf(false).openFile(existing);
      return;
    }
    const body = await this.dailyBody(ymd);
    await openNoteByPath(this.app, path, true, body);
  }

  openInbox() {
    if (this.app.vault.getAbstractFileByPath(PATHS.inboxNote) instanceof TFile) {
      return openNoteByPath(this.app, PATHS.inboxNote);
    }
    new QuickCaptureModal(this.app, () => this.render()).open();
  }

  async toggleTask(task) {
    const file = task.file;
    await this.app.vault.process(file, (data) => {
      const lines = data.split(/\r?\n/);
      if (task.lineNo >= lines.length || lines[task.lineNo] !== task.rawLine) {
        return data; // Safety: do not mutate if line shifted unexpectedly
      }
      if (task.completed) {
        lines[task.lineNo] = lines[task.lineNo].replace(/^((?:>\s*)*\s*[-*+]\s+\[)[xX](\])/, '$1 $2');
      } else {
        lines[task.lineNo] = lines[task.lineNo].replace(/^((?:>\s*)*\s*[-*+]\s+\[) (\])/, '$1x$2');
      }
      return lines.join('\n');
    });
    await this.render();
  }

  async collectData() {
    const files = this.app.vault.getMarkdownFiles();
    const todayYMD = formatYMD();

    const projects = [];
    const litCards = [];
    const experiments = [];
    const manuscripts = [];
    const meetings = [];
    const advisorTasks = [];
    const weeklies = [];
    const dailyDates = new Set();
    const allTasks = [];

    for (const file of files) {
      if (file.path.startsWith(PATHS.systemDir+'/')) continue;
      const cache = this.app.metadataCache.getFileCache(file);
      const fm = cache?.frontmatter || {};
      const type = fm.type || '';

      if (file.path.startsWith(`${PATHS.dailyDir}/`) && /^\d{4}-\d{2}-\d{2}\.md$/.test(file.name)) {
        dailyDates.add(file.basename);
      }

      if (type === 'project') {
        const content = await this.app.vault.cachedRead(file);
        const pTasks = parseTasksFromContent(file, content);
        projects.push({
          file,
          name: file.basename,
          folder: file.parent ? file.parent.path : '',
          status: fm.status || '进行中',
          stage: fm.stage || '文献调研',
          domain: fm.domain || '',
          nextStep: fm.next_step || '',
          ddl: fm.ddl || '',
          workspaceProjectId: String(fm.workspace_project_id || '').trim(),
          sciQuestion: extractSciQuestion(content),
          folderUrl: extractLocalProjectUrl(content),
          tasks: pTasks,
          expCount: 0,
          msCount: 0,
          litTotal: 0,
          litVerified: 0,
        });
      } else if (type === 'literature' || file.path.startsWith(`${PATHS.litCardsDir}/`)) {
        // Collected via shared collectLiteratureCards() below to include titles & tags.
      } else if (type === 'advisor_task' || file.path.startsWith(`${PATHS.advisorTaskDir}/`)) {
        advisorTasks.push({
          file,
          name: file.basename.replace(/^\d{4}-\d{2}-\d{2}_/, ''),
          status: fm.status || '待开始',
          ddl: String(fm.ddl || '').trim(),
          deliverable: String(fm.deliverable || '').trim(),
          project: stripWikilink(fm.project),
          mtime: file.stat.mtime,
        });
      } else if (type === 'experiment') {
        experiments.push({
          file,
          name: file.basename,
          expId: fm.exp_id || '',
          project: stripWikilink(fm.project),
          status: fm.status || '进行中',
          mtime: file.stat.mtime,
        });
      } else if (type === 'manuscript' || type === 'grant') {
        manuscripts.push({
          file,
          name: file.basename,
          type,
          project: stripWikilink(fm.project),
          stage: fm.stage || '构思',
          targetVenue: fm.target_venue || '',
          mtime: file.stat.mtime,
        });
      } else if (type === 'meeting') {
        meetings.push({
          file,
          name: file.basename,
          date: fm.date || formatYMD(new Date(file.stat.mtime)),
          projects: toStringArray(fm.projects),
          mtime: file.stat.mtime,
        });
      } else if (type === 'weekly' || file.path.startsWith(`${PATHS.weeklyDir}/`)) {
        weeklies.push({
          file,
          name: file.basename,
          mtime: file.stat.mtime,
        });
      }

      // Collect tasks from active working areas
      const inTaskScope =
        file.path === PATHS.inboxNote ||
        file.path === PATHS.readingQueue ||
        file.path === PATHS.expIndex ||
        file.path.startsWith(`${PATHS.dailyDir}/`) ||
        file.path.startsWith(`${PATHS.projectsDir}/`);
      if (inTaskScope) {
        const content = await this.app.vault.cachedRead(file);
        const fTasks = parseTasksFromContent(file, content);
        for (const t of fTasks) {
          let category = 'other';
          if (file.basename === todayYMD) category = 'today';
          else if (type === 'project' || file.path.startsWith(`${PATHS.projectsDir}/`)) category = 'project';
          allTasks.push({ ...t, category, sourceName: file.basename });
        }
      }
    }

    const collectedLit = await collectLiteratureCards(this.app);
    litCards.push(...collectedLit);

    // Associate counts back to projects
    const projectMap = new Map(projects.map((p) => [p.name, p]));
    for (const exp of experiments) {
      const target =
        projectMap.get(exp.project) ||
        projects.find((p) => p.folder && exp.file.path.startsWith(`${p.folder}/`));
      if (target) target.expCount += 1;
    }
    for (const ms of manuscripts) {
      const target =
        projectMap.get(ms.project) ||
        projects.find((p) => p.folder && ms.file.path.startsWith(`${p.folder}/`));
      if (target) target.msCount += 1;
    }
    for (const lit of litCards) {
      for (const pn of lit.projects) {
        const target = projectMap.get(pn);
        if (target) {
          target.litTotal += 1;
          if (lit.evidenceLevel === '已核验') target.litVerified += 1;
        }
      }
    }

    // Sort lists
    projects.sort((a, b) => {
      const aArch = a.status === '已归档' ? 1 : 0;
      const bArch = b.status === '已归档' ? 1 : 0;
      if (aArch !== bArch) return aArch - bArch;
      return a.name.localeCompare(b.name, 'zh-CN');
    });
    experiments.sort((a, b) => b.mtime - a.mtime);
    manuscripts.sort((a, b) => b.mtime - a.mtime);
    meetings.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    advisorTasks.sort((a, b) => {
      const doneA = a.status === '已交付' ? 1 : 0;
      const doneB = b.status === '已交付' ? 1 : 0;
      if (doneA !== doneB) return doneA - doneB;
      if (a.ddl && b.ddl) return a.ddl.localeCompare(b.ddl);
      if (a.ddl) return -1;
      if (b.ddl) return 1;
      return b.mtime - a.mtime;
    });
    weeklies.sort((a, b) => b.mtime - a.mtime);

    // Inbox uncompleted items
    let inboxCount = 0;
    const inboxFile = this.app.vault.getAbstractFileByPath(normalizePath(PATHS.inboxNote));
    if (inboxFile instanceof TFile) {
      const inboxText = await this.app.vault.cachedRead(inboxFile);
      inboxCount = parseTasksFromContent(inboxFile, inboxText).filter((t) => !t.completed).length;
    }

    // Sort tasks: unfinished first, today first
    allTasks.sort((a, b) => {
      if (a.completed !== b.completed) return a.completed ? 1 : -1;
      const score = (c) => (c === 'today' ? 0 : c === 'project' ? 1 : 2);
      return score(a.category) - score(b.category);
    });

    return {
      projects,
      litCards,
      experiments,
      manuscripts,
      meetings,
      advisorTasks,
      weeklies,
      dailyDates,
      allTasks,
      kpi: {
        inbox: inboxCount,
        lit: litCards.length,
        litVerified: litCards.filter((l) => l.evidenceLevel === '已核验').length,
        proj: projects.filter((p) => p.status !== '已归档').length,
        exp: experiments.length,
        ms: manuscripts.length,
      },
    };
  }

  async render() {
    const generation = this.renderGeneration = (this.renderGeneration || 0) + 1;
    const data = await this.collectData();
    if (this.homeClosed || generation !== this.renderGeneration) return;
    const container = this.contentEl;
    container.empty();
    this.domRefs = {};

    const layout = container.createDiv({
      cls: `rw-wb-layout${this.sidebarCollapsed ? ' is-sidebar-collapsed' : ''}`,
    });

    this.renderSidebar(layout, data);

    const shell = layout.createDiv({ cls: 'rw-wb-shell' });

    this.renderHero(shell);
    this.renderQuickBar(shell);
    this.renderKpiStrip(shell, data.kpi);
    this.plugin.research.quickAccess(this, shell, data.projects,
      () => new NewProjectModal(this.app, () => this.render()).open());
    this.renderDailySection(shell, data);
    this.renderProjectsSection(shell, data.projects);
    this.renderLiteratureSection(shell, data.litCards);
    this.renderOutputsSection(shell, data);
  }

  renderSidebar(layout, data) {
    if (this.sidebarCollapsed) {
      const fab = layout.createEl('button', {
        cls: 'rw-wb-nav-reopen',
        text: '导航 ▸',
        attr: { type: 'button', title: '展开左侧导航栏' },
      });
      fab.addEventListener('click', () => {
        this.sidebarCollapsed = false;
        this.render();
      });
      return;
    }

    const sidebar = layout.createEl('aside', { cls: 'rw-wb-sidebar' });

    // Top header card
    const head = sidebar.createDiv({ cls: 'rw-wb-nav-head' });
    const titleWrap = head.createDiv({ cls: 'rw-wb-nav-title-wrap' });
    titleWrap.createSpan({ cls: 'rw-wb-nav-title', text: '工作台导航' });
    const collapseBtn = head.createEl('button', {
      cls: 'rw-wb-nav-collapse',
      text: '◂ 收起',
      attr: { type: 'button', title: '收起左侧导航栏' },
    });
    collapseBtn.addEventListener('click', () => {
      this.sidebarCollapsed = true;
      this.render();
    });

    // Live search input
    const searchWrap = sidebar.createDiv({ cls: 'rw-wb-nav-search-wrap' });
    const searchInput = searchWrap.createEl('input', {
      cls: 'rw-wb-nav-search',
      attr: {
        type: 'search',
        placeholder: '筛选文件 / 课题 / 文献…',
        value: this.sidebarSearch || '',
      },
    });

    // Quick access card
    const quickCard = sidebar.createDiv({ cls: 'rw-wb-nav-card' });
    quickCard.createDiv({ cls: 'rw-wb-nav-card-title', text: '常用入口' });
    const quickList = quickCard.createDiv({ cls: 'rw-wb-nav-quick-grid' });
    const quickItems = [
      { label: '今日日志', onClick: () => this.openOrCreateDailyNote(formatYMD()) },
      { label: '快速收集', onClick: () => this.openInbox() },
      { label: '文献卡片库', onClick: () => this.plugin.activateLiteratureGallery('project') },
      { label: '小论文稿件库', onClick: () => this.plugin.activateManuscriptLibrary() },
    ];
    for (const q of quickItems) {
      const btn = quickList.createEl('button', {
        cls: 'rw-wb-nav-quick-btn',
        text: q.label,
        attr: { type: 'button' },
      });
      btn.addEventListener('click', q.onClick);
    }

    // Advisor tasks compact card
    const openAdvisorTasks = (data.advisorTasks || []).filter((t) => t.status !== '已交付');
    const advCard = sidebar.createDiv({ cls: 'rw-wb-nav-card rw-wb-nav-adv-card' });
    const advHead = advCard.createDiv({ cls: 'rw-wb-nav-adv-head' });
    advHead.createSpan({
      cls: 'rw-wb-nav-card-title',
      text: `导师交办 (${openAdvisorTasks.length})`,
    });
    const advAddBtn = advHead.createEl('button', {
      cls: 'rw-wb-nav-adv-add',
      text: '+ 新建',
      attr: { type: 'button', title: '新建导师交办任务卡' },
    });
    advAddBtn.addEventListener('click', () =>
      new NewAdvisorTaskModal(this.app, () => this.render()).open()
    );
    if (openAdvisorTasks.length === 0) {
      advCard.createDiv({ cls: 'rw-wb-nav-empty-inline', text: '暂无待办交办' });
    } else {
      const advList = advCard.createDiv({ cls: 'rw-wb-nav-list' });
      for (const t of openAdvisorTasks.slice(0, 5)) {
        const item = advList.createEl('button', {
          cls: 'rw-wb-nav-item rw-wb-nav-adv-item',
          attr: { type: 'button', title: t.file.path },
        });
        const topRow = item.createDiv({ cls: 'rw-wb-nav-adv-row' });
        topRow.createSpan({ cls: 'rw-wb-nav-item-name', text: t.name });
        const badgeCls =
          t.status === '待老师反馈'
            ? 'is-waiting'
            : t.status === '进行中'
              ? 'is-doing'
              : 'is-todo';
        topRow.createSpan({ cls: `rw-wb-nav-adv-badge ${badgeCls}`, text: t.status });
        if (t.ddl) {
          item.createDiv({ cls: 'rw-wb-nav-adv-ddl', text: `DDL: ${t.ddl}` });
        }
        item.addEventListener('click', () => openNoteByPath(this.app, t.file.path));
      }
    }

    // Dynamic folder card container (re-rendered on search without losing input focus)
    const foldersHost = sidebar.createDiv({ cls: 'rw-wb-nav-folders' });

    const renderFolderCards = () => {
      foldersHost.empty();
      const q = (this.sidebarSearch || '').trim().toLowerCase();
      const allMdFiles = this.app.vault.getMarkdownFiles();

      if (q) {
        const matches = allMdFiles
          .filter(
            (f) =>
              f.basename.toLowerCase().includes(q) ||
              f.path.toLowerCase().includes(q)
          )
          .sort((a, b) => b.stat.mtime - a.stat.mtime)
          .slice(0, 24);

        const resCard = foldersHost.createDiv({ cls: 'rw-wb-nav-card' });
        resCard.createDiv({
          cls: 'rw-wb-nav-card-title',
          text: `搜索结果 (${matches.length})`,
        });

        if (!matches.length) {
          resCard.createDiv({ cls: 'rw-wb-nav-empty', text: '没有匹配的笔记' });
          return;
        }
        const list = resCard.createDiv({ cls: 'rw-wb-nav-list' });
        for (const f of matches) {
          const item = list.createEl('button', {
            cls: 'rw-wb-nav-item',
            attr: { type: 'button', title: f.path },
          });
          item.createSpan({ cls: 'rw-wb-nav-item-name', text: f.basename });
          const folderLabel = f.parent && f.parent.path !== '/' ? f.parent.name : '根目录';
          item.createSpan({ cls: 'rw-wb-nav-item-meta', text: folderLabel });
          item.addEventListener('click', () => openNoteByPath(this.app, f.path));
        }
        return;
      }

      const countMdRecursive = (folder) => {
        let count = 0;
        for (const child of folder.children || []) {
          if (child instanceof TFile && child.extension === 'md') {
            count += 1;
          } else if (child instanceof TFolder) {
            count += countMdRecursive(child);
          }
        }
        return count;
      };

      const renderFolderNode = (parentEl, folder, depth) => {
        const children = [...(folder.children || [])];
        const subFolders = children
          .filter((c) => c instanceof TFolder)
          .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
        const mdFiles = children
          .filter((c) => c instanceof TFile && c.extension === 'md')
          .sort((a, b) => {
            if (folder.path === PATHS.dailyDir) {
              return b.basename.localeCompare(a.basename, 'zh-CN');
            }
            return a.basename.localeCompare(b.basename, 'zh-CN');
          });

        // Subfolders first
        for (const sub of subFolders) {
          // Special compact handling for the literature directory so 50+ cards don't flood the sidebar
          if (sub.path === PATHS.litCardsDir) {
            const cardCount = countMdRecursive(sub);
            const litBtn = parentEl.createEl('button', {
              cls: 'rw-wb-nav-item is-accent',
              attr: { type: 'button', title: '打开文献卡片库（分组展开）' },
            });
            litBtn.createSpan({
              cls: 'rw-wb-nav-item-name',
              text: `卡片 (${cardCount} 篇) ↗`,
            });
            litBtn.addEventListener('click', () =>
              this.plugin.activateLiteratureGallery('project')
            );
            continue;
          }

          const subCount = countMdRecursive(sub);
          if (subCount === 0 && sub.children.length === 0) continue;

          const subOpen = this.expandedFolders.has(sub.path);
          const group = parentEl.createDiv({
            cls: `rw-wb-nav-tree-group${subOpen ? ' is-open' : ''}`,
          });

          const subToggle = group.createEl('button', {
            cls: 'rw-wb-nav-sub-toggle',
            attr: { type: 'button', title: sub.path },
          });
          const sLeft = subToggle.createSpan({ cls: 'rw-wb-nav-folder-left' });
          sLeft.createSpan({ cls: 'rw-wb-nav-caret', text: subOpen ? '▾' : '▸' });
          sLeft.createSpan({ cls: 'rw-wb-nav-sub-name', text: sub.name });
          subToggle.createSpan({ cls: 'rw-wb-nav-sub-count', text: String(subCount) });

          subToggle.addEventListener('click', () => {
            if (this.expandedFolders.has(sub.path)) {
              this.expandedFolders.delete(sub.path);
            } else {
              this.expandedFolders.add(sub.path);
            }
            renderFolderCards();
          });

          if (subOpen) {
            const subBody = group.createDiv({ cls: 'rw-wb-nav-tree-children' });
            renderFolderNode(subBody, sub, depth + 1);
          }
        }

        // Markdown files at this level
        for (const f of mdFiles) {
          const item = parentEl.createEl('button', {
            cls: 'rw-wb-nav-item',
            attr: { type: 'button', title: f.path },
          });
          item.createSpan({ cls: 'rw-wb-nav-item-name', text: f.basename });
          item.addEventListener('click', () => openNoteByPath(this.app, f.path));
        }

        if (subFolders.length === 0 && mdFiles.length === 0) {
          parentEl.createDiv({ cls: 'rw-wb-nav-empty-inline', text: '（空目录）' });
        }
      };

      const folderDefs = [
        { key: PATHS.inboxDir, title: '收件与日志' },
        { key: PATHS.projectsDir, title: '课题项目' },
        { key: PATHS.litDir, title: '文献库' },
        { key: PATHS.methodsDir, title: '方法与数据' },
        { key: PATHS.systemDir, title: '系统与归档' },
      ];

      for (const def of folderDefs) {
        const rootFolder = this.app.vault.getAbstractFileByPath(def.key);
        if (!(rootFolder instanceof TFolder)) continue;

        const totalCount = countMdRecursive(rootFolder);
        const isOpen = this.expandedFolders.has(def.key);

        const card = foldersHost.createDiv({
          cls: `rw-wb-nav-card rw-wb-nav-folder-card${isOpen ? ' is-open' : ''}`,
        });

        const toggle = card.createEl('button', {
          cls: 'rw-wb-nav-folder-toggle',
          attr: { type: 'button', title: def.key },
        });
        const left = toggle.createSpan({ cls: 'rw-wb-nav-folder-left' });
        left.createSpan({ cls: 'rw-wb-nav-caret', text: isOpen ? '▾' : '▸' });
        left.createSpan({ cls: 'rw-wb-nav-folder-name', text: def.title });
        toggle.createSpan({ cls: 'rw-wb-nav-count', text: String(totalCount) });

        toggle.addEventListener('click', () => {
          if (this.expandedFolders.has(def.key)) {
            this.expandedFolders.delete(def.key);
          } else {
            this.expandedFolders.add(def.key);
          }
          renderFolderCards();
        });

        if (!isOpen) continue;

        const list = card.createDiv({ cls: 'rw-wb-nav-list' });
        renderFolderNode(list, rootFolder, 1);
      }
    };

    renderFolderCards();
    searchInput.addEventListener('input', () => {
      this.sidebarSearch = searchInput.value;
      renderFolderCards();
    });

    // Anchor jump card
    const secCard = sidebar.createDiv({ cls: 'rw-wb-nav-card' });
    secCard.createDiv({ cls: 'rw-wb-nav-card-title', text: '本页分区' });
    const secGrid = secCard.createDiv({ cls: 'rw-wb-nav-sec-grid' });
    const sections = [
      { label: '顶部', selector: '.rw-wb-hero' },
      { label: '日常', selector: '#rw-wb-daily' },
      { label: '课题', selector: '#rw-wb-projects' },
      { label: '文献', selector: '#rw-wb-lit' },
      { label: '产出', selector: '#rw-wb-outputs' },
    ];
    for (const s of sections) {
      const btn = secGrid.createEl('button', {
        cls: 'rw-wb-nav-sec-pill',
        text: s.label,
        attr: { type: 'button' },
      });
      btn.addEventListener('click', () => {
        const el = this.contentEl.querySelector(s.selector);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  }

  renderHero(shell) {
    const hero = shell.createDiv({ cls: 'rw-wb-hero' });
    const bgFile = this.app.vault.getAbstractFileByPath(normalizePath(PATHS.heroBanner));
    const bg = hero.createDiv({cls:'rw-wb-hero-bg'});
    if (bgFile instanceof TFile) bg.style.backgroundImage = 'url(' + JSON.stringify(this.app.vault.getResourcePath(bgFile)) + ')';
    else bg.classList.add('rw-fallback-landscape');
    hero.createDiv({ cls: 'rw-wb-hero-overlay' });

    const dots = hero.createDiv({ cls: 'rw-wb-hero-dots' });
    dots.createSpan({ cls: 'rw-wb-hero-dot' });
    dots.createSpan({ cls: 'rw-wb-hero-dot' });
    dots.createSpan({ cls: 'rw-wb-hero-dot' });

    const content = hero.createDiv({ cls: 'rw-wb-hero-content' });
    const left = content.createDiv({ cls: 'rw-wb-hero-left' });

    const titleRow = left.createDiv({ cls: 'rw-wb-hero-title-row' });
    titleRow.createEl('h1', { cls: 'rw-wb-hero-title', text: '科研工作台' });

    const now = new Date();
    this.domRefs.dateEl = left.createDiv({
      cls: 'rw-wb-hero-date',
      text: formatChineseDate(now),
    });

    const clockRow = left.createDiv({ cls: 'rw-wb-hero-clock-row' });
    this.domRefs.clockEl = clockRow.createDiv({
      cls: 'rw-wb-hero-clock',
      text: formatHM(now),
    });

    const actions = content.createDiv({ cls: 'rw-wb-hero-actions' });
    const dailyBtn = actions.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-primary',
      text: '打开今日日记 ↗',
      attr: { type: 'button' },
    });
    dailyBtn.addEventListener('click', () => this.openOrCreateDailyNote(formatYMD()));

    if (this.app.vault.getAbstractFileByPath(PATHS.weeklyIndex) instanceof TFile) {
      const weeklyBtn = actions.createEl('button', {
        cls: 'rw-wb-btn',
        text: '每周回顾',
        attr: { type: 'button' },
      });
      weeklyBtn.addEventListener('click', () => openNoteByPath(this.app, PATHS.weeklyIndex));
    }

    const msBtn = actions.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-soft',
      text: '稿件库',
      attr: { type: 'button', title: '打开 稿件库与状态管理' },
    });
    msBtn.addEventListener('click', () => this.plugin.activateManuscriptLibrary());

    const onMac = connector.windowsOnly && isMacOs();
    if (connector.launch || this.plugin.settings.researchWorkspaceUrl) {
      const wsBtn = actions.createEl('button', {
        cls: 'rw-wb-btn rw-wb-btn-amber',
        text: '工程台',
        attr: {
          type: 'button',
          title: onMac
            ? '仅限 Windows 本机使用'
            : '在 Obsidian 内嵌标签页打开 Research Workspace',
        },
      });
      if (onMac) {
        wsBtn.disabled = true;
      } else {
        wsBtn.addEventListener('click', () =>
          this.plugin.openWorkspace(
            buildWorkspaceUrl(this.plugin.settings.researchWorkspaceUrl, '', ''),
            'Research Workspace'
          )
        );
      }
    }
    if (connector.launch) {
      const launchBtn = actions.createEl('button', {
        cls: 'rw-wb-btn rw-wb-btn-soft',
        text: '启动工程台',
        attr: {
          type: 'button',
          title: onMac ? '仅限 Windows 本机使用' : '调用本机启动器拉起服务或刷新登录会话',
        },
      });
      if (onMac) {
        launchBtn.disabled = true;
      } else {
        launchBtn.addEventListener('click', () =>
          connector.launch(this.plugin.settings.researchWorkspaceLauncher)
        );
      }
    }
    if (!brand.alwaysShowGuidance && !this.app.vault.getAbstractFileByPath('AGENTS.md')) return;
    const agentsBtn = actions.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-soft',
      text: 'AGENTS 规范',
      attr: { type: 'button' },
    });
    agentsBtn.addEventListener('click', () => openNoteByPath(this.app, 'AGENTS.md'));
  }

  renderQuickBar(shell) {
    const bar = shell.createDiv({ cls: 'rw-wb-quickbar' });
    const items = [
      { label: '+ 随手记', fn: () => new QuickCaptureModal(this.app, () => this.render()).open() },
      { label: '+ 文献卡', fn: () => new NewLiteratureModal(this.app, () => this.render()).open() },
      { label: '+ 实验记录', fn: () => new NewExperimentModal(this.app, '', () => this.render()).open() },
      { label: '+ 新建课题', amber: true, fn: () => new NewProjectModal(this.app, () => this.render()).open() },
      { label: '+ 会议记录', fn: () => new NewMeetingModal(this.app, () => this.render()).open() },
      { label: '+ 导师任务', fn: () => new NewAdvisorTaskModal(this.app, () => this.render()).open() },
      { label: '+ 稿件/基金', fn: () => new NewManuscriptModal(this.app, () => this.render()).open() },
      { label: '+ 方法/数据', fn: () => new NewMethodDataModal(this.app, () => this.render()).open() },
    ];
    for (const it of items) {
      const btn = bar.createEl('button', {
        cls: `rw-wb-quick-btn${it.amber ? ' is-amber' : ''}`,
        text: it.label,
        attr: { type: 'button' },
      });
      btn.addEventListener('click', it.fn);
    }
  }

  renderKpiStrip(shell, kpi) {
    const grid = shell.createDiv({ cls: 'rw-wb-kpi-grid' });
    const cards = [
      { label: '收集箱', sub: '待整理待办', value: kpi.inbox, path: PATHS.inboxNote },
      { label: '文献库', sub: `已核验 ${kpi.litVerified} 篇`, value: kpi.lit, path: PATHS.readingQueue },
      { label: '进行中课题', sub: '查看课题工作台 ↓', value: kpi.proj, path: PATHS.msIndex },
      { label: '实验记录', sub: 'EXP 卡片', value: kpi.exp, path: PATHS.expIndex },
      { label: '写作与基金', sub: '稿件与选题', value: kpi.ms, path: PATHS.msIndex },
    ];
    for (const c of cards) {
      const card = grid.createDiv({ cls: 'rw-wb-kpi', attr: { role: 'button', tabindex: '0' } });
      card.addEventListener('keydown', ev => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); card.click(); }
      });
      const left = card.createDiv();
      left.createDiv({ cls: 'rw-wb-kpi-label', text: c.label });
      left.createDiv({ cls: 'rw-wb-kpi-sub', text: c.sub });
      card.createDiv({ cls: 'rw-wb-kpi-value', text: pad2(c.value) });
      card.addEventListener('click', () => {
        if (c.label === '进行中课题') {
          const el = this.contentEl.querySelector('#rw-wb-projects');
          if (el) el.scrollIntoView({ behavior: 'smooth' });
        } else if (c.label === '文献库') {
          this.plugin.activateLiteratureGallery('project');
        } else if (c.path === PATHS.inboxNote) {
          this.openInbox();
        } else if (this.app.vault.getAbstractFileByPath(c.path) instanceof TFile) {
          openNoteByPath(this.app, c.path);
        } else {
          this.contentEl.querySelector('#rw-wb-outputs')?.scrollIntoView({ behavior: 'smooth' });
        }
      });
    }
  }

  renderDailySection(shell, data) {
    const head = shell.createDiv({ cls: 'rw-wb-section-head', attr: { id: 'rw-wb-daily' } });
    head.createEl('h2', { cls: 'rw-wb-section-title', text: '日常工作台' });
    const openDone = data.allTasks.filter((t) => !t.completed).length;
    head.createDiv({
      cls: 'rw-wb-section-meta',
      text: `全部待办 ${data.allTasks.length} 项（未完成 ${openDone}）`,
    });

    const grid = shell.createDiv({ cls: 'rw-wb-daily-grid' });
    this.renderTasksCard(grid, data.allTasks);
    this.renderCalendarCard(grid, data.dailyDates);

    const rightStack = grid.createDiv({ cls: 'rw-wb-right-stack' });
    this.renderStudyTimerCard(rightStack);
    this.renderDdlCard(rightStack);
  }

  renderTasksCard(parent, allTasks) {
    const card = parent.createDiv({ cls: 'rw-wb-card' });
    const head = card.createDiv({ cls: 'rw-wb-card-head' });
    head.createDiv({ cls: 'rw-wb-card-title', text: '今日重点' });

    const pills = head.createDiv({ cls: 'rw-wb-pills' });
    for (const f of [
      { id: 'all', label: '全部' },
      { id: 'today', label: '今日' },
      { id: 'project', label: '课题' },
    ]) {
      const p = pills.createEl('button', {
        cls: `rw-wb-pill${this.taskFilter === f.id ? ' is-active' : ''}`,
        text: f.label,
        attr: { type: 'button' },
      });
      p.addEventListener('click', () => {
        this.taskFilter = f.id;
        this.render();
      });
    }

    const addForm = card.createEl('form', { cls: 'rw-wb-task-add-row' });
    const input = addForm.createEl('input', {
      cls: 'rw-wb-input',
      attr: { type: 'text', placeholder: `快速添加今日待办（写入今日日志 ${formatYMD()}.md）…` },
    });
    addForm.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-amber rw-wb-btn-sm',
      text: '+ 添加',
      attr: { type: 'submit' },
    });
    addForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const val = input.value.trim();
      if (!val) return;
      const ymd = formatYMD();
      const todayPath = normalizePath(`${PATHS.dailyDir}/${ymd}.md`);
      if (!this.app.vault.getAbstractFileByPath(todayPath)) {
        await ensureFolder(this.app.vault, PATHS.dailyDir);
        await this.app.vault.create(todayPath, await this.dailyBody(ymd));
      }
      await appendToSectionOrEnd(this.app, todayPath, '## 今日重点', `- [ ] ${val}`, false);
      input.value = '';
      new Notice(`已添加到今日日志（${ymd}）`);
      await this.render();
    });

    const filtered = allTasks.filter((t) =>
      this.taskFilter === 'all' ? true : t.category === this.taskFilter
    );
    const list = card.createDiv({ cls: 'rw-wb-task-list' });
    if (!filtered.length) {
      list.createDiv({ cls: 'rw-wb-empty', text: '该筛选下暂无待办任务。' });
    } else {
      for (const t of filtered.slice(0, 30)) {
        const row = list.createDiv({ cls: `rw-wb-task-item${t.completed ? ' is-done' : ''}` });
        const cb = row.createEl('input', { attr: { type: 'checkbox' } });
        cb.checked = t.completed;
        cb.addEventListener('change', () => this.toggleTask(t));

        const body = row.createDiv({ cls: 'rw-wb-task-body' });
        body.createDiv({ cls: 'rw-wb-task-text', text: t.text });
        const src = body.createDiv({ cls: 'rw-wb-task-source', text: `↗ ${t.sourceName}` });
        src.addEventListener('click', () => this.app.workspace.getLeaf(false).openFile(t.file));
      }
    }

    const foot = card.createDiv({ cls: 'rw-wb-card-foot' });
    const doneCnt = filtered.filter((t) => t.completed).length;
    foot.createSpan({ text: `当前视图 ${filtered.length} 项 · 已完成 ${doneCnt}` });
    const writeBtn = foot.createEl('button', {
      cls: 'rw-wb-link',
      text: '打开今日日志 →',
      attr: { type: 'button' },
    });
    writeBtn.addEventListener('click', () => this.openOrCreateDailyNote(formatYMD()));
  }

  renderCalendarCard(parent, dailyDates) {
    const card = parent.createDiv({ cls: 'rw-wb-card' });
    const head = card.createDiv({ cls: 'rw-wb-card-head' });
    head.createDiv({ cls: 'rw-wb-card-title', text: '日历与日程' });

    const nav = head.createDiv({ cls: 'rw-wb-cal-nav' });
    const prev = nav.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-soft',
      text: '‹',
      attr: { type: 'button' },
    });
    prev.addEventListener('click', () => {
      this.calMonth -= 1;
      if (this.calMonth < 0) {
        this.calMonth = 11;
        this.calYear -= 1;
      }
      this.render();
    });
    nav.createSpan({
      cls: 'rw-wb-cal-month',
      text: `${this.calYear}年${this.calMonth + 1}月`,
    });
    const next = nav.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-soft',
      text: '›',
      attr: { type: 'button' },
    });
    next.addEventListener('click', () => {
      this.calMonth += 1;
      if (this.calMonth > 11) {
        this.calMonth = 0;
        this.calYear += 1;
      }
      this.render();
    });

    const weekdays = card.createDiv({ cls: 'rw-wb-cal-weekdays' });
    for (const w of ['一', '二', '三', '四', '五', '六', '日']) {
      weekdays.createDiv({ text: w });
    }

    const eventDates = new Set((this.plugin.settings.events || []).map((e) => e.date));
    for (const d of this.plugin.settings.ddls || []) {
      if (d.date) eventDates.add(String(d.date).slice(0, 10));
    }

    const todayStr = formatYMD();
    const firstDay = new Date(this.calYear, this.calMonth, 1);
    const startOffset = (firstDay.getDay() + 6) % 7; // Monday = 0
    const daysInMonth = new Date(this.calYear, this.calMonth + 1, 0).getDate();
    const daysInPrev = new Date(this.calYear, this.calMonth, 0).getDate();

    const grid = card.createDiv({ cls: 'rw-wb-cal-grid' });
    for (let i = 0; i < 42; i++) {
      let y = this.calYear;
      let m = this.calMonth;
      let dNum = 0;
      let outside = false;
      if (i < startOffset) {
        dNum = daysInPrev - startOffset + i + 1;
        m -= 1;
        if (m < 0) {
          m = 11;
          y -= 1;
        }
        outside = true;
      } else if (i >= startOffset + daysInMonth) {
        dNum = i - startOffset - daysInMonth + 1;
        m += 1;
        if (m > 11) {
          m = 0;
          y += 1;
        }
        outside = true;
      } else {
        dNum = i - startOffset + 1;
      }
      const ymd = `${y}-${pad2(m + 1)}-${pad2(dNum)}`;
      const cell = grid.createDiv({
        cls: `rw-wb-cal-day${outside ? ' is-outside' : ''}${ymd === todayStr ? ' is-today' : ''}`,
      });
      cell.createSpan({ text: String(dNum) });

      const hasDaily = dailyDates.has(ymd);
      const hasEvent = eventDates.has(ymd);
      if (hasDaily || hasEvent) {
        const dots = cell.createDiv({ cls: 'rw-wb-cal-dots' });
        if (hasDaily) dots.createSpan({ cls: 'rw-wb-cal-dot is-daily' });
        if (hasEvent) dots.createSpan({ cls: 'rw-wb-cal-dot is-event' });
      }
      cell.setAttr('title', `点击打开或创建 ${ymd} 日志`);
      cell.addEventListener('click', () => this.openOrCreateDailyNote(ymd));
    }

    // Upcoming events
    const evtHead = card.createDiv({ cls: 'rw-wb-card-head' });
    evtHead.createSpan({ cls: 'rw-wb-label', text: '近期日程' });
    const addEvtBtn = evtHead.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-amber rw-wb-btn-xs',
      text: '+ 日程',
      attr: { type: 'button' },
    });
    addEvtBtn.addEventListener('click', () => new AddEventModal(this.plugin, todayStr, () => this.render()).open());

    const evtList = card.createDiv({ cls: 'rw-wb-events-list' });
    const events = (this.plugin.settings.events || []).filter((e) => e.date >= todayStr).slice(0, 5);
    if (!events.length) {
      evtList.createDiv({ cls: 'rw-wb-empty', text: '近期暂无日程，点击「+ 日程」添加。' });
    } else {
      for (const e of events) {
        const row = evtList.createDiv({ cls: 'rw-wb-event-row' });
        row.createSpan({ cls: 'rw-wb-event-date', text: `${e.date.slice(5)}${e.time ? ` ${e.time}` : ''}` });
        row.createSpan({ cls: 'rw-wb-event-title', text: e.title });
        const del = row.createEl('button', {
          cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-danger',
          text: '×',
          attr: { type: 'button', title: '删除日程' },
        });
        del.addEventListener('click', async () => {
          this.plugin.settings.events = this.plugin.settings.events.filter((x) => x.id !== e.id);
          await this.plugin.saveSettings();
          this.render();
        });
      }
    }
  }

  renderStudyTimerCard(parent) {
    const card = parent.createDiv({ cls: 'rw-wb-card' });
    const head = card.createDiv({ cls: 'rw-wb-card-head' });
    head.createDiv({ cls: 'rw-wb-card-title', text: '今日学习计时' });
    const badge = head.createSpan({
      cls: `rw-wb-timer-status${this.timerRunning ? ' is-running' : ''}`,
      text: this.timerRunning ? '● 计时中' : '已暂停',
    });

    const elapsed = this.plugin.settings.studyTimer?.elapsedSeconds || 0;
    this.domRefs.timerDisplayEl = card.createDiv({
      cls: 'rw-wb-timer-display',
      text: formatHMS(elapsed),
    });

    const controls = card.createDiv({ cls: 'rw-wb-timer-controls' });
    const toggleBtn = controls.createEl('button', {
      cls: `rw-wb-btn rw-wb-btn-sm ${this.timerRunning ? 'rw-wb-btn-amber' : 'rw-wb-btn-primary'}`,
      text: this.timerRunning ? '暂停' : '开始专注',
      attr: { type: 'button' },
    });
    toggleBtn.addEventListener('click', async () => {
      this.timerRunning = !this.timerRunning;
      badge.toggleClass('is-running', this.timerRunning);
      badge.setText(this.timerRunning ? '● 计时中' : '已暂停');
      toggleBtn.toggleClass('rw-wb-btn-amber', this.timerRunning);
      toggleBtn.toggleClass('rw-wb-btn-primary', !this.timerRunning);
      toggleBtn.setText(this.timerRunning ? '暂停' : '开始专注');
      await this.plugin.saveSettings();
    });

    const resetBtn = controls.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-sm rw-wb-btn-soft',
      text: '清零',
      attr: { type: 'button' },
    });
    resetBtn.addEventListener('click', async () => {
      this.timerRunning = false;
      this.lastReminderBucket = 0;
      this.plugin.settings.studyTimer = { date: formatYMD(), elapsedSeconds: 0 };
      await this.plugin.saveSettings();
      this.render();
    });

    const remindMin = Number(this.plugin.settings.restReminderMinutes) || 0;
    card.createDiv({
      cls: 'rw-wb-timer-note',
      text: remindMin > 0 ? `每专注 ${remindMin} 分钟提醒休息一次` : '已关闭休息提醒（可在插件设置中开启）',
    });
  }

  renderDdlCard(parent) {
    const card = parent.createDiv({ cls: 'rw-wb-card' });
    const head = card.createDiv({ cls: 'rw-wb-card-head' });
    head.createDiv({ cls: 'rw-wb-card-title', text: '重要 DDL' });
    const mgrBtn = head.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-amber rw-wb-btn-xs',
      text: '+ 管理',
      attr: { type: 'button' },
    });
    mgrBtn.addEventListener('click', () => new ManageDdlModal(this.plugin, () => this.render()).open());

    const active = this.getActiveDdl();
    if (!active) {
      card.createDiv({ cls: 'rw-wb-empty', text: '暂无倒计时，点击「+ 管理」设置重要截止日期。' });
      return;
    }
    const cd = computeCountdown(active.date);
    card.createDiv({ cls: 'rw-wb-ddl-title', text: active.title });
    card.createDiv({
      cls: 'rw-wb-ddl-date',
      text: `${active.date.replace('T', ' ').slice(0, 16)}${cd.overdue ? ' · 已超期' : ''}`,
    });

    const grid = card.createDiv({ cls: 'rw-wb-countdown' });
    this.domRefs.cdNums = {};
    this.domRefs.cdBoxes = [];
    for (const [key, unit] of [
      ['days', '天'],
      ['hours', '时'],
      ['mins', '分'],
      ['secs', '秒'],
    ]) {
      const box = grid.createDiv({ cls: `rw-wb-cd-box${cd.overdue ? ' is-overdue' : ''}` });
      const num = box.createDiv({ cls: 'rw-wb-cd-num', text: cd[key] });
      box.createDiv({ cls: 'rw-wb-cd-unit', text: unit });
      this.domRefs.cdNums[key] = num;
      this.domRefs.cdBoxes.push(box);
    }
  }

  renderProjectsSection(shell, projects) {
    this.plugin.research.beginHome(this, projects);
    const head = shell.createDiv({ cls: 'rw-wb-section-head', attr: { id: 'rw-wb-projects' } });
    head.createEl('h2', { cls: 'rw-wb-section-title', text: '研究项目' });
    const activeCount = projects.filter((p) => p.status !== '已归档').length;
    const archCount = projects.filter((p) => p.status === '已归档').length;
    const meta = head.createDiv({ cls: 'rw-wb-section-meta' });
    meta.createSpan({ text: `${activeCount} 个进行中 · ${archCount} 个已归档` });
    const newBtn = meta.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-amber rw-wb-btn-sm',
      text: '+ 新建课题',
      attr: { type: 'button' },
    });
    newBtn.addEventListener('click', () => new NewProjectModal(this.app, () => this.render()).open());

    const card = shell.createDiv({ cls: 'rw-wb-card' });
    if (!projects.length) {
      card.createDiv({ cls: 'rw-wb-empty', text: '新建课题主页，或给现有 Markdown 笔记添加 type 属性并设为 project，即可在这里管理任务和进度。' });
      return;
    }

    const list = card.createDiv({ cls: 'rw-wb-proj-list' });
    for (const p of projects) {
      const row = list.createDiv({ cls: 'rw-wb-proj-row' });

      // Column 1: Name + domain + task progress bar
      const col1 = row.createDiv({ cls: 'rw-wb-proj-col' });
      const titleEl = col1.createDiv({ cls: 'rw-wb-proj-name', text: p.name });
      titleEl.addEventListener('click', () => this.app.workspace.getLeaf(false).openFile(p.file));

      const totalT = p.tasks.length;
      const doneT = p.tasks.filter((t) => t.completed).length;
      const pct = totalT > 0 ? Math.round((doneT / totalT) * 100) : 0;
      const sub = col1.createDiv({ cls: 'rw-wb-proj-sub' });
      if (p.domain) sub.createSpan({ cls: 'rw-wb-badge is-blue', text: p.domain });
      sub.createSpan({
        text: totalT > 0 ? `${doneT}/${totalT} 任务 · ${pct}%` : '暂无勾选任务',
      });

      const bar = col1.createDiv({ cls: 'rw-wb-segbar' });
      const filled = totalT > 0 ? Math.round((doneT / totalT) * 10) : 0;
      for (let i = 0; i < 10; i++) {
        bar.createDiv({ cls: `rw-wb-seg${i < filled ? ' is-filled' : ''}` });
      }

      // Column 2: 5-stage clickable pipeline
      const col2 = row.createDiv({ cls: 'rw-wb-proj-col' });
      const track = col2.createDiv({ cls: 'rw-wb-stage-track' });
      const stageIdx = ALL_STAGES.indexOf(p.stage);
      const isFinished = p.stage === '已完成' || p.stage === '已归档';
      STAGES.forEach((st, idx) => {
        let cls = 'rw-wb-stage-pill';
        let prefix = '';
        if (isFinished || (stageIdx >= 0 && idx < stageIdx)) {
          cls += ' is-done';
          prefix = '✓ ';
        } else if (idx === stageIdx) {
          cls += ' is-current';
          prefix = '• ';
        }
        const pill = track.createEl('button', {
          cls,
          text: `${prefix}${st}`,
          attr: { type: 'button', title: `点击切换为「${st}」` },
        });
        pill.addEventListener('click', async () => {
          await this.app.fileManager.processFrontMatter(p.file, (fm) => {
            fm.stage = st;
          });
          new Notice(`「${p.name}」阶段已更新为：${st}`);
          await this.render();
        });
      });

      // Column 3: Current & next step + counts
      const col3 = row.createDiv({ cls: 'rw-wb-proj-col' });
      col3.createDiv({
        cls: 'rw-wb-proj-next',
        text: p.nextStep ? '计划 · ' + p.nextStep : p.sciQuestion || '点击「更新」填写当前下一步动作',
      });
      const badges = col3.createDiv({ cls: 'rw-wb-proj-badges' });
      badges.createSpan({ cls: 'rw-wb-badge', text: `实验卡 ${p.expCount}` });
      badges.createSpan({ cls: 'rw-wb-badge', text: `稿件 ${p.msCount}` });
      badges.createSpan({
        cls: `rw-wb-badge${p.litVerified > 0 ? ' is-green' : ''}`,
        text: `已核验文献 ${p.litVerified}/${p.litTotal}`,
      });

      // Column 4: DDL + Actions
      const col4 = row.createDiv({ cls: 'rw-wb-proj-ops' });
      if (p.ddl) {
        col4.createSpan({ cls: 'rw-wb-badge is-amber', text: `DDL ${String(p.ddl).slice(0, 10)}` });
      }
      const btnRow = col4.createDiv({ cls: 'rw-wb-proj-btn-row' });
      this.plugin.research.attachRow(this, p, row, btnRow);
      const taskBtn = btnRow.createEl('button', {
        cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-soft',
        text: '任务 / 勾选',
        attr: { type: 'button' },
      });
      taskBtn.addEventListener('click', () =>
        new ProjectTasksModal(this.app, p, (t) => this.toggleTask(t), () => this.render()).open()
      );
      const editBtn = btnRow.createEl('button', {
        cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-amber',
        text: '更新',
        attr: { type: 'button' },
      });
      editBtn.addEventListener('click', () => new ProjectEditModal(this.app, p, () => this.render()).open());
      const onMac = connector.windowsOnly && isMacOs();
      if (p.workspaceProjectId && (connector.launch || this.plugin.settings.researchWorkspaceUrl)) {
        const wsBase = this.plugin.settings.researchWorkspaceUrl;
        const wsOverviewBtn = btnRow.createEl('button', {
          cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-primary',
          text: '工程台总览',
          attr: { type: 'button', title: onMac ? '仅限 Windows 本机使用' : `打开 ${p.workspaceProjectId} 总览` },
        });
        if (onMac) {
          wsOverviewBtn.disabled = true;
        } else {
          wsOverviewBtn.addEventListener('click', () =>
            this.plugin.openWorkspace(
              buildWorkspaceUrl(wsBase, p.workspaceProjectId, 'overview'),
              `${p.name} · 总览`
            )
          );
        }
        const wsFigBtn = btnRow.createEl('button', {
          cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-soft',
          text: '图件与附表',
          attr: { type: 'button', title: onMac ? '仅限 Windows 本机使用' : `打开 ${p.workspaceProjectId} 图件与附表修订中心` },
        });
        if (onMac) {
          wsFigBtn.disabled = true;
        } else {
          wsFigBtn.addEventListener('click', () =>
            this.plugin.openWorkspace(
              buildWorkspaceUrl(wsBase, p.workspaceProjectId, 'figures'),
              `${p.name} · 图件`
            )
          );
        }
      }
      if (p.folderUrl) {
        const hBtn = btnRow.createEl('button', {
          cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-soft',
          text: '项目目录 ↗',
          attr: { type: 'button', title: onMac ? '仅限 Windows 本机使用' : p.folderUrl },
        });
        if (onMac) {
          hBtn.disabled = true;
        } else {
          hBtn.addEventListener('click', () => openExternalUrl(p.folderUrl));
        }
      }
    }
  }

  renderLiteratureSection(shell, litCards) {
    const head = shell.createDiv({ cls: 'rw-wb-section-head', attr: { id: 'rw-wb-lit' } });
    head.createEl('h2', { cls: 'rw-wb-section-title', text: '继续阅读与文献库' });
    const meta = head.createDiv({ cls: 'rw-wb-section-meta' });
    const total = litCards.length;
    if (total > 0) {
      meta.createSpan({
        cls: 'rw-wb-badge is-blue',
        text: total > HOME_LIT_LIMIT ? `显示 ${HOME_LIT_LIMIT} / ${total} 篇` : `共 ${total} 篇`,
      });
    }

    const newLit = meta.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-amber rw-wb-btn-sm',
      text: '+ 文献卡',
      attr: { type: 'button' },
    });
    newLit.addEventListener('click', () => new NewLiteratureModal(this.app, () => this.render()).open());

    const card = shell.createDiv({ cls: 'rw-wb-card' });
    if (!total) {
      card.createDiv({
        cls: 'rw-wb-empty',
        text: `点击「+ 文献卡」记录题录与证据。新卡片保存在 ${PATHS.litCardsDir}/。`,
      });
      return;
    }

    const grid = card.createDiv({ cls: 'rw-wb-lit-grid' });
    for (const lit of litCards.slice(0, HOME_LIT_LIMIT)) {
      renderLitCardElement(grid, this.app, lit);
    }

    if (total > HOME_LIT_LIMIT) {
      const moreBar = card.createDiv({ cls: 'rw-wb-lit-more-bar' });
      moreBar.createSpan({
        text: `首页仅展示最新 ${HOME_LIT_LIMIT} 篇预览，库内共有 ${total} 篇文献卡片`,
      });
      const expandBtn = moreBar.createEl('button', {
        cls: 'rw-wb-btn rw-wb-btn-amber rw-wb-btn-sm',
        text: `查看全部 ${total} 篇（分类展开） →`,
        attr: { type: 'button' },
      });
      expandBtn.addEventListener('click', () => this.plugin.activateLiteratureGallery('project'));
    }
  }

  renderOutputsSection(shell, data) {
    const head = shell.createDiv({ cls: 'rw-wb-section-head', attr: { id: 'rw-wb-outputs' } });
    head.createEl('h2', { cls: 'rw-wb-section-title', text: '写作、实验与汇报' });

    const grid = shell.createDiv({ cls: 'rw-wb-out-grid' });
    const indexLinks = (card, pairs) => {
      const available = pairs.filter(([, path]) => this.app.vault.getAbstractFileByPath(path) instanceof TFile);
      if (!available.length) return;
      const footer = card.createDiv({ cls: 'rw-wb-card-foot' });
      for (const [label, path] of available) {
        const link = footer.createEl('button', { cls: 'rw-wb-link', text: label + ' →', attr: { type: 'button' } });
        link.addEventListener('click', () => openNoteByPath(this.app, path));
      }
    };

    // Card 1: Manuscripts & Grants
    const c1 = grid.createDiv({ cls: 'rw-wb-card' });
    const h1 = c1.createDiv({ cls: 'rw-wb-card-head' });
    h1.createDiv({ cls: 'rw-wb-card-title', text: '论文写作与基金' });
    const b1 = h1.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-amber rw-wb-btn-xs',
      text: '+ 新建',
      attr: { type: 'button' },
    });
    b1.addEventListener('click', () => new NewManuscriptModal(this.app, () => this.render()).open());
    const l1 = c1.createDiv({ cls: 'rw-wb-item-list' });
    if (!data.manuscripts.length) {
      l1.createDiv({ cls: 'rw-wb-empty', text: '暂无稿件或基金记录。' });
    } else {
      for (const ms of data.manuscripts.slice(0, 6)) {
        const r = l1.createDiv({ cls: 'rw-wb-item-row' });
        r.createSpan({ cls: 'rw-wb-item-name', text: ms.name });
        r.createSpan({ cls: 'rw-wb-badge is-blue', text: ms.stage });
        r.addEventListener('click', () => this.app.workspace.getLeaf(false).openFile(ms.file));
        attachFileContextMenu(r, this.app, ms.file, () => this.render());
      }
    }
    indexLinks(c1, [['稿件进度', PATHS.msIndex], ['基金构思', PATHS.grantsDir + '/基金构思.md']]);

    // Card 2: Experiments & Methods
    const c2 = grid.createDiv({ cls: 'rw-wb-card' });
    const h2 = c2.createDiv({ cls: 'rw-wb-card-head' });
    h2.createDiv({ cls: 'rw-wb-card-title', text: '实验记录与方法' });
    const b2 = h2.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-amber rw-wb-btn-xs',
      text: '+ 新建',
      attr: { type: 'button' },
    });
    b2.addEventListener('click', () => new NewExperimentModal(this.app, '', () => this.render()).open());
    const l2 = c2.createDiv({ cls: 'rw-wb-item-list' });
    if (!data.experiments.length) {
      l2.createDiv({ cls: 'rw-wb-empty', text: '实验卡记录在当前库内。创建前请先准备课题主页，并核对已有的实验编号。' });
    } else {
      for (const exp of data.experiments.slice(0, 6)) {
        const r = l2.createDiv({ cls: 'rw-wb-item-row' });
        r.createSpan({ cls: 'rw-wb-item-name', text: exp.name });
        const stCls =
          exp.status === '已封存'
            ? 'is-green'
            : exp.status === '待复核'
            ? 'is-amber'
            : exp.status === '零结果'
            ? 'is-orange'
            : 'is-blue';
        r.createSpan({ cls: `rw-wb-badge ${stCls}`, text: exp.status });
        r.addEventListener('click', () => this.app.workspace.getLeaf(false).openFile(exp.file));
        attachFileContextMenu(r, this.app, exp.file, () => this.render());
      }
    }
    indexLinks(c2, [['实验索引', PATHS.expIndex], ['方法手册', PATHS.methodIndex], ['数据目录', PATHS.dataIndex]]);

    // Card 3: Meetings & Weekly
    const c3 = grid.createDiv({ cls: 'rw-wb-card' });
    const h3 = c3.createDiv({ cls: 'rw-wb-card-head' });
    h3.createDiv({ cls: 'rw-wb-card-title', text: '会议与周报' });
    const b3 = h3.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-amber rw-wb-btn-xs',
      text: '+ 新建',
      attr: { type: 'button' },
    });
    b3.addEventListener('click', () => new NewMeetingModal(this.app, () => this.render()).open());
    const l3 = c3.createDiv({ cls: 'rw-wb-item-list' });
    const combined = [
      ...data.meetings.map((m) => ({ file: m.file, name: m.name, tag: String(m.date).slice(5), cls: 'is-blue' })),
      ...data.weeklies.map((w) => ({ file: w.file, name: w.name, tag: '周报', cls: 'is-green' })),
    ];
    if (!combined.length) {
      l3.createDiv({ cls: 'rw-wb-empty', text: '暂无会议或周报记录。' });
    } else {
      for (const it of combined.slice(0, 6)) {
        const r = l3.createDiv({ cls: 'rw-wb-item-row' });
        r.createSpan({ cls: 'rw-wb-item-name', text: it.name });
        r.createSpan({ cls: `rw-wb-badge ${it.cls}`, text: it.tag });
        r.addEventListener('click', () => this.app.workspace.getLeaf(false).openFile(it.file));
        attachFileContextMenu(r, this.app, it.file, () => this.render());
      }
    }
    indexLinks(c3, [['会议与汇报', PATHS.meetingIndex], ['每周回顾', PATHS.weeklyIndex]]);
  }
}

module.exports = { RwWorkbenchView };
