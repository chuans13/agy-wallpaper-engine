# Changelog

本文件记录 `agy-wallpaper-engine` 的主要版本变更。

## [0.2.0] - 2027-01-02

### 新增
- 纯净 Native Sidecar 架构（`sidecars/daemon/sidecar.json`），零 `app.asar` 与快捷方式修改，零模型 Token 开销，随 Antigravity 与插件开关自动启停并无痕还原。
- 内置 WebWallGL 3.5.1 实时场景、高清视频、沙箱 Web 壁纸（属性握手与受控 `localStorage`）、4K `.tex` 原图与 GPU 抓帧多级降级链，以及双图层零闪烁切换。
- 右下角悬浮胶囊与液态玻璃控制台：支持构图焦点、整窗柔雾、侧栏区分、卡片玻璃模糊、定时轮播与完整预设快照（`schemaVersion: 1`）导入/导出。
- 文字清晰度增强（`off` / `halo` / `strong` / 字幕级 `stroke` 外描边）与会话内行内代码（`:not(pre) > code`）深色高对比度适配。
- GitHub Actions 自动发版工作流（`.github/workflows/release.yml`）：推送 `v*` 标签后自动校验、构建、打包纯净 Sidecar 插件 `.zip` 并发布 Release。

### 修复与宿主适配
- 侧边栏吸顶分组栏滚动磨砂遮底（通过 `data-agy-we-sb-scrolled` 在滚动后渐变遮底，不破坏虚拟列表 `position` / `top` 定位）。
- 内置浏览器（Browser Hole）自动避让：监听 `data-has-browser-hole` / `data-has-drawer-browser-hole`，打开内置浏览器时自动隐藏舞台并暂停渲染，关闭后即时恢复。
- Markdown 表格表头对比度适配与对话区顶部/底部白色渐隐层及接缝阴影清理。
- 修复 Scene 壁纸重启或切换后自定义属性未回放的问题（在 `inst.load()` 完成后按代际调用 `inst.setProperties()`，并在 `we:ready` 时兜底补发 `we:props`）。

### 文档
- 完善 `README.md` 与 `docs/ARCHITECTURE.md`，补充与 Obsidian Prism 共存配置指南、Browser Hole 避让、UI 适配、Scene 属性回放机制与 Releases 预打包安装方式。
