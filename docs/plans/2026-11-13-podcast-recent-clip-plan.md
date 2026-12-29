# Podcast 最近片段与 Clip 保存实施计划

**状态：已实施并完成本地四端验收，尚未部署。** 本文保留获批的目标和设计约束；第 3 节描述规划时的基础与缺口，最终实现与验收结果见第 12 节。

**目标：** 在普通 Podcast 播放中，让用户主动打开刚听过的 15 秒，查看转写、重播、查词、追问，并按需保存为现有 Podcast Review Clip。

**范围：** Mobile（Android/iOS）、Web 和 Desktop。能力受当前音源可捕获性、安装包原生能力和服务端能力约束。

## 1. 已确定的产品行为

```mermaid
flowchart TD
    A[普通 Podcast 播放，保留短音频缓冲] -->|点击最近片段| B[固定最近15秒并暂停主播放]
    B --> C[打开面板，得到正常语速音频并转写]
    C --> D[查看文字 / 点击重播 / 查词 / 追问]
    D -->|Save| E[保存同一片段的音频、文字和节目时间范围]
    E --> F[进入现有 Clip 复习流程]
```

| 项目             | 决定                                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------- |
| 触发方式         | 用户点击时才截取并转录一次；普通播放只维护缓冲，不每隔 15 秒自动转录。                               |
| 窗口含义         | 节目时间轴上的最近 15 秒，以触发时的播放位置为基准，不是墙钟经过的 15 秒。                           |
| 入口位置         | 移动完整播放器操作区，以及 Web/Desktop 底部播放器操作区，靠近 Live CC。入口图标建议用 `AudioLines`。 |
| 移动端面板       | 从底部打开 Bottom Sheet。右上角放现有 Clip 剪刀图标和 **Save**；不使用“保存为 Clip”等长按钮文案。    |
| Web/Desktop 面板 | 从侧边打开，沿用 Podcast 精听侧栏的外壳、宽度和布局，先不另做更窄或更矮的版本。                      |
| 主播放           | 打开片段时暂停；关闭面板后由用户决定继续播放，保留原有倍速和位置。                                   |
| 片段重播         | 用户点击才播放，默认正常语速 1×；片段调速与主播放器设置独立。                                        |
| 查词             | 点击转写文字中的词，复用现有阅读查词弹窗及上下文查词能力。                                           |
| 追问             | 针对本次固定片段提问，自动携带其转写和来源；建议在片段面板内展开问答区。                             |
| Save             | 保存的是当前展示的同一片段，不能重新截取“此刻最新的 15 秒”。                                         |
| 保存条件         | 有可重播音频和非空转写后才可保存。未保存的片段保持临时状态。                                         |

Save 的默认英文文案固定为 `Save`，通过项目现有 i18n 入口提供；加载、成功和失败反馈沿用现有反馈组件，不添加常驻技术说明。

### 查词浮层的含义

“词典在上层”指显示在最近片段面板前面，不是从屏幕顶部滑入。

- 移动端复用 `DictionaryModal` 的现有呈现与底部动效。词典打开时，底下的最近片段面板保留，不切换成另一页。
- Web/Desktop 复用 `WordInspector`，显示在最近片段侧栏前面。
- 返回、Escape、遮罩和手势优先关闭当前最上层。关闭词典后回到原片段，保留文字、滚动位置、片段播放位置和保存状态。
- 查词与片段问答分别持有自己的会话；关闭词典只取消词典请求，不清空片段问答。
- 片段重播、词典发音和其他短音频遵循现有播放互斥规则；不要为播放片段替换主 Podcast 音源或 seek 主播放器。

## 2. 首版边界

首版固定 15 秒，不增加自动轮询转录、自动 30 秒回退、拖动裁剪、整集转写或整集字幕修复。片段可以从句子中间开始，不调用精听 Clip Planner 扩展或合并时间范围。

不要求节目已下载，也不要求整集已有对齐字幕。不重新下载原集来获得当前片段，不改写节目字幕、字幕偏移或当前精听 Clip 的生成规则。

沿用现有词典、学习状态和 Clip 复习体系；不另建词典界面、长期聊天历史或新的复习调度器。语音输入和原生采集框架重构不属于本计划。

## 3. 当前基础与缺口

