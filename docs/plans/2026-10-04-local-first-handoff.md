# LumoraLingo 产品级 Local-first — Handoff

本文是用户要求的接手文档。交接点：主仓库 `09fd8df40` 之后的统计/活动草稿，Worker `452bd92`。

**整个项目尚未完成；当前未提交代码也不是可发布版本。** Phase 0–3 的主体源码与内容交付协议已分阶段提交；Phase 4 仍在实现，Phase 5/6 待继续。本会话没有运行任何测试、类型检查、lint、构建、服务、设备或发布验证。文中的“已实现/已提交”只描述源码状态，不是功能验收结论。

## 1. 接手所需约束与授权

用户已批准的最终目标仍是：完成 [Phase 0–6 全量实施计划](2026-10-04-lumoralingo-local-first-implementation-plan.md)，在两个独立 worktree 中开发，拆成有意义的提交，推送两个 feature 分支，主仓库创建面向 `dev` 的 PR，Worker 创建关联 PR，参照 `dictionary.v2` 的交付方式。**不合并，不部署。** 本次新增要求是先写 Handoff，供另一个人继续。

- 使用中文沟通，自主推进；不要只完成基础层、交付协议或 Podcast 试点就收尾。
- **用户明确禁止本次实现会话使用 SubAgents。** 不要启动 Explore、Validator 或 workflow。此前只有只读盘点代理，不必重新启动。
- **用户明确暂缓验证执行**：其他 coding 会话正在占用环境；不要运行测试、typecheck、lint、build、应用/后端启动、模拟器或设备资格验证。可以编写测试源码和生成实现需要的静态 fixture。接手实现时保留此限制；只有用户明确交由验证会话或解除限制后，才执行验证。
- 不要把本地文档里的默认测试 gate 当作可以忽略上述用户限制的理由。提交时已使用 `-c core.hooksPath=.local/deferred-hooks`，避免验证 hook 自动运行。
- 主验收平台是原生 Mobile 与 packaged Desktop（Remote / Local-Only）。Web 共享数据语义与现有浏览器存储，不增加离线启动保证。
- 已接受的体验检查点是双原生平台 Podcast 试点与最终整体体验；不需要为了检查点停止实现并再次请示。
- 只有改变已接受的产品规则时才需要产品决策。普通实现取舍、只读检查、已授权范围内的修复无需再问。
- PR 必须明确说明未执行验证、配对 Worker 依赖、未完成的生成物/验收项。不能把测试源码写完等同于测试通过。
- 保留原始 checkout、其他会话修改及主仓库原 checkout 的 27 个未发布提交。

## 2. 仓库、分支与提交位置

| 项目 | 工作目录 | 分支 / 当前 HEAD | 基线 / remote |
| --- | --- | --- | --- |
| 主仓库（本任务） | `C:/work/lumoralingo-local-first` | `feat/product-local-first` / `09fd8df40` | 从 `origin/dev` 的 `1fe497ba85ef90d6c3323719314886b1f36a03e6` 创建；`https://github.com/lumoralingo/lumoralingo` |
| Worker（本任务） | `C:/work/lumoralingo-content-delivery-local-first` | `feat/product-local-first` / `452bd92` | 从本地 `master` 的 `84406b7` 创建；`https://github.com/AHGGG/lumoralingo-content-delivery.git` |
| 主仓库原 checkout | `C:/work/lumoralingo` | 其他会话使用 | 不在这里继续修改本任务；其额外 27 个提交不属于本 PR |
| Worker 原 checkout | `C:/work/lumoralingo-content-delivery` | 原工作目录 | `.idea/` 等无关内容保留 |

工具的默认 cwd 可能仍是 `C:/work/lumoralingo`。请使用绝对路径或 `git -C C:/work/lumoralingo-local-first ...`。

主仓库已提交：

