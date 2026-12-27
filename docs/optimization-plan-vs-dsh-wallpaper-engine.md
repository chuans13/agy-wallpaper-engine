# agy-wallpaper-engine 对比优化方案

> **对比对象**：当前项目 `agy-wallpaper-engine`（0.1.0） ↔ GitHub `elysia395/dsh-wallpaper-engine`（抓取时 main 分支 1.5.6，MIT 许可）
> **文档日期**：2026-12-26
> **性质**：只读对比分析 + 优化方案（尚未实施；未改动任何项目文件）
> **基线**：`npm test` 16/16 通过；`npm run typecheck` 通过；当前源码（app/server/injector/daemon/scripts/test）约 10,680 行

## 目录

1. [结论先行](#1-结论先行)
2. [对比总览](#2-对比总览)
3. [当前项目做得好的地方](#3-当前项目做得好的地方不动)
4. [差距与问题清单](#4-差距与问题清单按优先级带证据)
5. [分阶段执行计划与验收](#5-分阶段执行计划与验收)
6. [风险、代价与待验证项](#6-风险代价与待验证项)
7. [需要拍板的三件事](#7-需要拍板的三件事)
8. [附录：证据与命令](#8-附录证据与命令)

---

## 1. 结论先行

1. **两个项目同题不同宿主，不能直接“对齐/合并”。** 上游 `elysia395/dsh-wallpaper-engine` 是 **DSH（DeepSeek Harness）宿主内 Cordis 插件**：宿主半在 `lib/`，浏览器半由 `lib/client.js` 经 DSH 客户端加载器注入，另有 9 个可独立停用的子包（`packages/glass`、`packages/fonts`、`packages/composer-mascots`、`packages/fx` 等）。当前项目 `agy-wallpaper-engine` 是 **Antigravity 的 MCP App + 原生 Theme 插件**，后来又加了一套 **CDP 注入的 live 图层**（`daemon/`、`injector/`）。上游的字体集、吉祥物、FX、3D 视差、季节彩蛋、多包发布体系是 DSH 产品专属，搬不过来也不该搬。
2. **上游值得借的不是“功能数量”，而是它把同类难题踩完后的工程答案**：单一状态真源与设置 schema、媒体源与控制面隔离、首帧/卡死/失败记忆的可判定语义、省电遮挡、Web 壁纸 shim 与受控持久化、完整预设快照、守卫式验证。
3. **当前项目基线健康，但有 4 个 P0 级问题要先修**（其中两个是现场可复现的正确性/安全问题）：
   - **P0-1**：MCP Server 与 daemon 两个进程各自整包写 `settings.json`，且存在两套互不知情的轮播 → 丢更新、状态互相覆盖。
   - **P0-2**：控制 API 与壁纸载荷**同源同 URL token**，且全局 `Access-Control-Allow-Origin: *` → 第三方 Web 壁纸 / 场景页脚本能读到 sessionToken 并调用 `/api/*`（select / live / teardown…）。
   - **P0-3**：部署目录的 `dist/server.mjs`（12:23 构建）**已过期**（多个 server 模块 18:48 才改过），且 `deploy.mjs` 不部署 `daemon/`、`injector/` → live 层只能从源码目录跑。
   - **P0-4**：设置没有 schema / 校验 / 备份，缓存只增不减。
4. **建议顺序**：**P0（正确性 / 安全 / 发布一致性，约 1–2 天）→ P1（工程化 / 文档 / 测试，1–2 天）→ P2（对齐上游体验，2–4 天）→ P3（工坊下载等大功能按需立项）**。
5. **开工前先拍板路线。** 早期实施方案 `agy-wallpaper-engine-实施方案.md` 写的是「**100% 官方合规、零 CDP 注入、零 app.asar 修改**」，核心形态为「MCP App 工作台 + 原生 Theme」；但代码里的 `daemon/` + `injector/` 是 CDP 注入路线，且实测正在运行（`daemon.json` 19:47 更新，`settings.live.enabled=true`）。两条路线是并存、主次分明还是收敛，决定后续一半工作的范围。**我推荐 A：官方 Theme 为主链路，CDP live 层保留为可选增强（手动启动、默认不自启）。**

---

## 2. 对比总览

| 维度 | 当前 `agy-wallpaper-engine`（0.1.0） | 上游 `dsh-wallpaper-engine`（1.5.6） | 判断 |
|---|---|---|---|
| 宿主与形态 | Antigravity 插件：MCP App 工作台 + 写原生 Theme JSON；另有 CDP daemon 注入 live 层并改宿主 CSS | DSH Cordis 插件：宿主半 `lib/index.js` + 浏览器半 `lib/client.js` + 9 个子包；不注册任何 agent 工具 | 形态不同，只借设计 |
| 规模 | 约 10,680 行源码；`server/` 8 个模块、`app/src/` 7 个文件、`injector/` 4 个、`daemon/` 2 个；6 个测试文件（16 用例） | GitHub tree 1,010 项（文件 blobs 893 个）：`packages/` 312、`test/` 211、`src/` 113、`lib/` 83、`docs/` 55（含 19 篇 ADR）；`run-guards.mjs` 分 verify / smoke / all 三档 | 上游是大工程，不按体量追 |
| 运行依赖 | 无 `engines`；`webwallgl ^3.5.0`（实装 3.5.0） | Node `>=22.12.0`；DSH 0.1–0.4；`webwallgl` 锁 3.5.1 | 当前可小幅收口并升级 3.5.1 |
| 对模型 Token 开销 | 1 个可见入口工具 `open_wallpaper_studio`，其余 `visibility:['app']` | 完全不注册工具、不注入提示文本 | Antigravity 契约下当前做法合理 |
| 壁纸发现 | Steam 注册表 / `libraryfolders.vdf` / default & myprojects / 自定义目录 / 本地上传；桌面同步 Windows 优先 | 同级能力 + WSL `/mnt` + 安装根标记文件；三平台原生 | 上游更全，当前够用 |
| Scene 实时渲染 | WebWallGL 3.5.0，MCP 舞台（`WebWallStage.tsx`）与 live iframe（`scene-live-assets.mjs`）两条路径；首帧亮度门禁 | WebWallGL 3.5.1 + 渲染适配层；首帧预算按包大小现算、载荷进度账本、隐藏实例不拉载荷、stall 心跳自愈 | 能力都有，**健壮性差距明显** |
| 降级链 | live → 内嵌 MP4 → 内嵌 TEX 高清图 → 预览图；逐场景失败记忆只认 GPU 类错误串 | live → 作者内嵌 MP4 → 实时抓帧缓存 → 自定义画面 → 明确留空；软失败自动重试 vs 持久失败记忆 | 当前有骨架，语义可对齐 |
| Web 壁纸 | studio 用 `sandbox="allow-scripts"` + 自写简化 shim；**live 模式只挂 iframe，不传属性、不持久化** | 完整 WE shim（取自 webwallgl 包）+ 属性 seed + `web-storage` 受控持久化 + rAF 跳帧限速 + crossorigin 规则 | live 模式有功能缺口 |
| 静态烘焙 / Theme | Canvas 烘焙 WebP/JPEG（≤3.8 MiB）+ 深浅双主题 JSON + WCAG AA + 原子写 + 旧图清理 | 无 Theme 写入（「主题随壁纸」已下线） | **当前独有优势，保留** |
| 动态转码 | ffmpeg → animated WebP，6 档阶梯 ≤3.8 MiB；`transcodeStaticWebp` 是死代码 | 44KB 转码模块 + 帧率上限 / 探测 / 取消等 | 够用，可借任务管理 |
| 轮播 | MCP 进程 `RotationManager`（改主题）与 daemon 的 `rotationTimer`（只改 live token）**两套并存、各写各的** | 单一宿主侧轮播 | **P0 必须合并** |
| 外观 / 玻璃 | live 层注入 `HOST_CSS`（veil / sidebar / card / glassBlur / responseGlass / textClarity / textContrast / focalY）+ 3 个快捷预设；Theme 用 `#rrggbbaa` 表面色 | 完整玻璃子包 + 预设 + 逐面回退 + 字体集 + 吉祥物 + FX + 3D 视差 + 季节 | 上游是皮肤平台，AGY 只借「预设快照 / 逐面回退」思想 |
| 工坊下载 | 无（只扫本机） | 工坊搜索 + DepotDownloader + 扫码登录 + 下载任务表 + 删除自管校验 | P3 可选大项 |
| 音频 / Now Playing | 只有壁纸 `volume` | 系统音频频谱（交互模式）+ Now Playing | AGY 端 ROI 低，暂不搬 |
| 省电 / 遮挡 | `pauseOnHidden` / `pauseOnBlur` + 2.5s 复核；**`live.enabled=false` 只是 `display:none`，不暂停** | 遮挡 / 最小化 / 电池三档 + 低频复核补焦点事件 + 降帧 | P2 借鉴 |
| 预设 | 导出 `appearance + rotation`，导入**只吃 `appearance`** | 完整快照（ADR-0011），带 schema / 版本 | 修 bug + 升级 |
| 设置 / 存储 | 内存整包写回（无锁、无 schema、无备份）；损坏直接回默认 | `lib/settings-schema.js`（约 206KB）单一真源 + 宿主内核单进程 | 借「schema 单一真源」 |
| 测试 / 文档 | 16 个 node:test、6 个文件；无 lint；无 README / LICENSE / .gitignore / `.github` | 211 个测试文件 + 守卫清单 + 产物逐字节校验；中英 README / HOW-IT-WORKS / TROUBLESHOOTING / UPGRADING / CHANGELOG + 19 ADR + 生成索引 | 借「守卫 / 产物同步 / 文档分层」纪律，不搬 200 个脚本 |
| 平台 | Windows 优先（桌面回退 win32-only，发现逻辑有 darwin/linux 分支） | Windows / macOS / Linux 同一份源码 | 当前不是跨平台承诺 |

---

## 3. 当前项目做得好的地方（不动）

- **路径围栏扎实**：`server/inventory.mjs:437-466` 的 `resolveSafePath`（realpath + 前缀比较 + standalone 文件精确比对）与 `server/media-origin.mjs` 的 `safeResolveUnderRoot` 都做了真实目录约束。
- **媒体源基础对**：`server/media-origin.mjs:54-60, 155-226, 238-247` —— `127.0.0.1:0` 随机端口、32 字节随机 token、Host 头防 DNS 重绑定、ETag/304、Range/206、上传 TTL 与大小上限。
- **Theme writer 是真正的差异化优势**：`server/theme-writer.mjs:207-397, 432-509` —— 深浅成对主题、WCAG AA 对比度校验与自动调色、原子写、按内容 hash 命名并清理旧图。上游已经不再写主题。
- **舞台侧门禁与烘焙**：`app/src/WebWallStage.tsx:259-278` 黑屏/低对比度亮度门禁与重试；`app/src/baker.ts:166-236` Canvas 零依赖静态烘焙 + 降质阶梯；`server/transcoder.mjs:156-198` ffmpeg 6 档压缩阶梯。
- **live 层的工程细节**：`injector/client-runtime.js:452-522` 双图层零闪烁切换；`:856-880` `ev.source` 严格匹配的 postMessage 校验；`:1650-1680` `window.__agyWeTeardown` 一键还原。

---

## 4. 差距与问题清单（按优先级，带证据）

### P0（正确性 / 安全 / 发布一致性——建议先修）

#### P0-1 两个进程同时写 `settings.json`，且有两套轮播，互相当作“整包覆盖”

**证据**

- `server/index.mjs:81` 的 MCP Server 进程 `new PluginStore(dataDir)`；`daemon/index.mjs:72` 的 daemon 进程也 `new PluginStore(dataDir)`。
- `server/store.mjs:117-118` 构造时只 `load()` 一次；`save()`（`server/store.mjs:140-155`）把 patch 合进**本进程内存里的整份 settings** 后 `atomicWriteJson` 整包写回。
- daemon 的写入口：`daemon/index.mjs:172-286`（`/api/select`、`/api/live`、`/api/favorite`、`/api/sync-desktop`、`/api/scene-failure`、`/api/rotation`）；MCP Server 的写入口：`server/index.mjs:280-303`（`save_settings`）、`save_wallpaper_props`、`save_custom_cover`、`import_local_wallpaper`、`apply_baked_wallpaper`、`bake_video_wallpaper`、`manage_rotation` 等。
- 现场：`~/.gemini/config/plugin-data/agy-wallpaper-engine/` 同时存在 `daemon.json`（运行中）与 `settings.json`；`settings.json` 19:40 被更新过，`live.enabled=true`。
- 轮播：`server/rotation.mjs:14-23, 92-120`（MCP 进程内定时器，写 `activeWallpaper` 与主题文件） vs `daemon/index.mjs:86-115`（`rotateLiveNext`，只写 `live.activeToken` 与 `rotation.currentIndex`）。

**后果**：任一方稍后用自己内存里的旧 `settings` 保存（拖动一下 live 抽屉滑块、点一次收藏、或在 Studio 保存外观）都会**抹掉另一进程之后写入的字段**；两套轮播各用旧 `currentIndex` 推进：Studio 轮播只换主题不换 live 层，daemon 轮播只换 live 层不换主题。

**方案（两步）**

1. `PluginStore.save()` 改为「文件锁 + 写前 reload + 深合并（只合并传入的 section/字段）+ 原子写」，`get()` 前按 mtime 判断是否 reload；或更彻底：daemon 作为唯一写者，MCP Server 通过本地控制 API 读写。前者改动小、可先落地。
2. 轮播只保留一个调度器（推荐放常驻的 daemon）；MCP 的 `manage_rotation` 在 daemon 可达时代理给它，daemon 不可达时才由 MCP 接管；轮播步进同时更新 `live.activeToken`，目标有 baked cache 时顺带刷新主题。

**验收**：新增测试——两个 `PluginStore` 实例交替写不同字段 100 轮无丢更新；`next` 后 `live.activeToken`、`activeWallpaper.token`、`rotation.currentIndex` 指向同一张；`npm test` 全绿。

#### P0-2 控制 API 和壁纸载荷同一个 origin、同一个 URL token，且全局 CORS `*`

**证据**

- `server/media-origin.mjs:250-303`：同一个 loopback 服务、同一个 `/<sessionToken>/` 前缀下既提供 `/api/*` 控制 API（`:279-287`）、`/upload`（`:290-327`），又提供所有壁纸载荷页面；`apiHandler` 不校验 `Content-Type`。
- `daemon/index.mjs:315-316` 把包含 token 的 `apiBase` 嵌入注入脚本；`injector/client-runtime.js:842` 场景 iframe 的 URL = `API_BASE + '/scene-live/index.html?...'`；`:784` Web 壁纸 iframe 的 URL = `API_BASE + '/web-files/<itemToken>/<entry>'`。**两者的 `location.pathname` 第一段就是 sessionToken**。
- `server/media-origin.mjs:54-60, 251`：所有响应（含 `/api/*` 与 `/upload`）带 `Access-Control-Allow-Origin: *`；`OPTIONS` 直接 204。
- Web 壁纸 iframe 是 `sandbox="allow-scripts"`（不透明源，`injector/client-runtime.js:781`），但作者脚本仍可 `location.href` 读出 token，再用普通 `fetch('/<sid>/api/teardown', {method:'POST', body:'{}'})`（`text/plain` 简单请求，无需预检）调控制 API；`GET /api/state` 的响应因 `CORS *` 也可读。场景 live iframe 更直接——它与 API 同源、无 sandbox，页面里任何脚本（含经过 WebWallGL 沙箱的 SceneScript，具体边界取决于 webwallgl 与 `scriptTrust`，当前默认 `'trusted'`，`server/store.mjs:47`）都能访问 `/api/*`。
- 上游对此有明确取舍：`docs/adr/0005-media-loopback-origin.md` D7 —— **媒体源只为载荷服务，跨源许可要窄**，控制面不放在媒体源上。

**后果**：任意第三方 Web 壁纸（不可信 HTML）在 live 模式下可以切壁纸、改设置、读状态（含桌面壁纸路径）、甚至 `POST /api/teardown` 把注入层拆掉。

**方案**

- 控制凭据从 URL 挪到请求头（如 `X-AGY-WE-Control: <随机 32B>`），只注入 Antigravity 页面的 `client-runtime` 与 MCP App 的 bootstrap payload；**绝不出现在 scene-live / web-files 的 URL 或页面里**。
- `/api/*` 与 `/upload` 强制校验该头，缺失即 403；媒体 GET 路由继续用 URL 里的只读 token。
- 进阶（更贴近上游 ADR-0005）：控制 API 另开一个 loopback 端口，媒体源只发载荷；`OPTIONS` 的 `Allow-Headers` 缩到最小。
- 顺带评估 `scriptTrust` 默认值是否改为 `'isolated'`（需回归几个真实场景）。

**验收**：新测试——持媒体 token 但无控制头访问 `/api/state` → 403；scene-live 页面源码与 URL 不含控制凭据；`/upload` 无控制头被拒；原有 Range/ETag/上传测试不变。

#### P0-3 部署的 `dist/server.mjs` 已经过期，且 `deploy.mjs` 不部署 live 层

**证据**

- `dist/server.mjs` 构建时间 **12:23**；而 `server/media-origin.mjs`、`server/store.mjs`、`server/mp4-extract.mjs`、`server/scene-live-assets.mjs` 以及 `injector/*`、`daemon/*`、`scripts/start-bg.mjs` 的 mtime 在 **17:47–18:48**（`find server injector daemon app/src scripts -type f -newer dist/server.mjs` 命中 11 个文件）。
- 部署目录 `~/.gemini/config/plugins/agy-wallpaper-engine/dist` 也是 12:23 → **Antigravity 现在启动的 MCP Server 是旧逻辑**，与从源码目录跑的 daemon（新逻辑）混用同一份数据。
- `scripts/build.mjs:26-40` 只打包 `server/index.mjs → dist/server.mjs`，没有 daemon 的产物；`scripts/deploy.mjs:28-54` 只拷 `plugin.json`、`mcp_config.json`、`assets/logo.svg`、`dist/server.mjs`、`dist/app.html`、`dist/webwallgl/`，不含 `daemon/`、`injector/`、`server/`（而 daemon 依赖 `../server/*.mjs` 与 `../injector/*.mjs`）→ **live 层只能从源码目录跑，部署包不完整**。`dist/app.html` 未过期（app 源码没有比它新的）。

**方案**

- 立刻 `npm run build && npm run deploy` 恢复一致（做完 P0 修改后一起做）。
- `build.mjs` 增加 daemon 的独立 bundle（`dist/daemon.mjs`，由 esbuild 打掉 server/injector 依赖）；`deploy.mjs` 部署它，并让 `live:bg` / `live:remove` 可在部署目录运行。
- 新增 `npm run verify` = `typecheck` + `test` + `build` + 产物新鲜度校验（例如 build 输出记录源 hash 到 `dist/manifest.json` 并比对），防止再次出现“改了源码忘了重建”。

**验收**：`npm run verify` 通过；部署目录的 `dist/server.mjs` 与源码一致；从部署目录可拉起 daemon 并跑通现有 `test/injector.test.mjs` 的 daemon 端到端用例。

#### P0-4 设置没有 schema/校验/备份，缓存只增不减

**证据**：`server/store.mjs:75-101` 的 `mergeDefaults` 对 `appearance`、`live` 直接裸 spread（类型、范围、键名都不校验）；`load()` 解析失败直接回落默认（`server/store.mjs:127-133`），没有备份；`propOverrides`、`customCovers`、`imports` 无体量上限；`baked-cache/`、`extracted/`、`tmp/` 没有清理策略（`server/store.mjs:231-261`、`server/mp4-extract.mjs:107-109`）。`apply_baked_wallpaper` 的 base64 先解码再查 4MiB（`server/index.mjs:382-404`）。

**方案**：新建 `server/settings-schema.js`（每个字段的默认值 / 类型 / 范围 / 是否可导入预设），store 校验、MCP 的 zod 输入校验、UI 文案都以它为单一真源；`save()` 前保留 `.bak`，校验失败拒写；启动时清理过期 `baked-cache`、`extracted`、`tmp`；给 `propOverrides` 加键数与值长上限；base64 先估算再解码。

**验收**：单测覆盖非法类型/超范围、损坏文件从 `.bak` 恢复、超限 props 被拒、清理不动当前生效资源。

### P1（工程化与发布）

1. **文档与仓库卫生缺失**：没有 `README.md`、`LICENSE`、`.gitignore`、`.github`、没有 `.git`；`package.json` 没有 `engines`，`webwallgl` 用 `^3.5.0`（实装 3.5.0，上游已经 3.5.1）。
   - 最小集：README（构建 / 部署 / 启用 / 卸载 / 数据与权限位置 / 可选 live 层怎么起停 / 已知限制）、一页 `docs/ARCHITECTURE.md`（两条链路、数据流、状态真源表）、`.gitignore`（`node_modules/`、`dist/`、生成的 hash 资产）、`engines.node >= 22.12.0`、锁定 `webwallgl 3.5.1`；若对外发布再补 LICENSE（上游 MIT，如引用其代码/文档需保留版权声明）。
   - 顺手清理死代码：`transcodeStaticWebp`（`server/transcoder.mjs:207-238`）全仓无引用。
2. **测试缺口**：现有 6 个测试文件（`discovery`、`injector`、`mcp-server`、`media-origin`、`mp4-extract`、`theme-writer`）均通过，但 `test/injector.test.mjs:13-38` 对客户端运行时只做了**语法与字符串存在性**断言。缺：`store`（并发、损坏恢复、schema）、统一后的轮播、daemon 鉴权 / CORS、Web 壁纸属性握手、client-runtime 行为（挂载 → 降级 → teardown，可用最小 stub DOM 或 jsdom）、转码（无 ffmpeg 时跳过）、构建产物同步。
   - 借上游的「守卫」纪律：`npm run verify`（硬档）+ 可选 `npm run smoke`（真实浏览器 / 宿主手动验收入口），不搬它 211 个脚本。
3. **lint**：目前没有；至少对所有 `.mjs` 跑 `node --check`，或加 flat ESLint。

### P2（对齐上游“体验与健壮性”的成熟做法，逐项可做）

1. **Web 壁纸 live 模式补全**：`injector/client-runtime.js:775-792` 只创建 sandbox iframe，从未发送 `STATE.propsSchema` / `propOverrides`（MCP 舞台版才有，`app/src/WebSandboxStage.tsx:49-61`），消息监听也只认 `__agyWeScene`（`:857-880`），shim 却在等 `we:properties` / `we:general`（`server/media-origin.mjs:110-137`）→ live 模式下 Web 壁纸属性不生效；`allow-scripts` 无同源身份导致 `localStorage` 不可用，壁纸自存状态每次重置。参考上游 `docs/HOW-IT-WORKS.md`「网页壁纸」节、`lib/shim-seed.js`、`lib/web-storage-shim.js`（受控持久化通道）。
2. **省电与遮挡**：`live.enabled=false` 或页面不可见时只切了 `display`（`injector/client-runtime.js:390-401`），图层的 WebGL / 视频未必停；补真正的 pause / 销毁、电池策略降帧（`navigator.getBattery` 可做）、失焦 / 最小化；保留现有 2.5s 复核（`:908-928`）。
3. **首帧与卡死语义**：`injector/client-runtime.js:849-853` 写死 32s 首帧超时；`we:stats` 只用来显示 FPS（`:876-879`），没有心跳 / 无帧判定与自动 `resume`；失败记忆只记录正则命中的 GPU 错误串（`:524-528`）。参考上游 `src/live-layer/watch.js`：按 `scene.pkg` 大小现算首帧预算、载荷进度账本、区分会话软失败（自动重试、有上限）与持久失败记忆、stall 自愈一次。
4. **自动实时抓帧**：现在只能手动“抓取当前帧去烘焙”或上传自定义封面。可对标上游的 `<key>_gpu.png` 抓帧缓存：首帧过亮度门禁后自动把 canvas 帧存为该壁纸的预览 / 封面（可开关），加“重新截取 / 清除”入口；同时补上降级链的 ③“实时抓帧”。
5. **预设快照**：`app/src/App.tsx:247-273` 导出的是 `{appearance, rotation}`，导入时只合并 `appearance`，`rotation` 被丢弃且无版本号 / 校验；升级为 `{schemaVersion, appearance, live, rotation}` 完整快照（排除机器相关项），校验后合并 —— 对应上游 ADR-0011。

### P3（可选大项，按需立项）

- **工坊搜索/下载**（上游 `lib/workshop.js` + `lib/depotdl.js` + `lib/download-manager.js` + `lib/download-manager-qr.js`）：需要 DepotDownloader 外部二进制、Steam 扫码登录、下载任务表、删除自管三重校验。3–5 天+ 且涉及账号与第三方工具，建议单独立项，不塞进本轮。
- **系统音频频谱 / Now Playing**：上游做了平台适配，Antigravity 端需要系统回环采集，投入产出低，暂缓。
- **明确不搬**：Cordis 宿主 API、9 个子包拆分、字体集 / 吉祥物 / FX / 3D 视差 / 季节彩蛋、200+ 守卫脚本、多包发布流水线。

---

## 5. 分阶段执行计划与验收

| 阶段 | 内容 | 粗估 | 验收 |
|---|---|---|---|
| **P0**（先做） | P0-1 单写者 store + 合并轮播；P0-2 控制凭据移出 URL / 校验请求头 / 收紧 CORS；P0-3 重建 dist + daemon 打包 + 部署完整 + verify 脚本；P0-4 settings schema + 备份 + 缓存清理 | 1–2 天 | 新增并发 / 鉴权 / schema 测试全绿；`npm test` + `typecheck` + `verify` 通过；部署目录与源码一致；从部署目录能起停 daemon |
| **P1** | README / ARCHITECTURE / .gitignore / LICENSE、`engines` + webwallgl 3.5.1、删死代码；补 store / rotation / daemon 鉴权 / web 握手 / client-runtime 行为测试、转码测试（无 ffmpeg 跳过）；`node --check` / ESLint | 1–2 天 | 文档齐全可照做；新增测试覆盖本次所有 P0 改动；`npm run verify` 一条命令全过 |
| **P2** | ① Web 壁纸 live 属性握手 + 完整 shim + 可选 web-storage；② 隐藏 / 关闭 / 电池真暂停与降帧；③ 首帧预算 / 心跳 / 软失败重试；④ 自动实时抓帧回填；⑤ 预设完整快照 | 2–4 天 | 每个子项各自有单测 / 浏览器场景证据；至少抽测 5 个真实 scene + 2 个 Web 壁纸回归 |
| **P3**（可选） | 工坊搜索与下载 | 3–5 天+ | 单独立项，另行方案 |

**执行顺序建议**：先拍板路线 → P0-3 先重建一次消除“旧 dist 运行时”的现状 → P0-1、P0-2（改动小、收益最大，且 P0-2 影响安全）→ P0-4 → P1 → P2。每完成一个 P0 就补对应测试，不留“以后再测”。

---

## 6. 风险、代价与待验证项

1. **Antigravity 主题发现是否强制主题文件在插件目录**：`server/theme-writer.mjs:449-452` 把 `assets/` 与 `themes/` 写进部署目录（`pluginRoot`）。若宿主只认插件目录，则保留该写法并在 README 写明“重装插件前备份 themes/assets”，deploy 也应保留；若可放数据目录则迁走。**待实测**：应用一次 → 重启 Antigravity → 重新部署，看主题是否还在。
2. **`mcp_config.json` 的 `${PLUGIN_DATA}` 实际解析值**是否等于 daemon 的默认 `~/.gemini/config/plugin-data/agy-wallpaper-engine`。实测该目录里已有 daemon 的 `settings.json` 与 `daemon.json`；如果 MCP Server 的 `${PLUGIN_DATA}` 指向别处，双写问题会变成“两份数据各走各的”，更隐蔽。**待确认**：启一次 Studio 看写到了哪里。
3. **Antigravity 是否提供插件后台进程 / 自启钩子**：决定 daemon 是靠 `scripts/start-bg.mjs` 手动起，还是能随宿主启动。若只能手动，就把 live 层明确定位为“可选增强”。
4. **控制凭据改 header 后的跨源行为**：Antigravity 页面的 origin 可能是 `http://127.0.0.1:<port>`、`app://` 或 `file://`，MCP App 是沙箱 iframe（`Origin: null`）。改动后需要实测预检 `OPTIONS` 与 `Access-Control-Allow-Headers`，必要时按调用方给白名单。
5. **`scriptTrust` 默认值 / 完整 WE shim 的兼容性**：改默认可能让少数依赖脚本的场景表现不同，需要抽测真实壁纸。
6. **CDP 路线的固有脆弱性**：live 层依赖 `.agy-shell`、`[data-testid="sidebar-split"]` 等宿主 DOM（`injector/client-runtime.js:73-284`、`injector/host-probe.mjs:1-18`），Antigravity 一升级就可能错位；同时调试端口本身是本机同用户进程可访问的面。这是选用 live 层的代价，所有增强都应保持“可停用、可一键卸载、失败不破坏原生外观”。
7. **上游许可**：MIT。如果只是借鉴设计、自己重写，无额外义务；若直接复制其代码 / 文档片段，需保留版权与许可声明。

---

## 7. 需要拍板的三件事

1. **路线**（推荐 **A**）：
   - **A（推荐）**：官方「MCP App + 原生 Theme 烘焙」为默认主链路；CDP live 层定位为**可选增强**（手动 `npm run live:bg` 启动、不注册自启、README 明确风险）。与现有实施方案的“零注入”承诺一致，最稳。
   - **B**：双轨都作为正式能力长期保留，为 live 层补隔离、部署、自启与兼容回归，接受宿主 DOM 改版风险。
   - **C**：只保留 CDP live 层，砍掉 Theme 烘焙链路（影响大：`theme-writer`、`AppearancePanel` 及双主题机制都要重做，不建议）。
2. **开工范围与顺序**：是否按 `P0 → P1 → P2` 直接开工？建议先做 P0 的四项（含重建 dist 并重新部署），拿到测试与部署证据后再进 P1 / P2。
3. **P3（工坊搜索 / 下载）**要不要进入后续版本？建议本轮先不做。

---

## 8. 附录：证据与命令

本次只做了只读对比与分析，未改动项目文件。实际执行的核对命令与结果：

- 基线：`npm test` → 16 tests / 16 pass / 0 fail；`npm run typecheck` → 通过（无输出错误）；`node -v` → v24.18.0。
- 构建产物新鲜度：`find server injector daemon app/src scripts -type f -newer dist/server.mjs` 命中
  - `server/media-origin.mjs`、`server/mp4-extract.mjs`、`server/scene-live-assets.mjs`、`server/store.mjs`、`injector/cdp.mjs`、`injector/client-layer.mjs`、`injector/client-runtime.js`、`injector/host-probe.mjs`、`daemon/index.mjs`、`daemon/remove.mjs`、`scripts/start-bg.mjs`
  - `find app/src app/index.html -type f -newer dist/app.html` → 无命中（`dist/app.html` 是新的）
- 部署目录 `~/.gemini/config/plugins/agy-wallpaper-engine/`：`dist/`、`assets/`、`themes/`、`plugin.json`、`mcp_config.json`，时间 11:54–12:26；不含 `daemon/`。
- 运行现场：`~/.gemini/config/plugin-data/agy-wallpaper-engine/` 有 `daemon.json`（19:47 更新，daemon 运行中）、`settings.json`（19:40）、`daemon.log`、`extracted/`；`settings.live.enabled=true`、`rotation.enabled=false`、`activeWallpaper=null`。
- 关键源码位置：见第 4 节逐条 `文件:行` 引用。
- 上游依据：GitHub API `repos/elysia395/dsh-wallpaper-engine` 与 `git/trees/main?recursive=1`、raw 文件（`README.md`、`package.json`、`docs/README.md`、`docs/HOW-IT-WORKS.md`、`docs/CODE-STRUCTURE.md`、`docs/adr/0005-media-loopback-origin.md` 等）。重要参考：
  - 媒体源隔离：`docs/adr/0005-media-loopback-origin.md`
  - 预设完整快照：`docs/adr/0011-preset-full-snapshot.md`
  - 出图来源链 / 首帧 / 遮挡暂停 / Web 壁纸 / 工坊：`docs/HOW-IT-WORKS.md`
  - 设置单一真源：`lib/settings-schema.js`（ADR-0002）
  - 守卫与验证：`test/run-guards.mjs`、`package.json` 的 `verify` / `smoke` / `verify:all` 脚本、`docs/DEV-GUIDE.md` `4
  - 未实现清单：`docs/wip/UNIMPLEMENTED.md`
