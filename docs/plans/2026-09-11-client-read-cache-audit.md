# Client Read Cache 跨端审计

## 审计后的集中修复

此前 Desktop 修复与原始审计已提交为 `82da97cd`。随后已按共享机制完成 F1–F5 的修复；下方原始发现保留为该基线的历史证据，不代表当前工作树仍有这五个缺陷。

- **媒体身份**：`MediaFiles.matches` 成为必需契约，共享 publication 只为真正变化的实体发布新文件。Web 在最后一个 lease 释放前复用同文件的 Blob URL；Mobile 的 cover/page 比较分块读取并让出 JS 线程。没有增加持久化层或延长 TTL。
- **Mutation 意图**：操作同时声明域和 refresh/invalidate 意图。AI 分组只刷新 navigation/classification；内容替换、删除、权限撤销仍执行清理。
- **运行时身份**：JSON/Media owner 暴露只读的 `scope + epoch` admission snapshot，所有共享读 hook 使用同一个订阅入口。epoch 仅属于 live owner，不进入持久化 key。Reading/Review/PDF/Comic 的 live state、字幕状态及相关绑定同步接入，避免只恢复缓存正文却留下旧的伴随请求。
- **正式回归**：`cacheAdmission.test.tsx` 对 plain / Query / infinite 运行相同恢复、denial、旧响应与持久化复用契约；另有 Reading core+resume、Media denial、SQLite 文件身份、Mobile 分块比较、AI 分类范围回归。
- **实际浏览器中间状态**：Home 的完整 CachedImage 链路现在覆盖 stale restore → 相同 200 / 304；以 warm lease 的验证时间确认 final 已发布，断言没有中途 src/style 变化。实际 Blob 解码、独立 lease 释放和最终 URL 撤销另由真实 Cache Storage/IndexedDB E2E 覆盖。

最终验证：

- 原始 10 个复现断言全部通过（`.local/cache-fix/audit-final-*.log`）。
- Shared：125 files / 1123 tests 通过。
- `pnpm test:ci`：16/16 tasks 成功。
- Web 缓存 E2E：32/32 通过，`--retries 0`。
- `pnpm test:desktop:smoke` 与 `pnpm test:desktop:e2e` 通过。
- 过程记录：第一次 Web 全套执行有一个 Reading 视口断言失败；未修改/跳过该测试或放宽断言，原样单跑通过、重复三轮通过、最终全套通过。原因未被确定，保留初次日志，不将其描述为已定位的环境故障。
- 验证边界：本机 `https://localhost:8000/api/verify/health` 无法连接，未验证真实后端集成；Mobile 文件/组件有自动化覆盖，未声称完成 Android/iOS 真机视觉验收。

详细本地记录在 `.local/cache-fix/`。没有清空用户缓存或改变显式下载、认证 lease、资源 revision、配额和权限撤销规则。

## 原始审计范围与结论

审计基线：`d44aded0078e385de79be5cf3319600f843b7c4b` 的首次引入，随后相关历史，直至 `072c01ec`，以及本次尚未提交的 Desktop 封面修复。

依据：[架构设计](2026-09-07-client-read-cache-architecture.md) 与 [维护契约](../playbooks/client-read-cache.md)。本轮是缓存专项审计，不是期间所有业务提交的全面代码审查。

**还有同类问题。确认 5 类缺陷，建立了 10 个失败断言；没有把它们标成已修复。**

- 用户已确认本次 Desktop Reading Sources 滚动封面问题修复。
- Desktop 修复位于共享媒体 hook 和 Desktop 文件适配器，不是首页专用补丁；同样使用该缓存链路的 Desktop 封面也受益。
- Web 与 Mobile 仍有独立的媒体地址稳定性问题。
- 另外发现元数据更新过度清理，以及读模型的账号生命周期恢复问题。
- 此轮没有修改其他业务实现；新增诊断用例放在本地忽略目录，不向正常测试套件加入失败/跳过用例。

## 确认的缺陷

### F1 · P2 · Web：内容不变，刷新仍更换 Blob URL

位置：

- `apps/web/src/lib/webMediaStorage.ts:47-53`
- `packages/shared/src/clientCache/media/mediaReadCache.ts:538-562`
- `apps/web/src/components/CachedImage.tsx` 的 `loadedUri` / opacity 判定

触发：封面在 display 生命周期内，但超过 fresh 生命周期；先显示本地副本，再收到 `304` 或字节相同的 `200`。