1. `7435e6749` — `docs(local-data): track product-wide implementation contract`
2. `2e40131af` — `feat(local-data): add durable scoped repositories and native adapters`
3. `1e50eb153` — `feat(auth): separate native retained access from expiring sessions`
4. `e52698029` — `feat(content): retain approved representations by identity and revision`
5. `09fd8df40` — `feat(local-data): persist catalogs and prepare native reading journeys`

Worker 已提交：

- `452bd92` — `feat(delivery): bind retained content to v3 ticket selections`

编写本文前，主仓库 `git status` 是 **25 个已跟踪修改 + 12 个新源码文件**；下文列出分组。Worker worktree 干净。主仓库分支显示 `origin/dev [ahead 5]`，尚未改成远程 feature upstream。**本会话尚未 push，也没有创建 PR。** Worker remote 已由用户创建，不再是外部 blocker；发布前仍需读取远程实际默认/base 分支。

本 Handoff 与 execution 文档更新也保留为未提交文件。下一位需要在同一 worktree 接手；单纯 checkout `09fd8df40` 不会取得统计草稿。

## 3. 先读哪些文档

1. [全量实施计划](2026-10-04-lumoralingo-local-first-implementation-plan.md)：产品范围与正确性契约，尤其 §12–14、Phase 4–6、验收矩阵。
2. [执行 inventory](2026-10-04-local-first-execution.md)：实际领域/入口/owner 盘点。
3. [Local data playbook](../playbooks/local-data.md)、[Client read cache](../playbooks/client-read-cache.md)、[API client](../playbooks/api-client.md)。
4. 修改后台前读根 `AGENTS.md` 与 `app/AGENTS.md`，以及对应 domain playbook。
5. 继续统计/活动时用到 [Podcast runtime](../playbooks/podcast-system-runtime.md)、[Analytics](../playbooks/analytics-tracking.md)、[数据库](../playbooks/database-management.md)、[异步事务边界](../playbooks/async-database-session-boundaries.md)。
6. 后续阶段读 notes、review、renderer、PDF/comic、audiobook、shared hooks、用户反馈等对应 playbook，不必一次载入所有文档。

已经使用过的技能：`codebase-design`、`native-data-fetching`、`workers-best-practices`（含 runtime reference）。同一会话不要重复加载；新会话按需要读一次。Worker 的 `AGENTS.md` 在其原 checkout 中已读，若继续修改 Worker，核对 worktree 当前指导。

原始未跟踪计划还在 `C:/work/lumoralingo/docs/plans/pending/2026-10-04-lumoralingo-local-first-implementation-plan.md`，但本任务已有上面的 tracked 副本。

## 4. 已提交内容：可复用，但全部待验证

### 4.1 基础数据层与账号准入

主要入口：`packages/shared/src/localData/`，子路径导出 `@lumoralingo/shared/local-data`。

- 独立 business records 存储，无 TTL；记录、checkpoint、本地 intent 原子提交。
- 稳定 operation ID + 单调 sequence；精确 `{id, sequence}` 回执；迟到回执不得覆盖新编辑。
- scope generation、AbortSignal、账号切换退役、restriction/quarantine。
- SQLite / IndexedDB adapters、local query/read state、后台有界 metadata/asset recipes。
- Mobile：Documents `client-data/client-data.sqlite`，复用 OP-SQLite，DELETE/FULL。
- Desktop：`userData/client-data/client-data.sqlite`，`node:sqlite` WAL/FULL，严格 IPC/preload 校验；不能悄悄退回浏览器存储。
- Browser：独立 IndexedDB，尽可能要求 strict durability。
- `packages/api/src/retainedLocalAccess.ts`：已验证 `/auth/me` 才建立 retained binding，与 token/缓存 session 的过期分离；恢复时剥离管理员权限。过期可以保留本地准入；logout / 已知 revocation 撤销 binding。
- storage/cache/bootstrap 接入在 Mobile `mobileClientCache.ts` 和 Web/Desktop `webClientCache.ts`，账号范围来自原 auth owner。

底层限制：page / batch records 最大 200，单记录 1 MiB，batch 8 MiB。`LocalOperation.id` 与精确回执当前最长 128。collections 声明不代表该领域迁移已完成。