| 当前基础                                                              | 实施时要补齐的内容                                                       |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 普通播放已有最近 PCM 捕获，快照包含真实音频字节。                     | 把一次快照保留成完整的临时片段，不在转写完成后只留下文字。               |
| `usePodcastRecentTranscription` 已能显式提交最近窗口。                | 接入统一音频准备、面板生命周期、重播和 Save；复用已有账户/请求失效保护。 |
| 最近转录使用 Fun-ASR，不依赖整集字幕。                                | 同一份准备后的 PCM 同时用于识别、面板播放和保存。                        |
| 现有资产服务接受已裁好的 WAV，并规范化为 M4A。                        | 上传当前快照封装出的文件，不走整集下载和裁剪器。                         |
| 当前 Clip 创建来自 Plan；入口要求完整对齐字幕，Planner 可能改变区间。 | 增加固定窗口直接创建 Clip 的路径。不能只给现有 Plan 加一个按钮。         |
| `PodcastReviewClip.plan_id` 当前非空。                                | 显式支持最近片段来源，并迁移关联约束，保留已有 Plan Clip 行为。          |
| 词典已有场景追问。                                                    | 整段追问需要独立的片段上下文适配；不能假造一个单词来复用词典会话。       |

## 4. 一个固定片段作为共享状态

建议在 shared 层建立小型 `RecentPodcastSegment` 状态与 view model，由普通播放 owner 提供快照，界面只消费它。

片段至少持有：

- `captureId`：每次用户触发生成一次，重试和保存期间不变。
- 账户与 backend runtime 身份、episode ID、音源身份及失效检查。
- 固定的节目起止时间、捕获时倍速、采样格式、实际样本数及捕获时间基准。
- 原始快照 PCM，以及准备后的正常语速 PCM。
- 转写、片段重播状态、独立问答会话、保存任务身份及状态。

行为约束：

1. 捕获、暂停与取播放位置必须形成一致的窗口；异步等待不能把终点偷偷移动到请求完成时。
2. 捕获阶段要求当前连续缓冲有效。seek、变速、丢包或音源切换造成的不足不能用旧音频拼接或补零冒充完整窗口。
3. 成功冻结后，播放器同一音源内的进度或倍速变化不改变片段；不得用之后的主播放倍速决定还原比例。
4. 切换账户、backend、节目或音源时，关闭面板并丢弃旧异步结果。已持久化的上传任务继续服从其原有账户作用域。
5. 重试转录使用同一份捕获；想换片段需要新的显式触发。
6. 关闭面板取消尚未完成的识别/问答，停止片段播放器，释放临时 URL/文件和内存。已交给持久上传队列的文件由队列接管。

处理状态保持简单：捕获中、准备/转录中、可用、缓冲不足、无语音、错误。保存状态单独管理，避免保存重试重新触发识别。`Saved` 不能用于表示仅创建了 `awaiting_upload` 行。

## 5. 统一正常语速音频

### 决策与验证依据

编码格式目前已经统一为 PCM16 little-endian、16 kHz、单声道；本次新增的是语速处理。

- Native 变速前 PCM 通常已经是正常语速：主播放器即使是 1.5×，也不能再把这份 PCM 放慢。
- Web/Desktop 当前捕获在播放变速之后：节目 15 秒在 1.5×、2×、3× 时分别形成约 10、7.5、5 秒 PCM。
- 用保音调变速恢复正常语速的方案已在真实 Chrome/Electron 捕获、资产保存和 1×重播中验证可行。
- 还原不是无损逆变换。实际 Fun-ASR 的短样本对照中，1.5×基本持平，2×/3×有小幅改善，0.75×有反例。统一语速的明确收益是共享处理约定，不能承诺每段识别更准。

这些结论用于指导实现，不能替代实施后的原生设备、完整界面和线上音源验证，也不意味着所有识别模型表现相同。

### 建议的准备位置和契约

优先在现有最近转录服务中集中准备音频，复用后端 FFmpeg 和受限 worker，避免为 Mobile/Web 分别引入编码或变速依赖。

1. 新入口提交原始快照 PCM、固定节目区间和必要的捕获时钟元数据。
2. 根据捕获阶段以及“节目时长 / 实际 PCM 时长”校验有效速率，不能单独相信当前播放器倍速。已是正常语速的输入直接通过。
3. 需要处理时，使用保音调变速，比例为有效速率的倒数。FFmpeg `atempo` 单级最小值为 0.5，超过 2×的恢复需要串联滤镜。
4. 准备一次正常语速 PCM，把它交给现有 Fun-ASR，再将转写和同一份准备后 PCM 返回客户端。
5. 客户端从该 PCM 生成重播/保存所需 WAV；服务端仍用现有资产流程生成复习 M4A。