原因：`files.open()` 每次调用都创建新的 Blob URL。共享协调器在更新验证时间后再次读取存储，因此**即使文件 ID 没变，304 也会换显示地址**。200 路径还会重新发布随机文件，Web 尚未实现 Desktop 新增的内容匹配。

验证：真实 Chromium、IndexedDB、Cache Storage 与 Web Locks，分别执行 304/200，旧新字节完全相等，但 `onCached.file.uri !== result.file.uri`。两项稳定 URI 断言失败。

影响：采用 `CachedImage` 的 Web/PWA 封面，不限 Reading Sources。新 URI 会进入新图片的加载/显隐路径。此次证据是实际浏览器中的 URI 变化，不冒充逐帧视觉测量。

修复方向：明确“不变实体续期”的媒体契约，同时解决文件身份和 Blob lease 身份。仅给 Web 加 `matches()` 不够；还必须在有效 lease 期间保持同一文件的 Blob URI，或者由共享层安全复用原 lease。权限撤销、实体变化、损坏与显示期限必须继续生效。

### F2 · P2 · Mobile：相同内容刷新仍换文件，覆盖封面和整页图片

位置：

- `apps/mobile/src/lib/mobileMediaFiles.ts:32,62-70`
- `packages/shared/src/clientCache/media/fileMediaStorage.ts` 的 publication / repair
- `apps/mobile/src/components/CachedCoverImage.tsx`
- `apps/mobile/src/components/CachedPageImage.tsx`

触发：同一 scope/key 的可显示旧图片进行后台验证，服务端返回字节相同的 200。

原因：Mobile 仍然每次生成随机文件名，没有内容匹配；两个 Image 包装器的内存 `cacheKey` 又包含该 URI。

验证：真实 Mobile 文件适配器与共享存储/协调器，Expo 文件系统使用现有内存桩，分别覆盖 `covers` / `pages`：

- 原 URI 后缀 `...01.image` 变成 `...02.image`；
- `onCached` 的 lease 尚未释放，旧文件已被 repair 删除。

两项稳定 URI 断言失败。**这不是 Android/iOS 真机画面复现**，已确定的是文件与解码缓存身份发生不必要的更换。

影响：Mobile 封面，以及接入 `CachedPageImage` 的整页栅格；不是 Podcast 音频下载。

修复方向：将相同实体续期契约覆盖 Mobile 两种文件根。另需验证 native 解码未完成时文件回收的处理；不能只修改 Image 的动画或 key 来掩盖底层更换。

### F3 · P2 · 三端：AI 分组应用被误判成内容替换

位置：

- `packages/shared/src/clientCache/mutationInvalidation.ts:73-81,103-117`
- `packages/shared/src/clientCache/clientCacheRuntime.ts` 的 `affectsImages` 与 hard invalidation
- 业务语义：`app/services/content/subscription/library_collection_intent_service.py:1278,1877`

触发：成功调用任一接口：

- `POST /api/content/library-collections/ai/apply`
- `POST /api/content/library-collections/ai/pending/apply`

原因：这两个接口更新用户分组、成员关系与分类状态，不替换书籍内容。当前却和 `index/refresh` 共用包含 `reading-core` 的 `library` 域集合，再由 `domains.includes("reading-core")` 推导 hard invalidation。

验证：通过真实 mutation bus → runtime → 缓存协调器发布上述事件。两个用例均观察到：

- 当前账号的 cover store 被 whole-scope clear 一次；
- page-image store 同样被 clear 一次；
- 原有 `reading-core` 条目从 1 变成 0。

这不是跨账号清理，也不删除显式下载；问题是**同一账号内清理范围过大**。

影响：分类后封面重载、正文缓存丢失，以及其他已打开的缓存视图撤下重建。Desktop 的相同字节复用不能修复它，因为旧文件已先被主动清除。

修复方向：这两个元数据操作单独映射到 navigation / 分类提示所需域，使用 refresh。列表成员变化仍由分页 revision / lineage 丢弃旧尾部；真正的文件替换、删除、权限撤销继续 hard invalidate。

### F4 · P2 · 三种 JSON hook：批处理账号往返后不启动新读取

位置：

- `packages/shared/src/hooks/useClientReadModel.ts:33-38,106-133`
- `packages/shared/src/hooks/useClientReadQuery.ts:45-51,104`
- `packages/shared/src/hooks/useClientReadInfiniteQuery.ts` 的 scope snapshot / subscription
- `packages/shared/src/hooks/clientReadQueryLifecycle.ts` 的 scope query removal

