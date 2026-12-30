'use strict';
const { Modal, Menu, Notice, TFile, TFolder, normalizePath } = require('obsidian');
const { resolvePaths } = require('../paths.cjs');
const brand = require('../brand.cjs');

const VIEW_TYPE_WORKBENCH = brand.prefix+'-research-workbench-view';
const VIEW_TYPE_LIT_GALLERY = brand.prefix+'-literature-gallery-view';
const VIEW_TYPE_WORKSPACE_EMBED = brand.prefix+'-workspace-embed-view';
const VIEW_TYPE_MANUSCRIPTS = brand.prefix+'-manuscript-library-view';
const HOME_LIT_LIMIT = 8;
const PAPER_STATUSES = ['写作中', '审稿中', '已发表', '合作/其他'];
const STAGES = ['文献调研', '方案设计', '实验进行', '数据分析', '论文写作'];
const ALL_STAGES = ['文献调研', '方案设计', '实验进行', '数据分析', '论文写作', '已完成', '已归档'];
const PROJECT_STATUSES = ['进行中', '暂停', '已归档'];
const EXP_STATUSES = ['进行中', '待复核', '已封存', '零结果'];
const MS_STAGES = ['构思', '初稿', '内审', '投稿', '返修', '已接收'];
const MD_STATUSES = ['草稿', '常用', '已弃用'];
const ADVISOR_TASK_STATUSES = ['待开始', '进行中', '待老师反馈', '已交付'];

// Scoped to the current Obsidian plugin instance. Preserve object identity for every imported view.
const PATHS = resolvePaths();
function applyFolders(raw) {
  const next = resolvePaths(raw);
  Object.assign(PATHS, next);
}
function noteLink(field,label) {
  return '[[' + PATHS[field].replace(/\.md$/i, '') + '|' + label + ']]';
}

/* ---------- Date & String Helpers ---------- */

function pad2(n) {
  return String(Math.floor(Math.max(0, n))).padStart(2, '0');
}