首选扩展现有 `transcribe-recent`，以明确的可选请求能力开启“返回准备后音频”的新契约，并扩展 capability。返回类型需包含准备后的 PCM、实际音频时长和原节目区间。字段名在 Pydantic 中统一确定，再生成客户端类型。旧请求和 `align-transcript` 的时间映射语义不能被顺带改变。

约 15 秒的 PCM 是有界小载荷，可以一次返回；本计划不引入临时媒体服务器、服务端草稿资产或任意 URL 音频处理接口。未点 Save 前不创建持久 Clip/Asset。

还原后长度可能与节目区间有少量差异，保留实际时长并沿用资产校验，不能修改区间来伪装一致，也不能放宽校验以接受 5 秒原始倍速文件冒充 15 秒。

准备与识别共享明确的请求总超时、取消和资源上限。能力检查需区分捕获、识别、新响应契约及必要的变速工具是否可用；不支持时给出可操作反馈，不能把未还原音频标成 1×。

## 6. 面板、查词与追问

### 面板接入

- Mobile 在普通 `app/podcast/player.tsx` 播放界面接入口，复用项目现有 Bottom Sheet 基础设施，右上角使用 `Scissors + Save`。无需为了此功能引入新的 Sheet 库。
- Web/Desktop 以 `StudyBasketPanel` 的侧栏外壳为参考：当前桌面宽度 `w-72`（18rem）、`max-w-[90vw]`、靠右、处理 Desktop 标题栏上边距。复用样式/外壳，不混入 Study Basket 数据状态；窄视口沿用其响应式约束。
- 保留单一普通播放 owner；打开面板不创建第二个整集播放器，也不从零开始采集历史。
- 重播使用独立短音频实例，默认 1×，音频就绪后才可点播放。

### 点击查词

复用 `useWordExplainer().openLookup({...})`，传入显式 `sceneKind: podcast`、点击词、所在转写句、节目来源、当前捕获 locator 和有界上下文。

只使用本次转写，遵守现有 Podcast 上下文最多 7 个 snippet、总字符预算等限制。没有整集字幕时，不伪造整集 segment index 或逐词时间；可以使用本地文本定位，并把已知时间明确限定为整个捕获窗口。

Mobile 复用 `DictionaryModal`，Web/Desktop 复用 `WordInspector`。当前 Desktop 词典层级高于精听侧栏；Mobile 还要验证 native Modal 的实际呈现层级，不能只设置一个更大的 z-index。必要时调整呈现宿主来复用现有词典内容和动作，不重写词典。

### 整段追问

片段问答的 owner 是 `captureId`，不依赖用户先选择某个词，也不附着在词典弹窗的开关上。

当前 `ContextualLookupTarget` 面向单词/短语且限制 200 字符，因此不能把整段转写塞成假词条或截断成一个词典 target。建议增加薄的片段会话适配与明确请求 schema：节目身份、固定区间、有限长度转写、问题、历史和语言设置。

复用现有对话 reducer、SSE 传输、轮次限制、重试/取消和流式呈现逻辑中与词典无关的部分；片段提示词说明上下文只来自当前片段，不虚构整集前后内容。后端 LLM 调用通过共享 `llm_service`。

会话仅在当前面板内保留；关闭或切换片段后取消、清空。词典内针对某个词的追问继续使用原词典会话，两者不串历史。

## 7. 从片段直接保存 Clip

### 创建和数据模型

固定窗口创建入口为 `POST /api/podcast-review/episodes/{episode_id}/recent-clips`，与现有 Plan 创建路径独立。

输入至少包含稳定 `captureId`/幂等键、固定节目区间和当前转写。验证当前账户、节目可访问性、有限的 15 秒区间和非空文本；不调用要求完整对齐字幕的 `get_episode_for_review`，不运行 Planner。

数据模型首选方向：

- 在 `PodcastReviewClip` 显式区分 `plan` 与 `recent_capture` 来源。
- 将 `plan_id` 改为可空，并用来源约束保证 Plan Clip 仍必须关联 Plan；最近片段 Clip 不制造虚假 Plan。
- 老数据回填为 Plan 来源，保留现有精听流程、删除关系和复习逻辑。
- 利用现有账户内唯一 `clip_key`，为最近片段建立独立命名空间和稳定捕获键；`candidate_key` 同样使用最近片段命名空间，不冒充 Planner 候选。
- 最近片段按手动保存处理（`is_manual=true`）；`score=0` 表示未经过 Planner 评分。没有相邻文本时上下文为空，不伪造整集字幕或行为证据。
- 同一幂等键重试返回同一个 Clip；若负载不一致则拒绝，不覆盖已保存文本、音频或复习状态。

