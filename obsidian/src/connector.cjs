'use strict'
// No process launcher, login helper or implicit endpoint in this build.
module.exports = {
  prompt:'填入工程台的 HTTP 或 HTTPS 地址后启用，留空时关闭。',
  failure:'无法连接工程台，请检查地址和服务状态。',
  windowsOnly:false,
  ready: settings=>Boolean(settings.researchWorkspaceUrl),
  async connect(url) { return url ? {ok:true,url} : {ok:false} },
  configure() {}
}
