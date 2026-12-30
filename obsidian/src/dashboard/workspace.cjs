'use strict';
const { ItemView } = require('obsidian');
const { VIEW_TYPE_WORKSPACE_EMBED, openExternalUrl, isMacOs, buildWorkspaceUrl } = require('./base.cjs');
const brand = require('../brand.cjs');
const connector = require('../connector.cjs');

/* ---------- Embedded Research Workspace View ---------- */

function safeWorkspaceUrl(rawUrl, fallbackBase) {
  const fallback = buildWorkspaceUrl(fallbackBase, '', '');
  if (!fallback) return '';
  try {
    const target = new URL(rawUrl || fallback);
    if (!target.username && !target.password && target.origin === new URL(fallback).origin && !target.hash.includes('ticket=')) {
      return target.toString();
    }
  } catch {}
  return fallback;
}

class RwWorkspaceEmbedView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.currentUrl = safeWorkspaceUrl('', plugin.settings.researchWorkspaceUrl);
    this.viewTitle = 'Research Workspace';
    this.webviewEl = null;
    this.frameWrapEl = null;
    this.urlEl = null;
    this.statusEl = null;
    this.errorBarEl = null;
    this.errorTextEl = null;
    this._navSeq = 0;
  }

  getViewType() {
    return VIEW_TYPE_WORKSPACE_EMBED;
  }

  getDisplayText() {
    return this.viewTitle || 'Research Workspace';
  }

  getIcon() {
    return 'globe';
  }

  getState() {
    return {
      url: this.currentUrl,
      title: this.viewTitle,
    };
  }

  async setState(state, result) {
    if (state && typeof state === 'object') {
      if (state.url) this.currentUrl = safeWorkspaceUrl(state.url, this.plugin.settings.researchWorkspaceUrl);
      if (state.title) this.viewTitle = String(state.title);
    }
    await super.setState(state, result);
    if (this.urlEl) {
      this.urlEl.textContent = this.currentUrl;
      this.urlEl.setAttr('title', this.currentUrl);
    }
    this.leaf.updateHeader();
    if (this.frameWrapEl) {
      await this.loadWithTicket(this.currentUrl);
    }
  }

  async onOpen() {
    this.render();
    // Defer one tick so Obsidian can call setState() with the deep link before issuing the ticket.
    setTimeout(() => {
      if (this.frameWrapEl && !this.webviewEl && this._navSeq === 0) {
        this.loadWithTicket(this.currentUrl);
      }
    }, 30);
  }

  async onClose() {
    this._navSeq += 1;
    this.webviewEl = null;
    this.frameWrapEl = null;
    this.urlEl = null;
    this.statusEl = null;
    this.errorBarEl = null;
    this.errorTextEl = null;
  }

  showError(msg) {
    if (this.errorTextEl && msg) this.errorTextEl.textContent = msg;
    if (this.errorBarEl) this.errorBarEl.style.display = 'flex';
  }

  hideError() {
    if (this.errorBarEl) this.errorBarEl.style.display = 'none';
  }

  mountWebview(initialUrl) {
    if (!this.frameWrapEl) return null;
    this.frameWrapEl.empty();
    const wv = document.createElement('webview');
    wv.className = 'rw-wb-embed-webview';
    wv.setAttribute('partition', 'persist:'+brand.prefix+'-research-workspace');
    wv.setAttribute('webpreferences', 'contextIsolation=yes,nodeIntegration=no');
    wv.setAttribute('src', initialUrl);
    this.frameWrapEl.appendChild(wv);
    this.webviewEl = wv;
    wv._rwReady = false;

    wv.addEventListener('dom-ready', () => {
      wv._rwReady = true;
    });
    wv.addEventListener('did-start-loading', () => {
      if (this.statusEl) this.statusEl.textContent = '加载中…';
    });
    wv.addEventListener('did-stop-loading', () => {
      if (this.statusEl) this.statusEl.textContent = '已连接';
    });
    const syncUrl = (ev) => {
      if (ev && ev.url && safeWorkspaceUrl(ev.url, this.plugin.settings.researchWorkspaceUrl) === ev.url && !ev.url.includes('#ticket=') && ev.url !== 'about:blank') {
        this.currentUrl = safeWorkspaceUrl(ev.url, this.plugin.settings.researchWorkspaceUrl);
        if (this.urlEl) {
          this.urlEl.textContent = ev.url;
          this.urlEl.setAttr('title', ev.url);
        }
      }
    };
    wv.addEventListener('did-navigate', syncUrl);
    wv.addEventListener('did-navigate-in-page', syncUrl);
    wv.addEventListener('did-fail-load', (ev) => {
      if (!ev || ev.errorCode === -3 || !ev.isMainFrame) return;
      if (this.statusEl) this.statusEl.textContent = '未连接';
      this.showError(connector.failure);
    });
    return wv;
  }

  async loadWithTicket(targetUrl) {
    if (!this.frameWrapEl) return;
    if (!window.require) return;
    if (!connector.ready(this.plugin.settings) || !safeWorkspaceUrl(targetUrl, this.plugin.settings.researchWorkspaceUrl)) {
      this.showError(connector.prompt);
      return;
    }
    const seq = ++this._navSeq;
    this.hideError();
    if (this.statusEl) this.statusEl.textContent = '正在连接…';
    let issued = await connector.connect(safeWorkspaceUrl(targetUrl, this.plugin.settings.researchWorkspaceUrl), this.plugin.settings);
    if (seq !== this._navSeq || !this.frameWrapEl) return;
    if (!issued.ok && connector.restart && !isMacOs() && this.plugin.settings.allowWorkspaceRestart === true) {
      if (this.statusEl) this.statusEl.textContent = '正在重新连接…';
      const restarted = await connector.restart(this.plugin.settings);
      if (seq !== this._navSeq || !this.frameWrapEl) return;
      if (restarted.ok) {
        if (this.statusEl) this.statusEl.textContent = '重试登录中…';
        issued = await connector.connect(safeWorkspaceUrl(targetUrl, this.plugin.settings.researchWorkspaceUrl), this.plugin.settings);
        if (seq !== this._navSeq || !this.frameWrapEl) return;
      }
    }
    if (!issued.ok) {
      if (this.statusEl) this.statusEl.textContent = '票据失败';
      this.showError(issued.error || connector.failure);
      return;
    }
    if (this.statusEl) this.statusEl.textContent = '正在加载…';
    // Always mount fresh or loadURL once ready so the one-time ticket is never raced or dropped.
    if (this.webviewEl && this.webviewEl._rwReady && typeof this.webviewEl.loadURL === 'function') {
      try {
        await this.webviewEl.loadURL(issued.url);
        return;
      } catch {
        // Fall through to fresh mount
      }
    }
    this.mountWebview(issued.url);
  }

  async navigateTo(url, title) {
    const safeUrl = safeWorkspaceUrl(url, this.plugin.settings.researchWorkspaceUrl);
    this.currentUrl = safeUrl;
    if (title) this.viewTitle = String(title);
    if (this.urlEl) {
      this.urlEl.textContent = safeUrl;
      this.urlEl.setAttr('title', safeUrl);
    }
    this.hideError();
    this.leaf.updateHeader();
    if (this.frameWrapEl) {
      await this.loadWithTicket(safeUrl);
    }
  }

  render() {
    const container = this.containerEl.children[1];
    container.empty();
    container.addClass('rw-wb');
    container.addClass('rw-wb-embed-view');

    const toolbar = container.createDiv({ cls: 'rw-wb-embed-toolbar' });

    const navGroup = toolbar.createDiv({ cls: 'rw-wb-embed-group' });
    const makeNavBtn = (text, title, onClick) => {
      const btn = navGroup.createEl('button', {
        cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-soft',
        text,
        attr: { type: 'button', title },
      });
      btn.addEventListener('click', onClick);
      return btn;
    };

    makeNavBtn('←', '后退', () => {
      if (this.webviewEl && typeof this.webviewEl.canGoBack === 'function' && this.webviewEl.canGoBack()) {
        this.webviewEl.goBack();
      }
    });
    makeNavBtn('→', '前进', () => {
      if (this.webviewEl && typeof this.webviewEl.canGoForward === 'function' && this.webviewEl.canGoForward()) {
        this.webviewEl.goForward();
      }
    });
    makeNavBtn('↻', '刷新页面', () => {
      this.hideError();
      if (this.webviewEl && typeof this.webviewEl.reload === 'function') {
        this.webviewEl.reload();
      } else {
        this.loadWithTicket(this.currentUrl);
      }
    });
    makeNavBtn('⌂', '返回工程台首页', () => {
      this.navigateTo(
        buildWorkspaceUrl(this.plugin.settings.researchWorkspaceUrl, '', ''),
        'Research Workspace'
      );
    });

    this.urlEl = toolbar.createDiv({
      cls: 'rw-wb-embed-url',
      text: this.currentUrl,
      attr: { title: this.currentUrl },
    });

    this.statusEl = toolbar.createSpan({
      cls: 'rw-wb-embed-status',
      text: '就绪',
    });

    const rightGroup = toolbar.createDiv({ cls: 'rw-wb-embed-group' });
    const onMac = connector.windowsOnly && isMacOs();
    if (connector.launch) {
      const loginBtn = rightGroup.createEl('button', {
        cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-primary',
        text: '重新登录',
        attr: { type: 'button', title: onMac ? '仅限 Windows 本机使用' : '签发一次性票据并在内嵌页自动登录' },
      });
      if (onMac) {
        loginBtn.disabled = true;
      } else {
        loginBtn.addEventListener('click', () => this.loadWithTicket(this.currentUrl));
      }

      const wakeBtn = rightGroup.createEl('button', {
        cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-soft',
        text: '启动工程台',
        attr: { type: 'button', title: onMac ? '仅限 Windows 本机使用' : '运行本地启动器拉起服务' },
      });
      if (onMac) {
        wakeBtn.disabled = true;
      } else {
        wakeBtn.addEventListener('click', () =>
          connector.launch(this.plugin.settings.researchWorkspaceLauncher)
        );
      }
    }
    const extBtn = rightGroup.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-xs rw-wb-btn-amber',
      text: '外部浏览器 ↗',
      attr: { type: 'button', title: '在系统默认浏览器中打开当前页面（适合超宽并排对比）' },
    });
    extBtn.addEventListener('click', () => openExternalUrl(this.currentUrl));

    this.errorBarEl = container.createDiv({ cls: 'rw-wb-embed-error' });
    this.errorBarEl.style.display = 'none';
    this.errorTextEl = this.errorBarEl.createSpan({
      text: connector.failure,
    });

    this.frameWrapEl = container.createDiv({ cls: 'rw-wb-embed-frame-wrap' });
    if (!window.require) {
      const fallback = this.frameWrapEl.createDiv({ cls: 'rw-wb-empty' });
      fallback.createEl('p', { text: '当前环境不支持内嵌网页视图，请使用外部浏览器打开。' });
      const openBtn = fallback.createEl('button', {
        cls: 'rw-wb-btn rw-wb-btn-primary',
        text: '外部浏览器打开 ↗',
        attr: { type: 'button' },
      });
      openBtn.addEventListener('click', () => openExternalUrl(this.currentUrl));
    }
  }
}

module.exports = { safeWorkspaceUrl, RwWorkspaceEmbedView };