触发：组件保持挂载，有正在进行的读取，React 一次批处理内发生 `A → B → A` 或 `A → null → A`。

原因：核心正确取消了旧运行时请求，但 hook 只把 scope 字符串作为订阅快照，忽略 scope 事件。最终字符串不变，effect/query identity 无法表达“这是新运行时”。Query 全局 owner 删除旧 query，也不足以让仍挂载的旧 observer 自动重新读取。

验证：真实 ClientReadCache、React hook、React Query；Query 用例包含生产使用的全局生命周期绑定。plain / Query / infinite 三个恢复断言均失败；infinite 的结果为：

```text
ids = undefined
error = null
isLoading = true
isFetching = true
fetch calls = 1   # 只有已取消的旧读取，没有新的读取
```

影响：未卸载的消费者可能停在空内容/加载状态。普通 A→B 切换以及路由卸载重挂不等同于此条件，不能据此宣称每次切号都会发生。尚未在完整账号 UI 中复现该时序；也没有证据表明旧账号数据越权发布。

修复方向：共享运行时 admission snapshot 必须包含单调 epoch；scope 相同不代表 owner 相同。持久化 scope/key 不应因此变化，也不应为修复 UI 而跨账号复用请求。

### F5 · P2 · plain JSON hook：旧账号的拒绝标记跨运行时残留

位置：`packages/shared/src/hooks/useClientReadModel.ts:48-56,115`。

触发：A 收到 forbidden → 等待切到 B 并完成加载 → 再切回 A；组件未卸载。这次**不需要 React 批处理或竞态**。

原因：`denied.current` 只有显式 force 才会清空。切换 scope/identity 不重置它，返回 A 后自动读取直接 return；另两种 JSON hook 至少在 identity 改变时会重置。

验证：两个账号切换之间都等待 React effects 和请求处理。B 正常加载，返回已重新允许读取的 A 却得到 `undefined`，恢复断言失败。

影响：Web/Desktop 使用 plain model 的 Podcast Library、Podcast Episode Review 与 Unified Player 链路，前提是 owner 保持挂载。新运行时沿用了旧运行时的拒绝状态，可能停留在加载状态；手动强制刷新或重挂能恢复。

修复方向：拒绝标记归属于具体运行时/资源 owner。同一运行时内继续禁止 focus/reconnect 自动重试；新 admission 不继承旧标记。不要简单取消 denial fence。

## 两个审查维度

| 维度                               | 结果                                                                       |
| ---------------------------------- | -------------------------------------------------------------------------- |
| Standards：运行时/作用域契约       | F4/F5：核心有取消栅栏，UI owner 的运行时生命周期不完整。                   |
| Standards：最窄失效范围            | F3：通过域列表反推破坏性语义，普通分组写入触发内容/图片清理。              |
| Spec：缓存应减少重复加载与占位闪动 | F1/F2：相同实体在存储→显示边界仍被当成新图片。                             |
| Spec：恢复与显式失败反馈           | F4/F5：取消旧请求后缺少新读取，部分状态显示为持续 loading 而非可操作错误。 |

这些维度交叉引用同一组缺陷，不重复计数。没有可用的独立审查 agent 工具，本轮由同一主 agent 核对两轴。

## 为什么连续几个提交修了仍会出现

相关历史能看出修复对象在不同层：

- `3ae36390`：封面渲染与排队持久化；
- `40f753e9`：缓存保留、Comic revision；
- `cbc020bb`：native generation 与失败清理恢复；
- `31073cb4`：统计延迟重置；
- `686621db`：普通刷新保留已加载数据；
- `ec84f7a2`：warm cover leases；
- 本次：lazy admission/持有 lease 与 Desktop 相同字节续期。

共同原因不是“缓存都不该存在”，而是以下契约没有同时贯穿所有实现：

1. **混淆几种身份**：资源身份、运行时身份、磁盘文件身份、Blob URL、解码状态、viewport admission 不等价。修好其中一层不自动修好其他层。
2. **刷新与撤销的区别没有覆盖所有 mutation**：已有 refresh 模式，但仍有通过包含某个域来推导 hard clear 的分支。
3. **多个 hook 分别维护相近生命周期**：scope、denial、expiry、cancel、retry 的处理产生差异。Media 已处理部分 ABA 情形，三个 JSON hook 仍漏恢复。
4. **测试桩掩盖平台差异**：共享媒体测试用固定 `blob:${fileId}`，真实 Web 每次 open 都会换 URL；只验证最终图片出现，也看不到中途 src/opacity 变化。
5. **用例缺少组合条件**：真实用户遇到的是“旧磁盘缓存 + 第一次滚入视口 + 分页追加 + 后台验证”，不是单纯 cold load 或 warm 重访。