### 4.2 内容持久化与配对 Worker v3

- 后台 `app/services/content/core/local_retention.py` 提供 representation-bound metadata。
- 成功且获准保留的正文/图片/PDF 使用 `private, max-age=0`、ETag、`X-Lumora-Local-Retention`、`X-Lumora-Content-Key`、`X-Lumora-Content-Revision`；控制/错误/凭证 envelope 仍 `no-store`。
- negotiation 和 ticket acceptance 配对升级到 **v3**；descriptor/authority shape 仍 v1；签名派生上下文仍 `lumoralingo:content-delivery:ed25519:v2`。
- trusted key + revision + ETag 绑定；缺少 marker 仍可临时显示，矛盾 marker 拒绝。不可全局绕过 `no-store`。
- chapter key 包含请求 source 和 sentence representation；cover `v` 是 publication revision，旧版本不能返回新字节。
- 保留 marker 改变 lifetime，不修改真实 freshness timestamp、不取消 byte/LRU quota，也不无限延长 warm lease。
- Mobile reusable content 移到 Documents `client-content/`；media SQLite v1→v2；JSON SQLite nullable retention 兼容列；浏览器与 Desktop IPC 保留 metadata。
- Worker 重点文件：`src/{retention,protocol,ticket,chapterdelivery,index}.ts`，测试 fixture `test/offline-ticket-v3.json`。
- 主仓库对应协议源码/测试 fixture 见 `e52698029`。原有 v2 fixture 没有做全量删除，后续清理时检查引用。

### 4.3 Podcast、书库、Reading、Home

`localData/features/{podcast,library,openTargets,reading,images,navigation}.ts`：

- Podcast feed/episode/subscription 实体与 membership、50 项 acquisition、本地任意已获取页浏览/搜索；head refresh 失败不使后续本地页失效；部分 ingestion 不覆盖更完整的字段。
- library directory/item/membership、可信 revision-bound open targets；后台 `build_open_payload` 统一 capability/index 检查；UI 不从标题/文件名猜 route。接受移除后有 removal marker 与 acquisition fence。
- Reading 目录/TOC/units 保存 canonical item 与 document revision；邻章通过已知目录关系准备，禁止 source ID 算术。
- preparation 写 readiness 前，正文/图片须从既有 owner 再次 cache-only 打开；必要图片不齐时不能称 ready。
- Web/Desktop ordinary Reading 接既有 bookmark controller；进入时冻结 viewport bookmark，后台 reconcile 不能跳屏。Content Review 仍保留其独立 authority。
- Home Continue 从既有 bookmark + retained entry metadata 投影，不创建第二套 cursor。
- direct Podcast artwork 有 content-hash retention；普通 cover/thumbnail preparation 共用 image owner。
- `CacheReadResult.retained` 与 React Query admission 已接通；locale 不再分裂纯目录/数值/英语正文身份。
- 生命周期复用 React Query focus/connectivity；loopback 可达与公网离线分开。

已编写但未执行的回归源码包括：`localData/sqliteStorage.test.ts`、API `retainedLocalAccess.test.ts`、`localData/features/catalogs.test.ts`、local retention 和配对 Worker/backend/content/media 测试。目录测试含 230 个 Podcast episodes / 五页、180 本地书库项 / 四页、失败刷新与 revision-bound route。

## 5. 当前未提交 Phase 4 草稿

以下内容在磁盘中，**尚未完成整合、没有执行检查，也没有为这一轮统计/活动新增回归测试文件**。不要直接提交并宣称 Phase 4 完成。

### 5.1 后台活动回执与 schema

新文件：

- `app/models/learning/local_activity_orm.py`
- `app/db/local_activity_v1.py`
- `alembic/versions/60c9d2e4f708_local_activity_receipts.py`
- `app/services/learning/local_activity_service.py`

已修改：`app/models/orm/__init__.py`、`app/db/local_schema.py`、`app/models/content/content_schemas.py`、`app/services/content/core/content_progress_service.py`、`app/api/routers/content_interfaces/content_progress.py`。

