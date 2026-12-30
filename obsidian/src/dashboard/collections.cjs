'use strict';
const { TFile, normalizePath } = require('obsidian');
const { PATHS, toStringArray, openExternalUrl } = require('./base.cjs');

async function appendToSectionOrEnd(app, filePath, heading, lineText, prependInSection = false) {
  const norm = normalizePath(filePath);
  const file = app.vault.getAbstractFileByPath(norm);
  if (!(file instanceof TFile)) {
    throw new Error(`目标文件不存在：${norm}`);
  }
  await app.vault.process(file, (data) => {
    const lines = data.split(/\r?\n/);
    const idx = lines.findIndex((l) => l.trim() === heading.trim());
    if (idx === -1) {
      return `${data.trimEnd()}\n\n${heading}\n\n${lineText}\n`;
    }
    if (prependInSection) {
      let insertAt = idx + 1;
      while (insertAt < lines.length && lines[insertAt].trim() === '') insertAt++;
      // Replace lonely placeholder "-" line if present
      if (insertAt < lines.length && lines[insertAt].trim() === '-') {
        lines[insertAt] = lineText;
      } else {
        lines.splice(insertAt, 0, lineText);
      }
      return lines.join('\n');
    }
    if (heading.trim().startsWith('>')) {
      let endAt = idx + 1;
      while (endAt < lines.length && lines[endAt].trimStart().startsWith('>')) endAt++;
      lines.splice(endAt, 0, lineText);
      return lines.join('\n');
    }
    let endAt = idx + 1;
    while (endAt < lines.length && !lines[endAt].startsWith('## ')) endAt++;
    while (endAt > idx + 1 && lines[endAt - 1].trim() === '') endAt--;
    lines.splice(endAt, 0, lineText);
    return lines.join('\n');
  });
}

function extractLitTitle(content) {
  if (!content) return '';
  const m = content.match(/^-\s*\*\*题名\*\*：(.+)$/m);
  return m && m[1] ? m[1].trim() : '';
}

function extractVerifiedPdfUrl(content) {
  if (!content) return '';
  const m = content.match(/^-\s*\*\*核验 PDF\*\*：\[[^\]]+\]\((zotero:\/\/open-pdf\/[^\)]+)\)/m);
  return m && m[1] ? m[1].trim() : '';
}

function extractAnnotationCount(content) {
  if (!content) return 0;
  const m = content.match(/\*\*Zotero 原生 PDF 批注（(\d+)）\*\*/);
  return m && m[1] ? parseInt(m[1], 10) : 0;
}

