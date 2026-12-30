'use strict';
const { PluginSettingTab, Setting } = require('obsidian');
const { renderFolderSettings } = require('./folders.cjs');
const brand = require('../brand.cjs');
const connector = require('../connector.cjs');

/* ---------- Settings Tab ---------- */

class RwWorkbenchSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl('h2', { text: brand.title+'设置' });
    this.plugin.research.displaySettings(containerEl.createDiv({cls:'rwp-settings'}));
    renderFolderSettings(containerEl, this.plugin);
    new Setting(containerEl).setName('文献库优先显示的课题')
      .setDesc('填写课题主页名称，以逗号分隔。其他课题按名称排序。')
      .addText(t => t.setValue(Array.isArray(this.plugin.settings.preferredProjects) ? this.plugin.settings.preferredProjects.join('，') : '')
        .onChange(async value => {
          this.plugin.settings.preferredProjects = [...new Set(value.split(/[,，]/).map(s=>s.trim()).filter(Boolean))];
          await this.plugin.saveSettings();
        }));
    new Setting(containerEl).setName('科研工作台').setHeading();

    new Setting(containerEl)
      .setName('启动时自动打开科研工作台')
      .setDesc('打开 Obsidian 时自动激活交互式 Bento 科研工作台标签页。')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.openOnStartup).onChange(async (value) => {
          this.plugin.settings.openOnStartup = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName('学习计时器休息提醒（分钟）')
      .setDesc('每连续计时达到该分钟数时弹出休息提醒通知；填写 0 表示关闭。')
      .addText((text) =>
        text
          .setPlaceholder('45')
          .setValue(String(this.plugin.settings.restReminderMinutes ?? 45))
          .onChange(async (value) => {
            const num = parseInt(value, 10);
            this.plugin.settings.restReminderMinutes = Number.isFinite(num) && num >= 0 ? num : 0;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl).setName('可选集成').setHeading();
    new Setting(containerEl)
      .setName('Research Workspace 地址')
      .setDesc(connector.prompt)
      .addText((text) =>
        text
          .setPlaceholder('http://localhost:…')
          .setValue(String(this.plugin.settings.researchWorkspaceUrl || ''))
          .onChange(async (value) => {
            this.plugin.settings.researchWorkspaceUrl = value.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('在 Obsidian 内嵌标签页中打开 Research Workspace')
      .setDesc('开启后，点击工作台的「工程台」「工程台总览」「图件与附表」将在 Obsidian 新标签页内直接打开；关闭则使用系统外部浏览器。')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.openWorkspaceEmbedded !== false).onChange(async (value) => {
          this.plugin.settings.openWorkspaceEmbedded = value;
          await this.plugin.saveSettings();
        })
      );

    connector.configure.call(this, containerEl);
    new Setting(containerEl)
      .setName('小论文稿件库目录（Windows / Linux）')
      .setDesc('填写本机绝对路径。打开稿件库时会读取该目录和子目录，留空时关闭。与 macOS 设置独立保存。')
      .addText((text) =>
        text
          .setPlaceholder('')
          .setValue(String(this.plugin.settings.manuscriptLibraryDir || ''))
          .onChange(async (value) => {
            this.plugin.settings.manuscriptLibraryDir = value.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('小论文稿件库目录（macOS，可选）')
      .setDesc('请手动指定目录，支持 ~/ 开头。留空时不扫描。')
      .addText((text) =>
        text
          .setPlaceholder('~/Manuscripts')
          .setValue(String(this.plugin.settings.manuscriptLibraryDirMac || ''))
          .onChange(async (value) => {
            this.plugin.settings.manuscriptLibraryDirMac = value.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('快速入口')
      .setDesc('随时在当前窗口打开科研工作台视图。')
      .addButton((btn) =>
        btn
          .setButtonText('立即打开科研工作台')
          .setCta()
          .onClick(() => this.plugin.activateView())
      );
  }
}

module.exports = { RwWorkbenchSettingTab };