当前设计：

- `ContentActivityReceipt`：`(user_id,event_id)` PK、canonical payload hash、local date、created time。
- `/api/content/activity` 可带稳定 `event_id`。同 ID 同 payload 是无副作用重试；同 ID 不同 payload 为 409 `activity_event_identity_conflict`。legacy 无 ID 请求保留原兼容行为。
- receipt、activity increment、开启时的 Desktop Local-Only mutation outbox 在同一 transaction commit；`record_content_activity` 增加 `commit=False` seam。
- receipt precheck 的 transaction 在 EPUB file preparation 前 rollback，避免连接跨文件等待。
- frozen DDL 与 Alembic/sidecar 共用；Alembic 的前置 revision（`down_revision`）是 `5fb8c1d3a6e7`；Desktop local schema 增加 `(24, "local-activity-receipts-v1")`。
- downgrade 遇到已存 receipts 就拒绝，防止丢掉去重历史造成重复加时。任何 migration 实际运行尚未发生。
- `ActivityReceiptInput` Protocol 目前被普通内容活动与 Podcast 本地活动共用。

### 5.2 统计快照契约：当前是分页回执，不是 200 个候选 ID

新文件：`app/models/core/local_statistics_schemas.py`、`app/services/learning/local_statistics_service.py`。

修改：`app/api/routers/core/stats.py`、`app/database/performance.py`、`performance_aggregations.py`。

API：

- `POST /api/performance/snapshots`，request 当前只有 `timezone`。
- `GET /api/performance/snapshots/{id}/feeds?offset=...&limit=...`
- `GET /api/performance/snapshots/{id}/receipts?offset=...&limit=...`

快照包含 daily 数值、30/84/365 三个 window、boundary partial days、totals、as-of/coverage/timezone/unit/date semantics、`feed_rows`、`receipt_rows`。review 保留毫秒，其他类别用秒；Monday week start。

服务在 PostgreSQL 采用 REPEATABLE READ，在 SQLite 采用事务路径，保存 immutable snapshot + feed pages + exact inclusion IDs。snapshot 服务端 15 分钟后过期，只影响临时同步 artifact，不能使客户端业务记录过期。

`PerformanceSnapshotEvent` 是本轮后来加的第四张表；event ID 列 200 字符，以涵盖 review dedupe key。回执包含覆盖范围内的 `ContentActivityReceipt.event_id`，以及同一 DB view 中 `review_active_delta` v2 的 `UserActionEvent.dedupe_key`。

**已废弃的草稿思路不要恢复：** 只让客户端提交 200 个 candidate ID 并返回 `included_event_ids`。服务器 aggregate 可能已包含其他未列出的 pending events，客户端会重复叠加。现在分页保存完整覆盖内的 inclusion identity 集，不下载完整原始活动 payload。

### 5.3 客户端统计与普通活动

新增：

- `packages/shared/src/localData/features/activity.ts`
- `packages/shared/src/localData/features/statistics.ts`

修改：`packages/api/src/endpoints/contentProgress.ts`、`usePerformanceStats.ts`、`useReadingTracker.ts`、Web `contentProgressAdapter.ts` / `ReadingTracker.ts`、local-data contracts/index、两平台 ClientCache bootstrap。

- API seam `bindContentActivityWriter`；`postActivity` 先本地落盘，`sendActivity` 是 replay 的真实网络调用。返回本地 `status: "saved"` 与服务器 `"ok"` 明确区分。
- `activity-events` 保存 contribution 与 delivery 状态；commit 同时写本地 operation。上行成功不删除 contribution；只有可见统计 snapshot 的 exact inclusion 才停止叠加。
- 客户端先保存全部 daily、feed、receipt pages，再一次提交 active checkpoint 指针；中断不替换前一个可见快照。每次 recipe 只做有界页。
- record collections 新增 `statistics-inclusions`、`activity-sessions`。
- active / pending checkpoint：`statistics:active:<zone>`、`statistics:pending:<zone>`。
- metadata ID：`statistics:metadata:<snapshot UUID>`；feed/day/inclusion row 都按 snapshot UUID 分组，不能把全局“已送达”列表当 inclusion。
- hook 现在走 `statisticsLocalResource`；profile 用既有 strict projection + durable snapshot；本地 day/week/month 汇总与 feed top 10 投影已写源码。
- Web Reading 经 `createContentProgressApiClient` 的 `/api/content/activity` 分支进入新的 API seam；不是直接绕过它。tracker 仍将 position 交给 bookmark owner。
- Reading 两端一次 flush 临时限制为 300 秒；退出时更大 pending remainder 的 drain 尚需完善。