async function collectLiteratureCards(app) {
  const files = app.vault.getMarkdownFiles();
  const cards = [];
  for (const file of files) {
    if (file.path.startsWith(PATHS.systemDir+'/')) continue;
    const fm = app.metadataCache.getFileCache(file)?.frontmatter || {};
    if (fm.type !== 'literature' && !file.path.startsWith(`${PATHS.litCardsDir}/`)) continue;
    const content = await app.vault.cachedRead(file);
    const rawTags = Array.isArray(fm.tags)
      ? fm.tags
      : typeof fm.tags === 'string'
      ? fm.tags.split(/[,\s]+/)
      : [];
    const tags = rawTags
      .map((t) => String(t).trim().replace(/^#/, ''))
      .filter((t) => t && t !== '文献');
    cards.push({
      file,
      name: file.basename,
      title: extractLitTitle(content),
      citekey: fm.citekey || '',
      doi: fm.doi || '',
      venue: fm.venue || '',
      evidenceLevel: fm.evidence_level || '题录摘要',
      aiDraft: Boolean(fm.ai_draft),
      zoteroKey: fm.zotero_key || '',
      year: fm.year ? String(fm.year) : '',
      projects: toStringArray(fm.projects),
      tags,
      topicTags: tags.filter((t) => t.startsWith('T/')),
      pdfUrl: extractVerifiedPdfUrl(content),
      annotationCount: extractAnnotationCount(content),
      mtime: file.stat.mtime,
    });
  }
  cards.sort((a, b) => {
    const ya = parseInt(a.year, 10) || 0;
    const yb = parseInt(b.year, 10) || 0;
    if (ya !== yb) return yb - ya;
    if (a.mtime !== b.mtime) return b.mtime - a.mtime;
    return a.name.localeCompare(b.name, 'en');
  });
  return cards;
}

function renderLitCardElement(parent, app, lit) {
  const lc = parent.createDiv({ cls: 'rw-wb-lit-card' });
  lc.createDiv({
    cls: 'rw-wb-lit-title',
    text: lit.name,
    attr: { title: lit.name },
  });

  if (lit.title) {
    lc.createDiv({ cls: 'rw-wb-lit-paper', text: lit.title });
  }
  const venueParts = [lit.venue, lit.year].filter(Boolean);
  if (venueParts.length) {
    lc.createDiv({ cls: 'rw-wb-lit-venue', text: venueParts.join(' · ') });
  }

  const badges = lc.createDiv({ cls: 'rw-wb-lit-meta' });
  const evCls =
    lit.evidenceLevel === '已核验'
      ? 'is-green'
      : lit.evidenceLevel === '已读全文'
      ? 'is-blue'
      : 'is-amber';
  badges.createSpan({ cls: `rw-wb-badge ${evCls}`, text: lit.evidenceLevel });
  if (lit.aiDraft) badges.createSpan({ cls: 'rw-wb-badge is-orange', text: 'AI草稿' });
  if (lit.zoteroKey) {
    const zBadge = badges.createSpan({
      cls: 'rw-wb-badge is-clickable',
      text: `${lit.zoteroKey} ↗`,
      attr: { title: '在 Zotero 中打开此条目' },
    });
    zBadge.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openExternalUrl(`zotero://select/library/items/${lit.zoteroKey}`);
    });
  }
  if (lit.pdfUrl) {
    const pdfBadge = badges.createSpan({
      cls: 'rw-wb-badge is-blue is-clickable',
      text: 'PDF ↗',
      attr: { title: '在 Zotero 中直接打开核验 PDF' },
    });
    pdfBadge.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openExternalUrl(lit.pdfUrl);
    });
  }
  if (lit.annotationCount > 0) {
    badges.createSpan({
      cls: 'rw-wb-badge is-green',
      text: `批注 ${lit.annotationCount}`,
      attr: { title: 'Zotero 原生 PDF 批注数' },
    });
  }

  if (lit.tags && lit.tags.length) {
    const tagRow = lc.createDiv({ cls: 'rw-wb-lit-tags' });
    const displayTags = lit.tags.slice(0, 4);
    for (const tg of displayTags) {
      tagRow.createSpan({ cls: 'rw-wb-lit-tag', text: tg });
    }
    if (lit.tags.length > displayTags.length) {
      tagRow.createSpan({
        cls: 'rw-wb-lit-tag is-more',
        text: `+${lit.tags.length - displayTags.length}`,
      });
    }
  }

  if (lit.projects.length) {
    lc.createDiv({
      cls: 'rw-wb-lit-proj',
      text: `课题：${lit.projects.join(' · ')}`,
    });
  }
  lc.addEventListener('click', () => app.workspace.getLeaf(false).openFile(lit.file));
  return lc;
}

function getProjectFilesMap(app) {
  const map = new Map();
  for (const f of app.vault.getMarkdownFiles()) {
    const fm = app.metadataCache.getFileCache(f)?.frontmatter;
    if (!f.path.startsWith(PATHS.systemDir + '/') && fm && fm.type === 'project') {
      map.set(f.basename, f);
    }
  }
  return map;
}

module.exports = { appendToSectionOrEnd, collectLiteratureCards, renderLitCardElement, getProjectFilesMap };
