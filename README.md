# agy-wallpaper-engine

将本机 **Wallpaper Engine** 壁纸库接入 **Antigravity** 的纯净 **Native Sidecar** 动态壁纸插件（仓库：[chuans13/agy-wallpaper-engine](https://github.com/chuans13/agy-wallpaper-engine)）。

- **部署形态（v0.2.0）**：零 `app.asar` 修改、零快捷方式修改、对模型零 Token 开销，通过 `sidecars/daemon/sidecar.json` 由 Antigravity 原生托管生命周期（开 AGY / 开插件自动启动，关 AGY / 关插件自动退出并无痕还原）。
- **核心能力**：内置 **WebWallGL 3.5.1** 实时渲染场景（含自定义属性持久化与重载后自动回放）、高清视频、沙箱 Web 壁纸（含属性握手与受控 `localStorage`）、4K `.tex` 原图与 GPU 抓帧多级降级链、双图层零闪烁切换、液态玻璃与文字清晰度增强（含字幕级 `stroke` 外描边与行内代码深色高对比度适配）、自动轮播与完整预设快照；已内置侧边栏吸顶分组栏滚动磨砂遮底、Markdown 表格表头对比度适配、对话区顶部渐隐清理与内置浏览器（Browser Hole）自动避让；源码仓库同时保留可选 MCP App 工作台源码（`server/` + `app/`）。

## 环境要求

- **Node.js**：`>= 22.12.0`
- **Wallpaper Engine**：本机安装（可选，也支持自定义目录与本地图片/视频导入）
- **ffmpeg**（可选）：仅用于将视频 / 录屏压制为 4–6 秒动态循环 WebP（静态烘焙零依赖）

## 安装、校验与部署

### 方式 A：从 Releases 直接下载（推荐，免构建）

1. 打开 [Releases](https://github.com/chuans13/agy-wallpaper-engine/releases) 下载最新版本的 `agy-wallpaper-engine-v*.zip`（可选用同目录 `SHA256SUMS.txt` 校验）；
2. 将压缩包内的 `agy-wallpaper-engine/` 目录解压到 `~/.gemini/config/plugins/`（确保路径为 `~/.gemini/config/plugins/agy-wallpaper-engine/plugin.json`）；
3. 在 Antigravity 插件页开启 **Wallpaper Engine** 即可（需本机 Node.js `>= 22.12.0`）。

### 方式 B：从源码校验并部署

在 Windows PowerShell 下（如 `.ps1` 受策略限制，请使用 `npm.cmd`）：

```powershell
git clone https://github.com/chuans13/agy-wallpaper-engine.git
cd agy-wallpaper-engine

# 1. 安装依赖（锁定 webwallgl 3.5.1）
npm.cmd install

# 2. 完整守卫校验（语法检查 + TypeScript 类型检查 + 构建 + 产物新鲜度 SHA-256 + 全部测试）
npm.cmd run verify

# 3. 部署纯净 Sidecar 插件到 ~/.gemini/config/plugins/agy-wallpaper-engine
npm.cmd run deploy
```

> 说明：`npm.cmd run build` 会生成 `dist/daemon.mjs`、`dist/remove.mjs`、`dist/start-bg.mjs`、`dist/live-watcher.mjs`、`dist/client-runtime.js`、`dist/server.mjs`、`dist/app.html`、`dist/webwallgl/` 与 `dist/manifest.json`（源与产物 SHA-256 清单）；`npm.cmd run deploy` 仅部署纯净 Sidecar 运行所需产物。

## 使用方式

### 1. 推荐：原生 Sidecar 插件（与 `obsidian-prism` 同款托管机制）

部署后的 `~/.gemini/config/plugins/agy-wallpaper-engine/` 是纯粹的 **Native Sidecar 插件**：
- 包含 `plugin.json`、`assets/logo.svg`、`sidecars/daemon/sidecar.json`、`sidecars/daemon/main.mjs` 与 `dist/`（**零 `mcp_config.json`、零 `themes/`、零 `app.asar` 或快捷方式修改、对模型零 Token 开销**）。
- 执行 `npm.cmd run deploy` 后，在 Antigravity 插件页打开 **Wallpaper Engine** 并开启开关：
  - **开 AGY / 开插件**：宿主原生自动拉起 `sidecars/daemon/main.mjs`；
  - **关 AGY / 关插件**：宿主原生自动停止并无痕还原界面。
- **无需 Windows 开机启动脚本或计划任务**。

### 2. 备用：手动独立命令行启动 / 卸载

```powershell
npm.cmd run live:bg      # 手动后台启动独立 daemon
npm.cmd run live:remove  # 一键卸载并还原 100% 原生界面
```

如需在没有开启插件的情况下使用 Windows 用户级监听，也保留了 `npm.cmd run live:autostart:on` / `status` / `off`；源码目录仍保留 MCP App 工作台（`npm.cmd run build` 生成 `dist/server.mjs` 与 `dist/app.html`），但 `deploy` 默认只部署纯净 Sidecar 插件包。

## 与 Obsidian Prism 共存

两者均采用 Antigravity Native Sidecar 托管、随机回环端口（`127.0.0.1:0`）与独立命名空间，底层进程与 CDP 多端附着互不冲突；**但不建议双开两套壁纸渲染引擎**（既抢 GPU/显存，也会触发高特异性 CSS 覆盖与悬浮控制栏重叠）。

推荐让 `obsidian-prism` 专职遥测、桌宠、Effort 滑块、顺滑光标等功能，由 `agy-wallpaper-engine` 专职动态壁纸与液态玻璃：

1. 在 `~/.gemini/config/plugins/obsidian-prism/config.json` 中设置：
   - `"features": { "wallpaper": false, ... }`（关闭 Prism 壁纸模块与 `WallpaperStudioServer`）
   - `"palette": "host"` 与 `"themeOverride": "auto"`（避免实色背景压住壁纸及亮/暗主题判断错配）
   - `"sidebarRestyle": false`（`"sidebar": "off"`）与 `"composerRestyle": false`（`"composer": "off"`）（释放侧边栏与输入框的半透明液态玻璃控制权）
   - 可选：将 `"hiddenDockTabs"` 加入 `"wallpaper"` 以隐藏 Prism Dock 中的壁纸页签
2. 在 `~/.gemini/config/obsidian-prism-wallpaper.json` 中保持 `"enabled": false`。

修改保存后，Prism 样式通常数秒内热重载生效；若此前已启动 `WallpaperStudioServer`，重启一次 Antigravity（或开关一次插件）即可不再启动。

## 数据与权限位置

| 路径 | 说明 |
| --- | --- |
| `~/.gemini/config/plugins/agy-wallpaper-engine/` | 纯净 Sidecar 插件部署目录（`plugin.json`、`assets/`、`sidecars/`、`dist/`） |
| `~/.gemini/config/plugin-data/agy-wallpaper-engine/settings.json` | 单一设置真源（自动维护 `.bak` 备份与文件锁 `.lock`） |
| `~/.gemini/config/plugin-data/agy-wallpaper-engine/daemon.json` | 运行中 Live daemon 元数据（含端口与随机控制令牌，退出自动删除） |
| `~/.gemini/config/plugin-data/agy-wallpaper-engine/baked-cache/` | 静态/动态烘焙缓存（启动时自动清理过期项，保护当前生效/收藏/轮播壁纸） |
| `~/.gemini/config/plugin-data/agy-wallpaper-engine/extracted/` | 从 `scene.pkg` 提取的内嵌 MP4 / TEX 原图降级缓存 |
| `~/.gemini/config/plugin-data/agy-wallpaper-engine/live-frames/` | 实时场景自动抓取的 GPU 封面缓存 |

## 已知限制

- **平台支持**：壁纸发现逻辑含 Windows/macOS/Linux 分支，但桌面壁纸回退与主要实测集中在 Windows 11。
- **P3 暂未实现**：Steam 工坊在线搜索/下载（DepotDownloader）、系统音频频谱与 Now Playing 暂未纳入本版本。
- **重装前备份**：原生主题文件写于插件部署目录 `themes/` 与 `assets/`；`npm.cmd run deploy` 会保留已有 `themes/we-live-*.json`，如手动删除插件目录请提前备份。
- **内置浏览器自动避让**：打开右侧或抽屉内置浏览器时，由于 Electron 原生 `WebContentsView` 采用底层穿洞渲染机制，`agy-wallpaper-engine` 会自动隐藏壁纸舞台并暂停渲染以保证网页正常显示；关闭浏览器后无需重载即时恢复。
- **安全模型**：媒体 URL `sessionToken`（只读载荷）与控制 API 请求头 `X-AGY-WE-Control`（32 字节随机令牌）严格分离，第三方 Web 壁纸与 `scene-live` 页面无法调用 `/api/*` 或 `/upload`。