### 5.4 Podcast 本地计时（刚接入，风险最高）

新增：

- `app/models/content/podcast_local_activity_schemas.py`
- `app/services/content/podcast/podcast_local_activity_service.py`
- `packages/shared/src/localData/features/podcastActivity.ts`

修改：`podcast_session_routes.py`、API `endpoints/podcast.ts`、shared `utils/podcastSessionTracker.ts`、Mobile `AudioService.ts`、Web `api/podcast.ts` / `context/podcast/PodcastSessionTracker.ts`，两平台 bootstrap。

- 新 `PodcastSessionIdentity` 支持数字 ID 和以 `local:` 开头的字符串 ID；local session token 为 `null`，tracking version 是 3。没有伪造 server session token。
- `bindLocalPodcastSessions` 让已绑定运行时的 `startV2` API seam 创建本地 session；其 snapshots 进入 typed local activity command。**同一个 local session 不应同时走老 V2 计时，否则重复计数。** 数字旧 session 仍走旧 endpoint。
- local interval 存 previous/current seq、timestamp、position、rate、active/interacting、reason、frozen IANA zone。客户端与后台按相同 math 计算秒数，跨 midnight/DST 分日。
- `POST /api/podcast/session/local-activity` 校验 interval，用 receipt 去重，并复用 `PodcastSessionService._record_daily_activity`。此路径只加活动，不改 resume/completion position。
- position、下载和原生 Media3 ledger 仍属于现有 owners，相关衔接尚未完成全面源代码检查。
- 本地上行 command ID 为 `podcast.activity`；episode/feed metadata 用于本地频道榜贡献。
- 代码里 Git 的真实文件名是小写 `packages/shared/src/utils/podcastSessionTracker.ts`。Windows 曾使用大写路径读取/编辑，后续不要误建第二个仅大小写不同的文件。

### 5.5 Review 活动计时（最后一批修改）

新增：`packages/shared/src/localData/features/reviewActivity.ts`。

修改：Web `hooks/useReviewActivityTracker.ts`、Mobile `features/review/hooks/useMobileReviewActivityTracker.ts`、两平台 bootstrap、local-data index、statistics projection、后台 snapshot receipt 查询与 DDL。

- `saveReviewActivity(delta, source)` 用既有 `buildReviewActiveAnalyticsEvent` 生成 allowlisted event；原 `ReviewActivityTracker` 负责采样/重试 identity。
- 只迁移 review-active v2 计时事件的 durable owner；普通 analytics 队列保留。两平台 emitDelta 现在 await 本地保存，不再把同一新事件同时放进原 analytics 队列。
- command `review.activity` 复用 `analyticsApi.batchEvents`；服务器已有 dedupe key。batch delivery proof 与统计 inclusion 仍分开。
- 本地 statistics 通过 `kind: "review"` 区分毫秒贡献，按请求 timezone 分日。
- 这**不等于** Sentence Review / Reading Review 离线作答、session/evidence 协议已经完成；那些仍属 Phase 5。

## 6. 接手后应先处理的明确缺口与待确认项

下列前两项有直接源码证据；其余是草稿整合需要闭合的边界，未通过运行确认。不要跳过它们直接进入新功能。

