'use strict';
const { Plugin, Notice } = require('obsidian');
const { makeWriter, readSettings } = require('../config.cjs');
const { ResearchModule } = require('../home.cjs');
const { VIEW_TYPE_WORKBENCH, VIEW_TYPE_LIT_GALLERY, VIEW_TYPE_WORKSPACE_EMBED, VIEW_TYPE_MANUSCRIPTS, applyFolders, openExternalUrl, buildWorkspaceUrl } = require('./base.cjs');
const { QuickCaptureModal } = require('./modals.cjs');
const { RwWorkbenchView } = require('./dashboard.cjs');
const { RwLiteratureGalleryView } = require('./gallery.cjs');
const { safeWorkspaceUrl, RwWorkspaceEmbedView } = require('./workspace.cjs');
const { resolveManuscriptDir, RwManuscriptLibraryView } = require('./manuscripts.cjs');
const { RwWorkbenchSettingTab } = require('./settings.cjs');
const brand = require('../brand.cjs');
const connector = require('../connector.cjs');

/* ---------- Plugin Entrypoint ---------- */

module.exports = class RwResearchWorkbenchPlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.persist = makeWriter(data => this.saveData(data));
    this.research = new ResearchModule(this);

    this.registerView(VIEW_TYPE_WORKBENCH, (leaf) => new RwWorkbenchView(leaf, this));
    this.registerView(VIEW_TYPE_LIT_GALLERY, (leaf) => new RwLiteratureGalleryView(leaf, this));
    this.registerView(VIEW_TYPE_WORKSPACE_EMBED, (leaf) => new RwWorkspaceEmbedView(leaf, this));
    this.registerView(VIEW_TYPE_MANUSCRIPTS, (leaf) => new RwManuscriptLibraryView(leaf, this));

    this.addRibbonIcon('layout-dashboard', '打开 '+brand.title, () => {
      this.activateView();
    });

    this.addCommand({
      id: 'open-'+brand.prefix+'-workbench',
      name: '打开 '+brand.title,
      callback: () => this.activateView(),
    });

    this.addCommand({
      id: 'open-'+brand.prefix+'-manuscript-library',
      name: '打开 '+brand.label+'小论文稿件库',
      callback: () => this.activateManuscriptLibrary(),
    });

    this.addCommand({
      id: 'open-'+brand.prefix+'-workspace-embed',
      name: '在 Obsidian 中打开 Research Workspace',
      callback: () =>
        this.openWorkspaceInTab(
          buildWorkspaceUrl(this.settings.researchWorkspaceUrl, '', ''),
          'Research Workspace'
        ),
    });

    this.addCommand({
      id: 'open-'+brand.prefix+'-literature-gallery',
      name: '打开 '+brand.label+'文献卡片库（分类展开）',
      callback: () => this.activateLiteratureGallery('project'),
    });

    this.addCommand({
      id: brand.prefix+'-quick-capture',
      name: '随手记 → 快速收集',
      callback: () => new QuickCaptureModal(this.app).open(),
    });

    this.settingsTab = new RwWorkbenchSettingTab(this.app, this);
    this.addSettingTab(this.settingsTab);

    this.app.workspace.onLayoutReady(() => {
      if (this.settings.openOnStartup) {
        this.activateView();
      }
    });
  }

  onunload() {
    this.research?.dispose();
    // Obsidian automatically detaches registered view leaves on plugin unload.
  }

  async activateView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_WORKBENCH)[0];
    if (!leaf) {
      leaf = workspace.getLeaf('tab');
      await leaf.setViewState({ type: VIEW_TYPE_WORKBENCH, active: true });
    }
    await workspace.revealLeaf(leaf);
    workspace.setActiveLeaf(leaf, {focus: true});
  }

  async openWorkspace(url, title = 'Research Workspace') {
    if (!buildWorkspaceUrl(this.settings.researchWorkspaceUrl)) return new Notice(connector.prompt);
    if (this.settings.openWorkspaceEmbedded === false) {
      openExternalUrl(safeWorkspaceUrl(url, this.settings.researchWorkspaceUrl));
      return;
    }
    await this.openWorkspaceInTab(url, title);
  }

  async openWorkspaceInTab(url, title = 'Research Workspace') {
    if (!connector.ready(this.settings) || !buildWorkspaceUrl(this.settings.researchWorkspaceUrl)) return new Notice(connector.prompt);
    const safeUrl = safeWorkspaceUrl(url, this.settings.researchWorkspaceUrl);
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_WORKSPACE_EMBED)[0];
    if (!leaf) {
      leaf = workspace.getLeaf('tab');
      await leaf.setViewState({
        type: VIEW_TYPE_WORKSPACE_EMBED,
        active: true,
        state: { url: safeUrl, title },
      });
    } else if (leaf.view && typeof leaf.view.navigateTo === 'function') {
      leaf.view.navigateTo(safeUrl, title);
    } else {
      await leaf.setViewState({
        type: VIEW_TYPE_WORKSPACE_EMBED,
        active: true,
        state: { url: safeUrl, title },
      });
    }
    workspace.revealLeaf(leaf);
  }

  async activateManuscriptLibrary() {
    if (!resolveManuscriptDir(this.app,this.settings)) return new Notice('请先在设置中指定稿件库目录。');
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_MANUSCRIPTS)[0];
    if (!leaf) {
      leaf = workspace.getLeaf('tab');
      await leaf.setViewState({ type: VIEW_TYPE_MANUSCRIPTS, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  async activateLiteratureGallery(groupBy = 'project') {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_LIT_GALLERY)[0];
    if (!leaf) {
      leaf = workspace.getLeaf('tab');
      await leaf.setViewState({ type: VIEW_TYPE_LIT_GALLERY, active: true });
    }
    workspace.revealLeaf(leaf);
    if (leaf.view && typeof leaf.view.setGroupBy === 'function' && groupBy) {
      leaf.view.setGroupBy(groupBy);
      await leaf.view.renderFull();
    }
  }

  async loadSettings() {
    this.settings = readSettings(await this.loadData());
    this.folderError = '';
    try { applyFolders(this.settings.folders); }
    catch (error) {
      this.folderError = error.message;
      applyFolders();
      new Notice('工作台临时采用默认目录，请先在设置中修复目录配置。' + this.folderError, 12000);
    }
  }

  saveSettings() {
    return this.persist(this.settings);
  }
};