## 已核对但本轮未发现同等确定新缺陷的边界

不是全系统无缺陷声明，也不是每项都有真机覆盖。

| 边界                                               | 核对/执行证据                                                                                 |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 首三页持久化、变更头/中页淘汰旧尾、晚到写入        | 共享分页实现/现有测试，实际 Web Shelf 与 Podcast Feed E2E。                                   |
| 403/拒绝撤下、显式重试、显示期限                   | 共享模型测试；Web Home、Reading、Review、Player、PDF、Comic E2E。新发现限于运行时恢复边界。   |
| 跨标签页清理、generation、预算、并发修复           | 真实 IndexedDB/Cache Storage/Web Locks E2E。                                                  |
| 学习状态不能由旧正文/目录缓存授权                  | Reading/Sentence Study、PDF、Comic、Review Hub E2E 的 live-state/launch 边界。                |
| completed OCR 与文档/页/revision 绑定              | Comic OCR 的 mismatch、restart、denial E2E。                                                  |
| 媒体/JSON 与显式下载隔离                           | 既有存储测试及本次 Desktop SQLite/IPC/private scheme smoke；本轮没有改变音频/文档下载 owner。 |
| Desktop/main 时间、路径/协议边界、相同大小不同字节 | 本次原修复的 Desktop 回归/完整 smoke 已通过；没有放宽授权和文件根。                           |

待进一步验证：native warm/visible lease 与配额淘汰、文件回收之间的关系。已经观察到 Mobile 刷新时旧文件提前删除，但未对 Android/iOS 解码中途或 Desktop 配额边界做产品级复现；不单独计作第六个确定缺陷。

## 原始审计验证记录

### 现有回归

本轮执行：

```bash
pnpm --filter @lumoralingo/web exec playwright test 'client-cache-.*\.spec\.ts|client-media-.*\.spec\.ts' --project chromium --workers 2 --retries 0 --reporter line
```

结果：**29 passed**，包含 17 个缓存相关 spec 文件；使用真实 Chromium 与浏览器存储，业务接口使用 E2E fixtures，不是生产环境验证。

本次 Desktop 原修复在审计前已通过：`pnpm test:ci`、shared 全包 124 files / 1091 tests、`pnpm test:desktop:smoke`、`pnpm test:desktop:e2e`，并获用户实际确认。

### 新缺陷的最小复现

本地诊断目录：`.local/cache-audit/`（忽略目录，不随报告提交）。`run.mjs` 临时生成测试文件，执行后删除；原有测试未被跳过、删改或隔离。

```bash
node .local/cache-audit/run.mjs web        # F1：2 个失败断言
node .local/cache-audit/run.mjs mobile     # F2：2 个失败断言，mock Expo FS
node .local/cache-audit/run.mjs mutations  # F3：2 个失败断言
node .local/cache-audit/run.mjs model      # F4/F5：2 个失败断言
node .local/cache-audit/run.mjs query      # F4：1 个失败断言
node .local/cache-audit/run.mjs infinite   # F4：1 个失败断言
```

以上命令在原始审计时均为 exit 1；这些是修复前证据。集中修复后十个断言均已通过，见首节。日志为同目录的 `web.log`、`mobile.log`、`mutations.log`、`model.log`、`query.log`、`infinite.log`。现有 E2E 日志为 `existing-web-e2e.log`。

## 原始建议的修复顺序

1. **统一媒体续期契约**：Web 304/200、Mobile covers/pages、Desktop 共用契约测试；检测完整 `onCached → final` 的 src/URI/opacity，不仅最终值。
2. **修正 mutation 语义**：分组属于 refresh；内容替换/删除/权限撤销属于 invalidate，不再仅由是否包含 `reading-core` 推断。
3. **统一运行时 admission 边界**：三个 JSON hook 共享 scope+epoch 与 denial 生命周期测试；保留各自 plain/Query/infinite 的 UI 差异，不必重写整个缓存系统。
4. 将本轮缺陷用例转成正式回归，并补真实 Web 存储、Mobile 设备解码验证。继续保留账号隔离、配额、损坏恢复、权限撤销和显式下载边界。

不建议清空缓存、禁用缓存、延长 TTL、强制整个页面 remount，或仅去掉 opacity 动画来规避这些问题。