function formatYMD(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatHM(d = new Date()) {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatChineseDate(d = new Date()) {
  const weeks = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 · ${weeks[d.getDay()]}`;
}

function formatHMS(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${pad2(h)}:${pad2(m)}:${pad2(sec)}`;
}

function computeCountdown(isoStr) {
  if (!isoStr) return { days: '00', hours: '00', mins: '00', secs: '00', overdue: false, valid: false };
  const target = new Date(isoStr);
  if (Number.isNaN(target.getTime())) {
    return { days: '00', hours: '00', mins: '00', secs: '00', overdue: false, valid: false };
  }
  const diffMs = target.getTime() - Date.now();
  const overdue = diffMs < 0;
  const totalSec = Math.floor(Math.abs(diffMs) / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return {
    days: String(days).padStart(2, '0'),
    hours: pad2(hours),
    mins: pad2(mins),
    secs: pad2(secs),
    overdue,
    valid: true,
  };
}

function sanitizeName(str) {
  return String(str || '')
    .replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+$/, '')
    .trim().replace(/^\.+$/, '');
}

function sanitizeNoSpaces(str) {
  return sanitizeName(str).replace(/\s+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
}

function stripWikilink(val) {
  if (!val) return '';
  const s = String(val).trim();
  const m = s.match(/^\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/);
  return (m ? m[1] : s).trim();
}

function toStringArray(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map((x) => stripWikilink(x)).filter(Boolean);
  return [stripWikilink(val)].filter(Boolean);
}

function yamlQuote(str) {
  return JSON.stringify(String(str == null ? '' : str));
}

function genId(prefix) {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

/* ---------- Vault Helpers ---------- */

async function ensureFolder(vault, folderPath) {
  const norm = normalizePath(folderPath);
  if (!norm || norm === '.') return;
  const parts = norm.split('/').filter(Boolean);
  let cur = '';
  for (const part of parts) {
    cur = cur ? `${cur}/${part}` : part;
    const existing = vault.getAbstractFileByPath(cur);
    if (!existing) {
      await vault.createFolder(cur);
    } else if (!(existing instanceof TFolder)) {
      throw new Error(`路径已被文件占用：${cur}`);
    }
  }
}

class ConfirmTrashModal extends Modal {
  constructor(app, titleText, descText, onConfirm) {
    super(app);
    this.titleText = titleText;
    this.descText = descText;
    this.onConfirm = onConfirm;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('rw-wb-modal');
    contentEl.createEl('h2', { text: this.titleText });
    contentEl.createEl('p', { text: this.descText, cls: 'rw-wb-muted' });
    const footer = contentEl.createDiv({ cls: 'rw-wb-modal-footer' });
    const cancelBtn = footer.createEl('button', { cls: 'rw-wb-btn', text: '取消', attr: { type: 'button' } });
    cancelBtn.addEventListener('click', () => this.close());
    const okBtn = footer.createEl('button', {
      cls: 'rw-wb-btn rw-wb-btn-danger',
      text: '移到废纸篓',
      attr: { type: 'button' },
    });
    okBtn.addEventListener('click', async () => {
      await this.onConfirm();
      this.close();
    });
  }
}

function attachFileContextMenu(el, app, file, onAfterDelete) {
  if (!el || !file) return;
  el.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle('打开笔记')
        .setIcon('file-text')
        .onClick(() => app.workspace.getLeaf(false).openFile(file))
    );
    menu.addItem((item) =>
      item
        .setTitle('在文件列表中定位')
        .setIcon('folder-open')
        .onClick(() => {
          const explorer = app.workspace.getLeavesOfType('file-explorer')[0];
          if (explorer && explorer.view && typeof explorer.view.revealInFolder === 'function') {
            explorer.view.revealInFolder(file);
            app.workspace.revealLeaf(explorer);
          }
        })
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle('删除（移到废纸篓）')
        .setIcon('trash')
        .onClick(() => {
          new ConfirmTrashModal(
            app,
            '移到废纸篓',
            `确定要将「${file.basename}」（${file.path}）移到系统废纸篓吗？`,
            async () => {
              await app.vault.trash(file, true);
              new Notice(`已将「${file.basename}」移到废纸篓`);
              if (typeof onAfterDelete === 'function') await onAfterDelete();
            }
          ).open();
        })
    );
    menu.showAtMouseEvent(ev);
  });
}

async function openNoteByPath(app, pathStr, createIfMissing = false, content = '') {
  const norm = normalizePath(pathStr);
  let file = app.vault.getAbstractFileByPath(norm);
  if (!file && createIfMissing) {
    const slash = norm.lastIndexOf('/');
    if (slash > 0) await ensureFolder(app.vault, norm.slice(0, slash));
    file = await app.vault.create(norm, content);
  }
  if (file instanceof TFile) {
    const leaf = app.workspace.getLeaf(false);
    await leaf.openFile(file);
    return file;
  }
  new Notice(`未找到文件：${norm}`);
  return null;
}

function openExternalUrl(url) {
  if (!url) return;
  try {
    const electron = window.require ? window.require('electron') : null;
    if (electron && electron.shell && typeof electron.shell.openExternal === 'function') {
      electron.shell.openExternal(url);
      return;
    }
  } catch (err) {
    console.warn('Research Workbench shell.openExternal fallback:', err);
  }
  window.open(url, '_blank');
}

function isMacOs() {
  return typeof process !== 'undefined' && process.platform === 'darwin';
}

function buildWorkspaceUrl(baseUrl, projectId, view) {
  const input = String(baseUrl || '').trim();
  if (!input) return '';
  try {
    const url = new URL(input);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
    url.hash = projectId ? 'project_id='+encodeURIComponent(projectId)+'&view='+encodeURIComponent(view||'overview') : '';
    return url.toString();
  } catch { return ''; }
}

function extractSciQuestion(content) {
  if (!content) return '';
  const m = content.match(/##\s*科学问题\s*\r?\n+([^\r\n#]+)/);
  if (m && m[1]) {
    const line = m[1].trim();
    if (line && !line.startsWith('[[')) return line;
  }
  return '';
}

function extractLocalProjectUrl(content) {
  if (!content) return '';
  const m = content.match(/file:\/\/\/[a-zA-Z]:\/[^\s)\]>"]+/i);
  return m ? m[0] : '';
}

function parseTasksFromContent(file, content) {
  const tasks = [];
  const lines = content.split(/\r?\n/);
  let inFrontmatter = false;
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && line.trim() === '---') {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (line.trim() === '---') inFrontmatter = false;
      continue;
    }
    if (line.trim().startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^((?:>\s*)*\s*[-*+]\s+\[)([ xX])(\]\s+)(.*)$/);
    if (m) {
      const text = m[4].trim();
      if (!text) continue;
      tasks.push({
        file,
        lineNo: i,
        rawLine: line,
        completed: m[2].toLowerCase() === 'x',
        text,
      });
    }
  }
  return tasks;
}

