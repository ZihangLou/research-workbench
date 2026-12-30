'use strict'
const { Setting, Notice } = require('obsidian')
const { DEFAULT_FOLDERS, normalizeFolders, resolvePaths } = require('../paths.cjs')
const { PATHS, applyFolders, VIEW_TYPE_LIT_GALLERY, VIEW_TYPE_WORKBENCH } = require('./base.cjs')

function renderFolderSettings(container, plugin) {
  const fields = [
    ['inboxDir', '收件与日志'], ['projectsDir', '课题项目'], ['litDir', '文献库'],
    ['methodsDir', '方法与数据'], ['systemDir', '系统与归档'],
    ['dailyTemplate', '日记模板（可选）'], ['heroBanner', '首页横幅（可选）'],
  ]
  const draft = plugin.folderError ? {...DEFAULT_FOLDERS} : normalizeFolders(plugin.settings.folders)
  const panel = container.createEl('details', {cls:'rw-folder-settings'})
  panel.createEl('summary', {text:'知识库目录与首页素材'})
  const warning = plugin.folderError && panel.createEl('p', {text:plugin.folderError+'。当前使用默认目录，保存后修复。'})
  if (warning) panel.open = true
  panel.createEl('p', {cls:'setting-item-description', text:'填写当前库内的相对路径。保存后只改变查找位置与后续新建位置，原文件和链接保持原样。已关联课题使用各自的笔记路径。'})
  const inputs = new Map()
  for (const [key, label] of fields) {
    new Setting(panel).setName(label).addText(t => {
      inputs.set(key,t)
      t.setPlaceholder(DEFAULT_FOLDERS[key] || '留空时跟随系统目录')
        .setValue(draft[key]).onChange(value => { draft[key] = value })
    })
  }
  new Setting(panel).addButton(b => b.setButtonText('填入默认值').onClick(() => {
    Object.assign(draft, DEFAULT_FOLDERS)
    for (const [key, t] of inputs) t.setValue(draft[key])
  })).addButton(b => b.setButtonText('保存目录').setCta().onClick(async () => {
    const before = plugin.settings.folders
    let next
    try {
      next = normalizeFolders(draft)
      const resolved = resolvePaths(next)
      if (!/\.md$/i.test(resolved.dailyTemplate)) throw Error('日记模板应为 Markdown 文件')
      if (!/\.(?:svg|png|jpe?g|webp|gif)$/i.test(resolved.heroBanner)) throw Error('请选择图片文件作为横幅')
      for (const [key,label] of fields) {
        const existing = plugin.app.vault.getAbstractFileByPath(resolved[key])
        if (existing && (key.endsWith('Dir') !== Array.isArray(existing.children))) throw Error(label+' 的文件类型不匹配')
      }
    } catch (error) { new Notice(error.message); return }
    b.setDisabled(true)
    try {
      const existing = before && !Array.isArray(before) && typeof before === 'object' ? before : {}
      plugin.settings.folders = {...existing, ...next}
      await plugin.saveSettings()
      applyFolders(next)
      plugin.folderError = ''
      if (warning) warning.remove()
    } catch (error) {
      plugin.settings.folders = before
      new Notice('目录设置未保存，请检查当前库的写入权限')
      return
    } finally { b.setDisabled(false) }
    for (const [key,t] of inputs) t.setValue(next[key])
    for (const leaf of plugin.app.workspace.getLeavesOfType(VIEW_TYPE_WORKBENCH)) {
      if (typeof leaf.view.render !== 'function') continue
      leaf.view.expandedFolders = new Set([PATHS.inboxDir, PATHS.projectsDir])
      await leaf.view.render()
    }
    for (const leaf of plugin.app.workspace.getLeavesOfType(VIEW_TYPE_LIT_GALLERY)) await leaf.view.renderFull?.()
    new Notice('已更新工作台目录，原文件未移动')
  }))
}
module.exports = { renderFolderSettings }