需要 Alembic 迁移，并审查所有假设 `plan_id` 必有值的查询/序列化，包括 inventory、local prepare、复习 session 和详情读取，避免只打通创建接口。回退迁移不能静默删除最近片段 Clip；无法无损回退时应明确拒绝。

### 上传与重试

继续采用“创建 `awaiting_upload` Clip → 上传音频 → `ready_new`”的现有状态路径，复用 `PUT /api/podcast-review/clips/{clip_id}/asset` 和托管资产服务。

1. 用户点击 Save 后，先在账户作用域内持久化当前准备后 WAV、冻结的创建负载和幂等键。
2. 创建 Clip，持久化返回的 ID，再把同一文件交给上传队列。
3. `source_sha256` 是实际上传 WAV 字节的哈希，不是原集 URL、原集文件哈希或转码后的哈希。
4. 服务端成功关联资产后显示保存成功；仅在本地排队时使用待同步反馈，上传失败可显式重试。
5. 重复点击、断网、进程重启或重入均复用同一任务，不重新截取、不重新识别、不重复创建。

扩展现有队列以接受已准备好的文件/Blob，跳过 `exportDownloadedPodcastClip` 和 Web 整集 cutter。Mobile 的旧裁剪路径只支持已下载 Android 音源，不应成为新入口的门槛。

上传队列只拥有待提交文件；完成后的复习音频仍由现有 retained-audio owner 管理，不能把 outbox 当作复习缓存。所有任务受账户和 backend runtime 隔离。

## 8. 异常和生命周期验收约定

| 场景                               | 期望行为                                                       |
| ---------------------------------- | -------------------------------------------------------------- |
| 尚未积累连续 15 秒，或刚 seek/变速 | 提示继续播放后重试；不提交 ASR，不使用不连续内容。             |
| 音源不可捕获、旧原生包或旧服务端   | 使用 capability 给出明确可用性；不影响普通播放和 Live CC。     |
| 转录无语音                         | 展示空结果反馈，Save 不可用，不保存空白 Clip。                 |
| 准备/ASR 失败或超时                | 可重试同一快照；保留固定区间，不自动触发整集转写。             |
| 查词打开/关闭                      | 词典按现有方式显示在面板前面；返回只关闭顶层，原片段状态保留。 |
| 追问流中关闭面板                   | 取消请求并拒绝晚到 chunk；重新打开不恢复旧会话。               |
| 切换账户、节目或音源               | 旧片段和临时请求失效；上传任务不得以新账户发送。               |
| Save 已创建 Clip，但上传中断       | 原任务和幂等键可恢复；不把待上传 Clip 当作已可复习。           |
| 主播放原为 1.5×                    | 片段默认 1×；关闭面板后主播放器仍保留 1.5×，不自动恢复播放。   |

## 9. 实施阶段

| 阶段          | 工作                                                                                              | 完成条件                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| A：契约与状态 | 定义固定片段和失效边界；确定准备音频响应、直接创建 Clip、片段问答的 Pydantic 契约；更新生成类型。 | 后续模块不再依赖整集字幕、当前变化中的播放位置或伪造词典 target。         |
| B：音频与转录 | 接好捕获时钟判断、受限变速准备、Fun-ASR、同一 PCM 返回及共享 hook。                               | Native 原速直通；Web/Desktop 变速后正确准备；取消和重试始终对应同一快照。 |
| C：面板与查词 | 普通播放器入口、Mobile Sheet、Web/Desktop 侧栏、1×重播和现有词典浮层。                            | 布局符合已确认样式；关闭词典能回到原片段；主播放 owner/倍速不被替换。     |
| D：片段追问   | 有界片段上下文、问答适配和面板内呈现。                                                            | 无需先选词即可追问；不读取整集全文，不与词典会话串线。                    |
| E：Clip 保存  | 数据迁移、固定窗口创建、准备文件持久化及上传队列接入。                                            | 无整集字幕/下载的节目也可保存；重试不重复；成功 Clip 可进入现有复习。     |
| F：完整验收   | 聚焦回归、实际设备/浏览器交互、完整创建上传读取复习链。                                           | 下述关键验收通过；更新相应 playbook 中“入口暂时移除”等过期描述。          |