1. **Web Podcast session 类型未接全。** `apps/web/src/context/PodcastContext.tsx:634` 仍是 `useState<number | null>`，约 1825 行把新的 `started.session_id` 放进去。应沿 context interface / consumers 完整传播 union；不要 cast 掩盖。所有 `sessionToken` truthiness gate 也须区分 local ID。Mobile AudioService 和 core 只改了已定位的部分。
2. **本地 Podcast start 丢掉 source context。** 新 `registerPodcastActivity(...).start` 参数叫 `_playbackContext`，当前未持久化/更新原 server playback context；旧 `/session/start-v2` 曾同时做该事。需要恢复 source context / current-list / playlist/shuffle 的正确 owner，保持 local availability，不重开 V2 计时。Web 原 `toSessionPlaybackPayload` 已删除，API shared 旧实现默认 ordered，Web `orderMode` 语义也要保留。
3. **已下载/Local-Only 播放仍有旧 gate。** Web `PodcastContext` 的 `localOnlyMode` 分支仍可能跳过 tracker.start。检查 Mobile、精听、Media3 native-ledger 路径是否仍依赖数字 server session / token。已有 native catchup 稳定键队列不能和新 interval 重叠记时；未进入 local session 的原生 catchup 也需要合理统计投影，而不是“已有下载即可算完成”。
4. **Web pagehide 本地持久化不是同步保证。** local session 的 `sendBeacon` 分支只是启动异步 journal write；浏览器退出可能打断。使用已有页面生命周期和可提供的 durable owner，诚实说明 browser termination 边界；不能因为返回 true 就宣称已落盘。
5. **统计 milliseconds 的总计合并仍有余数问题。** detail 是 raw-ms 分组后 floor；overview 当前把已 floor 的 server totals 与 `floor(pending_ms/1000)` 相加，可能比合并后 floor 少 1 秒。需要传回窗口 raw review ms 或等价 precise contract，保持后端原语义。不要用浮点 guess 或改变类别规则。
6. **离线跨日期窗口语义还没闭合。** `statisticsLocalResource` 用 saved window start/as-of + 当前 dateKey；次日标 partial，但数值仍是旧边界并叠加新活动。需明确 saved-as-of 展示/coverage，并按计划处理本地窗口切换，不能把缺失历史当 0。UI 虽收到 `asOf`/`coverage`，尚未审查所有页面是否实际呈现。
7. **服务端与客户端 snapshot 效率/清理。** 服务端目前先 materialize 所有 feed group 和 receipt identities 再分页存表；检查大数据集边界。客户端旧/中断 snapshot UUID rows 暂无 GC；不能无限积累整套快照，也不能误删 pending business events。多个窗口使用相同 snapshot，禁止重复抓三份全历史。
8. **Review identity 上限不一致。** review session ID 接受 128 字符，完整 dedupe key 可超 128；snapshot receipt 支持 200，但 `LocalOperation.id` / `pendingOperation` / receipt validators 仍 128。选稳定有界 journal identity 或一致扩展，并保留服务器 exact dedupe identity。没有校验过 IPC/SQLite/IndexedDB 所有边界。
9. **scope fencing 与重试。** 已捕获 admission epoch，但需逐条核对 await 前后账户变更、旧 tracker 在 A→B→A 后重试、command 网络调用在 scope 切换时的 signal、deadline 超时后迟到本地 commit。普通 activity writer 在函数内部生成 ID；重试路径必须维持同一事实身份。
10. **Reading flush / receipt / transaction。** 300 秒以外 remainder 必须在退出时有界 drain，不能丢失；跨午夜 attribution、update_resume=false 的 anchor/revision、后台实际 commit、legacy calls 与 Desktop outbox 重复 ID 的影响待检查。`activity.ts` 的 409/403/404/410 quarantine 不等于完成域级 conflict UI。
11. **新 Podcast endpoint / response 与旧播放契约。** 目前本地 ingest response `accepted:true` 只说明本地存储，`server_total_active_seconds:0` 是兼容形状，需核对所有 `onCommitted` 消费者不得解释成服务器 proof。既有 progress mutation、completion、current activity 通知不应丢失。这里可修改草稿接口设计，不必为适配旧名字制造虚假 authority。
12. **schema、测试与文档不同步。** `packages/api/src/schema.d.ts` 未生成；新 activity/statistics/PODCAST 变更没有本轮测试源码；已有 session/mock/import/gate tests 未全面更新。生成物与 fixture 的实现工作可以做，但不能越过用户的验证执行限制。

