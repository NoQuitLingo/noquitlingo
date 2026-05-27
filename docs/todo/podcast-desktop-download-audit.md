# Podcast 桌面端下载链路现状审计

> 仅现状梳理，不含方案。2026-05-27

---

## 1. 架构全景

Podcast 下载涉及三层，两条路径：

```
                         ┌──────────────────────┐
                         │   上游 CDN (音频源)    │
                         └──────┬───────────────┘
                                │
              ┌─────────────────┼─────────────────┐
              │                 │                 │
         [Web 直连]      [Backend Proxy]    [Desktop 应该能直连
              │                 │             但没做]
              ▼                 ▼
    ┌──────────────┐   ┌──────────────────┐
    │ Browser CORS │   │ FastAPI Backend   │
    │ 3MB 分块下载  │   │ podcast_download  │
    │ → Cache API  │   │ _routes.py        │
    └──────────────┘   │ podcast_file      │
                       │ _store.py (.bin)  │
                       └────────┬─────────┘
                                │ authFetch
                                ▼
                       ┌──────────────────┐
                       │ Electron Renderer │
                       │ 全量 Blob → base64│
                       │ → IPC             │
                       └────────┬─────────┘
                                │ IPC: base64
                                ▼
                       ┌──────────────────┐
                       │ Electron Main     │
                       │ Buffer.from →     │
                       │ writeFileSync     │
                       └────────┬─────────┘
                                │
                                ▼
                       ┌──────────────────┐
                       │ 本地磁盘          │
                       │ .../downloads/     │
                       │ podcasts/         │
                       └──────────────────┘
```

---

## 2. 后端代理层 (`podcast_download_routes.py`)

### 2.1 两级代理架构（v2）

| 场景 | 行为 |
|------|------|
| **Cache hit** | `podcast_file_store.is_complete()` → `_serve_from_cache()` → 从本地 `{id}.bin` 直接读取，支持 Range seek |
| **Cache miss** | `_passthrough_response()` → 流式代理上游 CDN（`aiter_bytes` chunk=64KB）；同时 `asyncio.create_task()` 触发后台下载到 `{id}.bin` |

### 2.2 缓存文件命名

- 完整文件：`{CONTENT_ROOT}/cache/podcast-proxy/{episode_id}.bin`
- 元数据：`{CONTENT_ROOT}/cache/podcast-proxy/{episode_id}.bin.meta`（存 Content-Type）
- 下载中：`{CONTENT_ROOT}/cache/podcast-proxy/{episode_id}.partial`
- 后缀统一为 `.bin`，不区分实际音频格式（mp3/aac/m4a 等）

### 2.3 后台下载详情 (`podcast_file_store.py`)

- `need_download()` — 幂等触发，有 async lock
- `_download_one()` — 单次尝试：stream 上游到 `.partial`，校验 Content-Length，写 `.meta`，原子 rename 为 `.bin`
- 失败重试：指数退避，最多 4 次，基础延迟 15s，最大 300s
- LRU 淘汰：基于文件 atime，受 `PODCAST_PROXY_CACHE_MAX_BYTES` 限制

---

## 3. Web 端下载路径 (`offline.ts`) — 参考基线

### 3.1 策略

```
Step 1: CDN 直连 (快速路径)
  ├── HEAD 请求探测 CORS + Content-Length
  ├── HEAD 失败 → Range GET "bytes=0-0" 探测
  ├── CORS 验证通过 + 有文件大小
  └── performChunkedDownload() → 3MB 分块 + 每块 3 次重试 → Cache API

Step 2 (fallback): Backend Proxy
  ├── HEAD → 获取 Content-Length
  ├── 有大小 → performChunkedDownload() (支持 Range 分块)
  └── 无大小 → performStreamDownload() (全量 blob)
```

### 3.2 关键特征

| 特征 | 值 |
|------|-----|
| 分块大小 | 3 MB |
| 存储后端 | Browser Cache API (`caches.open()`) |
| 内存占用 | 最高 ~3MB（单 chunk），最终组装 fullBlob 时翻倍 |
| 离线播放 | Cache API → `cache.match()` → blob URL |
| 直连尝试 | 是（优先 CDN，绕过 backend） |