// Follow an existing project note across folder preset changes. Never silently
// resolve a duplicated title or manufacture an unbound second project.
function projectLocation(app, name) {
  if (!name) throw new Error('请先选择课题');
  const files = app.vault.getMarkdownFiles().filter(f =>
    !f.path.startsWith(PATHS.systemDir + '/') && app.metadataCache.getFileCache(f)?.frontmatter?.type === 'project');
  const matches = files.filter(f => f.basename === name);
  if (matches.length !== 1) throw new Error(matches.length ? '存在同名课题，请先区分课题主页名称' : '未找到课题主页');
  const file = matches[0];
  const folder = file.parent?.path || '';
  if (!folder || folder === '/') return name;
  if (folder === PATHS.projectsDir || files.some(f => f !== file && f.parent?.path === folder)) {
    return normalizePath(folder + '/' + name);
  }
  return folder;
}

function getNextExpNumber(app, projectName) {
  const files = app.vault.getMarkdownFiles();
  let maxNum = 0;
  const folderPrefix = projectLocation(app, projectName);
  for (const f of files) {
    const fm = app.metadataCache.getFileCache(f)?.frontmatter || {};
    const isExpInProject =
      f.path.startsWith(`${folderPrefix}/`) &&
      (fm.type === 'experiment' || f.name.startsWith('EXP-'));
    const matchProjectFm =
      fm.type === 'experiment' && stripWikilink(fm.project) === projectName;
    if (isExpInProject || matchProjectFm) {
      const idSource = String(fm.exp_id || f.basename);
      const m = idSource.match(/EXP-(\d+)/i);
      if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
    }
  }
  return `EXP-${pad2(maxNum + 1)}`;
}

/* ---------- Modal Helpers ---------- */

function createLabeledField(parent, labelText, elType = 'input', attrs = {}) {
  const wrap = parent.createDiv({ cls: 'rw-wb-field' });
  wrap.createEl('label', { cls: 'rw-wb-label', text: labelText });
  const el = wrap.createEl(elType, { attr: attrs });
  return { wrap, el };
}

function addModalFooter(form, modal, saveLabel, onSave) {
  const foot = form.createDiv({ cls: 'rw-wb-modal-footer' });
  const cancelBtn = foot.createEl('button', {
    cls: 'rw-wb-btn rw-wb-btn-soft',
    text: '取消',
    attr: { type: 'button' },
  });
  cancelBtn.addEventListener('click', () => modal.close());

  const saveBtn = foot.createEl('button', {
    cls: 'rw-wb-btn rw-wb-btn-primary',
    text: saveLabel,
    attr: { type: 'submit' },
  });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    saveBtn.disabled = true;
    try {
      await onSave();
    } catch (err) {
      console.error(err);
      new Notice(`操作失败：${err.message || err}`);
    } finally {
      saveBtn.disabled = false;
    }
  });
}

function getProjectNames(app) {
  const names = [];
  for (const f of app.vault.getMarkdownFiles()) {
    const fm = app.metadataCache.getFileCache(f)?.frontmatter;
    if (!f.path.startsWith(PATHS.systemDir + '/') && fm && fm.type === 'project') {
      names.push(f.basename);
    }
  }
  names.sort((a, b) => a.localeCompare(b, 'zh-CN'));
  return names;
}

module.exports = { VIEW_TYPE_WORKBENCH, VIEW_TYPE_LIT_GALLERY, VIEW_TYPE_WORKSPACE_EMBED, VIEW_TYPE_MANUSCRIPTS, HOME_LIT_LIMIT, PAPER_STATUSES, STAGES, ALL_STAGES, PROJECT_STATUSES, EXP_STATUSES, MS_STAGES, MD_STATUSES, ADVISOR_TASK_STATUSES, PATHS, applyFolders, noteLink, pad2, formatYMD, formatHM, formatChineseDate, formatHMS, computeCountdown, sanitizeName, sanitizeNoSpaces, stripWikilink, toStringArray, yamlQuote, genId, ensureFolder, attachFileContextMenu, openNoteByPath, openExternalUrl, isMacOs, buildWorkspaceUrl, extractSciQuestion, extractLocalProjectUrl, parseTasksFromContent, getNextExpNumber, createLabeledField, addModalFooter, getProjectNames, projectLocation };