各阶段先审查已有覆盖，补最小可靠层的独立行为测试，不强制逐条红绿循环，也不为纯显示细节重复建立测试框架。

## 10. 代码入口与维护文档

| 范围                 | 主要入口                                                                                                                                                                                                                                                                                                              |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mobile 普通播放      | [player.tsx](../../apps/mobile/app/podcast/player.tsx)、[PodcastPlayerPlaybackSurface.tsx](../../apps/mobile/src/features/podcast/PodcastPlayerPlaybackSurface.tsx)                                                                                                                                                   |
| Native 最近音频      | [AudioService.ts](../../apps/mobile/src/services/AudioService.ts)、[recentPodcastPcm.ts](../../apps/mobile/src/services/recentPodcastPcm.ts)                                                                                                                                                                          |
| Web/Desktop 普通播放 | [PlayerBar.tsx](../../apps/web/src/components/podcast/PlayerBar.tsx)、[PodcastContext.tsx](../../apps/web/src/context/PodcastContext.tsx)                                                                                                                                                                             |
| Web 捕获与侧栏参考   | [recentPodcastAudio.ts](../../apps/web/src/views/player/recentPodcastAudio.ts)、[PlayerPanels.tsx](../../apps/web/src/views/player/PlayerPanels.tsx) 的 `StudyBasketPanel`                                                                                                                                            |
| 共享识别与 API       | [usePodcastRecentTranscription.ts](../../packages/shared/src/hooks/usePodcastRecentTranscription.ts)、[podcast.ts](../../packages/api/src/endpoints/podcast.ts)                                                                                                                                                       |
| 识别后端             | [podcast_alignment_schemas.py](../../app/models/content/podcast_alignment_schemas.py)、[podcast_alignment_routes.py](../../app/api/routers/content_interfaces/podcast_alignment_routes.py)、[alignment_service.py](../../app/services/content/podcast/alignment_service.py)                                           |
| 词典和会话           | [useWordExplainer.ts](../../packages/shared/src/hooks/useWordExplainer.ts)、[contextualLookup](../../packages/shared/src/contextualLookup/)、[DictionaryModal.tsx](../../apps/mobile/src/components/DictionaryModal.tsx)、[WordInspector.tsx](../../apps/web/src/components/reading/WordInspector.tsx)                |
| Clip 模型与服务      | [podcast_review_orm.py](../../app/models/learning/podcast_review_orm.py)、[podcast_review_schemas.py](../../app/models/learning/podcast_review_schemas.py)、[podcast_review_service.py](../../app/services/learning/podcast_review_service.py)、[podcast_review.py](../../app/api/routers/learning/podcast_review.py) |
| 音频资产             | [managed_podcast_review_assets.py](../../app/services/learning/managed_podcast_review_assets.py)、[podcast_review_asset_preparation.py](../../app/services/learning/podcast_review_asset_preparation.py)                                                                                                              |
| Clip API 与上传队列  | [podcast-review.ts](../../packages/api/src/endpoints/podcast-review.ts)、[Mobile queue](../../apps/mobile/src/features/podcast/podcastClipUploadQueue.ts)、[Web queue](../../apps/web/src/utils/podcastClipUploadQueue.ts)                                                                                            |

实施对应模块前读取其维护约束：[Podcast runtime](../playbooks/podcast-system-runtime.md)、[Contextual lookup](../playbooks/contextual-lookup.md)、[API client](../playbooks/api-client.md)、[S3/storage](../playbooks/s3-storage-foundation.md)、[Local data](../playbooks/local-data.md)、[Mobile architecture](../playbooks/mobile-architecture.md)、[User-facing feedback](../playbooks/user-facing-feedback.md)、[Internationalization](../playbooks/internationalization.md)。修改 Mobile/backend 时还需遵循各自的 `AGENTS.md`。

API schema 从 Pydantic 开始，执行 `pnpm turbo gen:types` 后客户端才使用新类型，不手改生成文件。

## 11. 最小验证与完成标准

### 自动化