---

## 4. Desktop 下载路径（问题路径）

### 4.1 入口与调度

```
usePodcastDownloadManager.startDownload(episode)
  → downloadEpisodeForRuntime(desktopRuntime=true, ...)
    → downloadDesktopEpisodeBlob(episodeId, signal, onProgress)
       ↓  ← 从这里开始进入问题链路
```

### 4.2 `downloadDesktopEpisodeBlob()` (`podcastOfflineStorage.ts:37-90`)

```typescript
// 始终走 Backend Proxy，从不尝试 CDN 直连
const response = await authFetch(
  `/api/podcast/episode/${episodeId}/download`,  // ← 强制代理
  { signal: signal || undefined },
);

// 全量读入内存
const reader = response.body.getReader();
const chunks: BlobPart[] = [];
while (true) {
  const { done, value } = await reader.read();
  if (done) break;
  chunks.push(value.slice());           // ← 每个 chunk slice 到独立 ArrayBuffer
  received += value.byteLength;
}
return new Blob(chunks, { type: contentType });  // ← 整集音频在内存中
```

**问题**：
- 从不尝试 CDN 直连（Electron 无 CORS 限制，完全可以直连）
- `value.slice()` 复制每个 chunk 的底层 ArrayBuffer，chunks 数组持有所有数据
- 100MB 播客 → 100MB 内存在 Renderer 进程

### 4.3 `saveBlobToDesktopPath()` (`desktopBridge.ts:336-353`)

```typescript
const bytes = new Uint8Array(await blob.arrayBuffer());  // ← 再复制一份 ArrayBuffer
const dataBase64 = bytesToBase64(bytes);                  // ← base64 编码，膨胀 ~33%
return desktopApi.saveFileToPath({ directoryPath, fileName, dataBase64 });
```

**问题**：
- `blob.arrayBuffer()` 再复制一份 → 100MB 音频变成 200MB（原始 + ArrayBuffer）
- `bytesToBase64()` 再膨胀 33% → 100MB 音频在 IPC 传输时占用 ~333MB 内存
- 以上全部发生在 Renderer 进程（单线程，会阻塞 UI）

### 4.4 Electron Main Process 写盘 (`fileSystemIpc.ts:207-264`)

```typescript
const bytes = Buffer.from(request.dataBase64, "base64");  // base64 → Buffer
writeFileSync(tempPath, bytes);                            // 同步写盘
renameSync(tempPath, targetPath);                          // 原子重命名
```

**问题**：
- `Buffer.from(base64)` 在主进程再分配一份内存
- `writeFileSync` 是同步 IO，会阻塞主进程（可能卡 Electron 窗口）

### 4.5 下载完成后的双重缓存 (`podcastOfflineStorage.ts:209-215`)

```typescript
// 写 Cache API（冗余）
for (const key of cacheKeys) {
  await cacheAudioBlob(key, blob, blob.type || "audio/mpeg");
}

// 写本地文件系统
const result = await saveBlobToDesktopPath(desktopDirectoryPath, fileName, blob);
```

**问题**：桌面端文件已经存到磁盘了，再存一份到 Cache API 纯属浪费。Cache API 配额有限（浏览器通常 2GB-10GB），会被播客快速耗尽。

### 4.6 文件命名

- 桌面端：`{episodeId}_{title}.{ext}` — 例如 `123_My Episode.mp3`，路径 `{desktopContentDownloadDir}/downloads/podcasts/`
- 后端 `.bin` 缓存：`{episodeId}.bin`，路径 `{CONTENT_ROOT}/cache/podcast-proxy/`
- **两份缓存完全独立，即使 Backend 和 Electron 运行在同一台机器上也互不可见**

---

## 5. Desktop 播放路径（同样有问题）

### 5.1 `resolvePodcastAudioSource()` (`podcastAudioSource.ts:140-210`)

```typescript
if (isDesktopRuntime()) {
  const localPath = await resolveDesktopExportedAudioPathForPlayback(episodeId);
  if (localPath) {
    const payload = await readDesktopBinaryFile(localPath);   // ← IPC 读文件
    const blob = payload?.dataBase64
      ? base64ToBlob(payload.dataBase64, mimeType)            // ← base64 → Blob
      : null;
    return { audioUrl: URL.createObjectURL(blob), ... };      // ← blob URL
  }
}
```

