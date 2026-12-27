# 架构总览（Route A）

本文档说明 `agy-wallpaper-engine` 的两条并行链路、状态真源、安全边界与降级/缓存策略。

## 总体数据流

```mermaid
flowchart LR
  WE["本机 Wallpaper Engine 库 / 本地文件"] --> INV["server/inventory.mjs (路径围栏 + pkgBytes)"]
  SCHEMA["server/settings-schema.mjs (单一真源)"] --> STORE["server/store.mjs (文件锁 + .bak + mtime 同步)"]
  INV --> MO["server/media-origin.mjs (127.0.0.1:0)"]
  STORE --> ROT["server/rotation.mjs (统一轮播调度)"]

  subgraph Official["主链路：官方合规 (MCP App + 原生 Theme)"]
    MCP["dist/server.mjs (MCP Server)"] --> APP["dist/app.html (Studio UI + Baker)"]
    APP -->|"X-AGY-WE-Control /upload"| MO
    MCP --> TW["server/theme-writer.mjs (WCAG AA + 原子写)"]
    TW --> TH["plugins/.../themes/we-live-*.json"]
  end

  subgraph Live["可选增强：CDP Live 层 (daemon/runtime.mjs)"]
    MCP -.->|"内嵌生命周期 (autoStartWithMcp + daemon-owner.lock)"| DM["Live Runtime / dist/daemon.mjs"]
    DM -->|"CDP Runtime.evaluate"| RT["dist/client-runtime.js"]
    RT -->|"X-AGY-WE-Control /api/*"| MO
    RT --> SL["scene-live (WebWallGL 3.5.1)"]
    RT --> WEB["web-files (sandbox=allow-scripts)"]
    SL -->|"POST /diag (无控制权)"| MO
  end

  MO --> INV
  ROT --> TW
  ROT --> STORE
```

## 状态真源与并发模型

| 组件 | 职责 | 保障机制 |
| --- | --- | --- |
| `server/settings-schema.mjs` | `appearance` / `live` / `rotation` 默认值、类型、边界、预设导出白名单 | 写时严格拒绝非法类型/越界/超限 props；读时容错归一化 |
| `server/store.mjs` (`PluginStore`) | 跨进程安全读写 `settings.json` | 独占 `.lock` 文件锁（含 stale 超时回收）、写前 reload、分节合并、`.bak` 自动备份与损坏恢复、读前 `mtimeMs/size` 检出跨进程变更 |
| `server/rotation.mjs` (`RotationManager`) | 单一轮播调度器 | `daemon.json` 存活时由 daemon 独占定时器，MCP `manage_rotation` 自动代理给 daemon；轮播步进原子同步 `live.activeToken`、`activeWallpaper.token`、`rotation.currentIndex`，有缓存时顺带刷新原生主题 |
| `scripts/build.mjs` + `dist/manifest.json` | 完整构建与产物一致性 | 同时打包 `server.mjs`、`app.html`、`daemon.mjs`、`remove.mjs`、`start-bg.mjs`、`client-runtime.js` 并记录源/产物 SHA-256；`npm.cmd run verify` 强制校验新鲜度 |

## 安全边界（媒体源与控制面隔离）

1. **回环 Host 校验**：仅接受精确匹配的 `127.0.0.1:<port>`，防 DNS 重绑定。
2. **双令牌隔离**：
   - URL `sessionToken`（32B 随机）：仅用于只读媒体载荷 GET/HEAD（`/media/*`、`/preview/*`、`/scene-files/*`、`/web-files/*`、`/engine/*`、`/scene-live/*`）。
   - 请求头 `X-AGY-WE-Control`（32B 随机，`timingSafeEqual` 校验）：仅用于 `/api/*` 与 `/upload` 控制路由。绝不出现在 `scene-live` / `web-files` 的 URL、页面源码或 `window.__agyWeState` 中。
3. **CORS 收紧**：
   - 媒体只读路由：`Access-Control-Allow-Origin: *`，允许 `Range` / `If-None-Match`。
   - 控制路由：仅放行本机回环 / `null`（沙箱 MCP App）/ 宿主协议 origin，拒绝任意第三方域名；`Allow-Headers` 仅含 `Content-Type, X-AGY-WE-Control`。
4. **独立诊断上报**：`scene-live` 的 `onDiagnostic` 仅上报至非控制端点 `POST /<sid>/diag`（≤ 4 KiB），无法读写设置或触发卸载。
5. **Web 壁纸沙箱**：`sandbox="allow-scripts"`（无 `allow-same-origin`），通过 `postMessage`（严格核对 `ev.source`）握手 `we:ready` / `we:properties` / `we:general` / `we:pause` 及受控 `localStorage` 持久化代理。
6. **路径围栏与上传上限**：`resolveSafePath` / `safeResolveUnderRoot` 执行 `realpath` 前缀校验；`apply_baked_wallpaper` 与 `/api/capture-frame` 在 base64 解码前先估算字节数并拦截超 4 MiB 载荷。

## 场景降级链与省电策略

```text
1. WebWallGL 实时渲染 (按 scene.pkg 体积动态计算首帧预算 15–60s，we:stats 心跳停滞时尝试 resume 自愈 1 次)
   ├─ 瞬时软失败：自动重试 1 次（不写入持久失败记忆）
   └─ GPU/着色器/亮度门禁硬失败：写入 sceneLiveFailures，避免反复触发 Chromium WebGL2 保护锁
2. 内嵌 MP4/WebM (scene.pkg 提取缓存)
3. 内嵌主纹理高清图 (TEX JPEG/PNG/WebP 提取缓存)
4. 实时 GPU 抓帧缓存 (live-frames/<token>.webp，首帧过亮度门禁后自动回填，可手动重截/清除)
5. 作者预览图 (preview.*) / 自定义封面 (covers/*)
```

- **关闭即释放**：`live.enabled === false` 时销毁全部活跃图层（非仅 `display: none`），重新开启时按需重建。
- **省电降帧**：结合 `pauseOnHidden` / `pauseOnBlur` 与 `navigator.getBattery()`（未充电且电量 ≤ 35% 时自动限制至 15 FPS）。
- **启动缓存清理**：`PluginStore.pruneStaleCaches()` 在启动时清理过期/超量的 `baked-cache/`、`extracted/`、`live-frames/`、`tmp/`，始终保护当前生效壁纸、轮播播放列表、收藏及自定义封面。