- 共享状态：捕获一次；重复点击不重复请求；转录/查词/重播/保存绑定同一片段；关闭和账户切换拒绝晚到结果。
- 音频：原速 PCM 字节直通；变速前 Native PCM 不因主播放 1.5×而被二次放慢；Web 后变速恢复覆盖至少 1.5×、2×和 3×串联路径；不连续窗口拒绝。
- API：新旧最近转录契约及对齐契约隔离；准备后 PCM 确实传入 ASR；响应音频与保存输入一致；超时、空文字和取消可控。
- Clip：无整集字幕可创建固定窗口；幂等重试/冲突、错误账户、数据迁移和已有 Plan Clip 回归；不得为接受倍速原始文件而放宽时长校验。
- 上传：进程重启、断网、重复上传、ready 状态与失败恢复；已排队文件不会被面板关闭删除。
- UI：右上角 Save、当前精听侧栏外壳、词典叠层和返回优先级、空/错/加载状态；普通播放不自动转录。

优先扩展现有覆盖：`usePodcastRecentTranscription.test.tsx`、`recentPodcastAudio.test.ts`、`AudioService.liveCaptions.test.ts`、`test_podcast_review_asset_preparation.py` 和 `test_managed_podcast_review_assets.py`。当前测试中有“最近转录入口暂时不存在”的断言，需要随新契约明确调整，不能保留矛盾断言或整体跳过相关测试。

### 运行时

- Android 与 iOS 各验证一次真实 native 捕获、Bottom Sheet → 查词 → 返回片段，以及 Save 后读取；旧包能力缺失单独验证，不以 Web 测试替代。
- Web 和实际 Electron 各验证入口、同款侧栏、词典浮层与 1×重播；覆盖当前可捕获音源，并确认不可捕获来源不会导致普通播放静音。
- 用实际配置的 Fun-ASR 完成一个有界片段流程；CI 单元测试使用受控 provider，不要求每次重复外部实验。
- 至少完成一次真实“普通播放捕获 → 转录 → Save → 上传 → 私有读取 → Clip 复习”链路，而不是仅创建 fixture Clip 后上传。

按[后验验证](../playbooks/post-change-verification.md)、[前端/移动测试](../playbooks/frontend-mobile-testing.md)、[后端测试](../playbooks/backend-testing.md)选择变更范围内的检查。实现此计划前的音频实验只证明技术可行性，不等于上述功能验收已经完成。

## 12. 实施与验收结果

阶段 A–F 已完成。最终实现使用固定 `captureId` 与音频快照，扩展最近转录的准备后 PCM 契约，提供独立片段问答、Mobile Sheet、Web/Desktop 侧栏和账户作用域持久上传。迁移 `a53c81e7d902` / Desktop local schema 38 支持 `recent_capture`，保留 Plan Clip 约束。维护说明已更新至 [Podcast runtime](../playbooks/podcast-system-runtime.md#recent-audio-transcription-during-normal-playback)。

| 平台    | 实际验证与结果                                                                                                                                                             |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Android | RMX3478 / Android SDK 36 物理设备：普通播放 1.5×、固定 15 秒、真实 Fun-ASR、Sheet 与词典返回、独立 1×重播、Save、私有音频读取及哈希校验通过；关闭后主播放暂停且保留 1.5×。 |
| iOS     | iPhone 17 Pro / iOS 26.5 模拟器：重建并安装含 recent-PCM 能力的原生包后，捕获、转写、词典叠层、整段追问、1×重播、Saved、私有音频读取和主播放状态验证通过。                 |
| Web     | 真实 Chrome：普通 1.5×播放 → 转写 → Save → 上传 → 私有读取 → Podcast Review 1×重播完整链路通过；侧栏、词典及整段追问通过；390×844 窄屏面板的按钮命中和关闭通过。           |
| Desktop | 实际 Windows Electron shell：侧栏及标题栏边距、词典、追问、Save、独立 1×重播通过；关闭前后主音源、位置、1.5×倍速及暂停状态一致。                                           |

实施后的聚焦验证覆盖音频准备、新旧 API 契约、迁移、Clip 幂等及资产冲突、上传队列、共享状态、短音频互斥、播放器和 i18n；Mobile/Shared/Web 类型检查通过。实际验收中修复了 Android 暂停导致冻结捕获误失效、原生重播使用只读属性、首次音频上传冲突和窄屏面板被播放器浮层遮挡的问题。

这些结果来自实际运行时交互与断言；未完成一套连续两轮通过的可复用全流程 E2E 测试。浏览器资格范围是可读取的代理/缓存/下载音源，直接跨域音源仍按能力返回不可捕获；iOS 需要含原生补丁的重建安装包。未执行生产部署。原始证据与失败尝试保留在本地忽略目录 `docs/reports/2026-11-13-podcast-recent-clip-verification/implementation-acceptance.md`，不作为新克隆的维护依赖。