### 5.2 Electron Main Process 读盘 (`fileSystemIpc.ts:316-338`)

```typescript
const bytes = await readFileAsync(filePath);
return {
  fileName: basename(filePath),
  mimeType: "application/octet-stream",
  dataBase64: bytes.toString("base64"),  // ← 整个文件编码为 base64
};
```

### 5.3 问题

| 步骤 | 内存占用（100MB 音频为例） |
|------|---------------------------|
| Main Process: `readFileAsync` | ~100MB Buffer |
| Main Process: `toString("base64")` | ~133MB 字符串 |
| IPC 传输 | ~133MB 字符串跨进程 |
| Renderer: `atob()` + `Uint8Array` | ~100MB ArrayBuffer |
| Renderer: `new Blob()` | ~100MB Blob |
| Renderer: `URL.createObjectURL()` | Blob URL（不额外占用） |
| **峰值同时存在** | **~333MB**（Main 的 Buffer+base64 + Renderer 的 ArrayBuffer+Blob） |

每次播放都走这套流程。本地文件明明就在磁盘上，却要把整个文件通过 base64 IPC 搬进渲染进程。

---

## 6. 问题汇总

| # | 问题 | 位置 | 影响 |
|---|------|------|------|
| 1 | **Desktop 不尝试 CDN 直连**，强制走 Backend Proxy | `podcastOfflineStorage.ts:42` | 浪费后端带宽、增加延迟 |
| 2 | **全量 Blob 缓冲**，`reader.read()` 收集所有 chunk 到内存 | `podcastOfflineStorage.ts:65-89` | 100MB 播客 = 100MB Renderer 内存 |
| 3 | **base64 IPC 传输**，`bytesToBase64()` 膨胀 33% | `desktopBridge.ts:350-352` | 100MB → ~333MB 峰值内存 |
| 4 | **Cache API 冗余**，桌面端文件已落盘仍存 Cache API | `podcastOfflineStorage.ts:209-215` | 浪费浏览器存储配额 |
| 5 | **播放时 base64 往返**，整个文件 IPC 读 + base64 编解码 | `podcastAudioSource.ts:154-167` + `fileSystemIpc.ts:328-333` | 每次播放都吃 ~333MB |
| 6 | **Backend `.bin` 缓存与 Desktop 文件缓存独立** | `podcast_file_store.py:112` vs `desktopBridge.ts:336` | 同一台机器存两份相同音频 |
| 7 | **`writeFileSync` 阻塞主进程** | `fileSystemIpc.ts:240` | 大文件写盘时 Electron 窗口可能卡顿 |

---

## 7. 相关文件索引

| 文件 | 职责 |
|------|------|
| `app/api/routers/content_interfaces/podcast_download_routes.py` | Backend GET/HEAD 代理路由（cache hit → `.bin` 读取，miss → 透传 CDN） |
| `app/services/content/podcast_file_store.py` | Backend 后台下载 + LRU 淘汰 + `.bin`/`.partial`/`.meta` 管理 |
| `apps/web/src/utils/podcastOfflineStorage.ts` | Desktop 下载入口、Blob 构造、双缓存写入 |
| `apps/web/src/utils/offline.ts` | Web 端下载（CDN 直连 + Cache API 分块）、离线播放 |
| `apps/web/src/utils/desktopBridge.ts` | Renderer → Main Process IPC 桥接（Blob → base64 → saveFileToPath） |
| `apps/web/src/utils/desktopAudioLibrary.ts` | 桌面端音频文件索引（路径映射、校验、搜索） |
| `apps/web/src/views/player/podcastAudioSource.ts` | 播放时音频源解析（desktop file → IPC base64 读取 → blob URL） |
| `apps/desktop/src/main/fileSystemIpc.ts` | Electron Main Process 文件读写 IPC handler（base64 ↔ Buffer ↔ 磁盘） |
| `apps/web/src/context/podcast/usePodcastDownloadManager.ts` | React hook：下载状态管理、任务调度 |