这些都是继续实现任务，不是要求用户再次批准的清单。若某项确实需要改变已接受的产品规则，再提出具体产品决策。

## 7. 下一位的工作顺序

1. 在两个正确 worktree 读取 `git status` / `git diff` 与本文相关源码。保留所有未提交修改，不 reset/stash 掩盖它们。不要把主 checkout 的 27 个本地提交 cherry-pick 过来。
2. 先闭合 §6 的 Phase 4 集成问题，尤其 session identity/context、native ledger overlap、precision/coverage、scope fencing。当前 draft 可以重构，但要保留 event identity + 同一 snapshot inclusion 的核心契约。
3. 为 Phase 4 **编写**有意义的回归测试：重复与不同 payload 重试、receipt 与 increment 原子 rollback、lost response、late receipt、新本地活动与分页快照交错、>200 receipts、多页 interruption/410、全部类别/normal/intensive、DST/midnight/partial boundary、review subsecond fractions、跨账号、populated migration。此会话约束下不运行。
4. 更新 `local-data.md` / execution inventory 的真实实现状态，完成一个可审阅的 statistics/activity commit；不要把 source-implementation completion 写成 runtime qualification。
5. 推进剩余 Phase 5，各域沿实际入口与既有 owner 做完整迁移。具体清单见 §8。
6. Phase 6 清理替代路径、生成 API artifacts、补 paired fixture/test source、完成 owner/coverage inventory、native deferred acceptance instructions，分块提交。
7. 再推送两个 feature 分支并创建互链 PR。主 PR base 是 `dev`；Worker base 读远程确定。PR 列精确 commit、协议配对要求、未执行 checks / 未资格认证平台，不合并或部署。

提交语法（仅当该块源码实现已收敛且按授权暂缓 hooks）：

```bash
git -C C:/work/lumoralingo-local-first -c core.hooksPath=.local/deferred-hooks commit -m "<coherent change>"
```

不要为了发布 Handoff 而把尚有上述缺口的统计草稿作为完成阶段一起提交。

## 8. Phase 5/6 剩余范围：不是只剩测试

| 领域 | 必须继续的工作 / 已有 owner |
| --- | --- |
| Podcast 剩余列表 | favorites / playlist / history / downloaded metadata 的一致 ingestion、本地列表读写、幂等 set/add/remove、transcript retention/preparation；不能只缓存 feed list |
| Audiobook | saved chapter/book metadata、transcript/recent preparation、retained audio/resume；复用 download/mirror/Local-Only，不造第二个 downloader |
| PDF / comic / OCR | manifest / pages / saved OCR revision binding、nearby assets、page bookmarks；云端新 OCR 仍 capability-dependent |
| Notes / annotations | notes UUID + expected-version + 409 conflict/tombstone 的离线读写回放；冲突保留文本；PDF annotations 独立 |
| Vocabulary / wordbooks / mastery | durable list/highlight inputs、typed ordered add/remove/set、intentional removal；不能把本地编辑当成 fresh scheduling |
| Sentence Study | saved exercises/results/content、revision-aware local state/evidence/idempotent replay；不能直接把 stateReady 改 true |
| Sentence / Reading Review | queue projection、prepared content、local session/evidence 合同与可重放作答；FSRS / ratings / due date 仍 server owner。Reading server sessions 的幂等完成不等于已有离线创建协议 |
| Podcast Review | 留在 legacy content-review scheduling；复用既有 clip/upload queue，不能借任务迁入 shared FSRS |
| Preferences | `syncedPreferences` 已有 scoped pending journal；注册/修补现有 owner，别再造通用 outbox |
| Dictionary / contextual lookup / AI | installed dictionary 与输入/版本绑定的完成结果；eligible history/drafts/图像/TTS/OCR；后台准备不启动付费 provider work |
| Voice / scenario | saved history/material/draft；新云会话/评分/识别合成仍依赖引擎；需要实际读入口接入，不能只有 collection 声明 |
| Video / YouTube | 本基线没有专门 native video screen；现有扩展 activity ingestion 保留，无新 third-party downloader，不凭 backend category 宣称 native feature |
| Import / upload | 现有 originals 与 upload journal；服务端处理在线；不删除用户唯一原始文件 |
| Search / discovery | local records 的本地搜索，remote discovery 临时存储；选中实体通过可信 projection ingestion，不能宣称离线全局搜索 |
| Auth / billing / admin | retained local admission 已做源码；privileged/secret/provider action 在线；最终资格验证仍未做 |
| 清理与交付 | 旧 TTL/display gate/固定三页/screen caches 的 superseded paths、生成 API schemas、test fixtures/docs、coherent commits、push + linked PRs |

不支持的路径必须有真实 capability/security 原因，不能把“尚未实现 replay”写成永久豁免。`docs/plans/2026-10-04-local-first-execution.md` 是持续更新的覆盖账本。

## 9. 验证交给后续明确的验证会话

本实现会话没有已通过的 gate；也没有资格声称“编译成功”。只运行过读文件、源码搜索、Git 状态/历史读取和编辑/提交等工作。没有执行 tests、typecheck、lint、build、server、device、migration 或 deployment。

待允许执行后，按完整 diff 和 playbook 选 backend/SQLite/PostgreSQL、shared/API、Web/Mobile、Desktop smoke/E2E、Worker gates；不要用默认 SQLite pytest 代替 PostgreSQL transaction/migration coverage。生成 schema 也仍未完成，先完成 backend shapes 再按仓库命令生成。

必须验收：

- 普通在线浏览自然积累 → 离线 cold start，超过 24 小时/多天后仍有本地准入与内容；不以显式 audio download 作为读列表前提。
- 原生 Mobile、packaged Desktop Remote/Local-Only、浏览器中断路径；记录精确构建/commit。
- A→B→A、token expiry、logout/removal/known revocation、storage failure/quarantine/恢复、迟到回执与更晚本地编辑。
- 多于三页的 Podcast/书库本地分页；失败 head refresh 后继续浏览；saved detail 不依赖 jobs/progress HTTP 成功。
- 200/206/304、renewal/fallback、old Worker ticket rejection、marker/key/revision/ETag integrity、CORS/Vary、missing/corrupt bytes。
- Reading frozen viewport、revision changes、neighbor unit/image readiness；progress 不因 unknown local state 被写成 0。
- 完整统计快照与 exact event inclusion；>200 receipts、per-feed pages、lost response、cross-device replay、normal/intensive、DST/window/midnight/review milliseconds。
- populated DB migration、atomic failure、终止/重启与 native file durability；fresh empty DB 不能替代真实旧数据升级。

本次 self-evolution audit 没有产生可提升为长期规则的已验证新结论；未改 AGENTS，也未把未验证猜测写进长期记忆。

## 10. 可直接发给下一位的接手提示

> 请从 `C:/work/lumoralingo-local-first` 接手产品级 local-first 实现，先读 `docs/plans/2026-10-04-local-first-handoff.md`。主仓库 HEAD `09fd8df40`，统计/活动新代码仍在 dirty worktree；Worker worktree 为 `C:/work/lumoralingo-content-delivery-local-first`、HEAD `452bd92`。目标仍是完成 Phase 0–6、两个分支推送与互链 PR（主 PR→dev），不合并不部署。不要使用 SubAgents；本实现会话不要执行测试/typecheck/lint/build/服务/设备验证。先处理 Handoff §6 的具体草稿衔接问题，再完成剩余领域和生成物；不改原 checkout 或其 27 个未发布提交。用中文更新进度，准确区分源码已写与功能已验证。
