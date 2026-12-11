# Assistant Lab 学习上下文与工具设计

设计和实施以 `dev` 的 `98709229d` 为盘点基线，原有 14 项工具来自 `4024923f3`。本次补齐 20 项工具和学习页面上下文，实际结果见末尾的双端验收矩阵。

## 目标与范围

完善 Assistant Lab 当前展示的全部工具，并让助手读取学习者实际产生的上下文。在学习页面唤起助手时，助手能识别当前页面和学习位置，按需追溯用户的历史学习活动和对应源内容。各客户端按约定协议实现和扩充能力。后端按需提供已鉴权的查询和 Gemini 工具接入。沿用现有业务数据的归属，使页面、工具执行和 Gemini 会话可以分别演进。

本次交付聚焦采集、读取、定位和提供结构化结果。将学习信号整理成自然语言的脚本可在后续迭代。工具开关决定能力在会话中是否可用，以及其对应上下文能否发给 Gemini。

| 能力 | 可观察的预期结果 |
| --- | --- |
| 现有 Lab 工具 | 逐个调用现有 14 项能力，按实际数据和设备状态修复失败、错误定位或缺少前置条件反馈的路径。 |
| 阅读高亮 | 查询最近和全部高亮，按来源类型识别真实高亮文本，找到书籍、章节与包含它的句子。 |
| 章节定位 | 用句子定位到具体章节和段落，可取前后片段，也可遍历指定章节的全部片段。 |
| 当前页面 | 从学习页面唤起后，识别页面、当前资料、位置或可见选区，以及相关学习动作。补齐现有实际页面的学习上下文缺口。 |
| 查词与复习 | 从账号查词历史读取最近查词、查词次数排行和当前到期应复习的词。返回与来源、时间和计数口径对应的证据。 |
| 播客学情 | 查到已有收听历史的节目、剧集、收听时间与位置。转录存在时能定位并读取该处转录。 |
| 选择性启用 | 已启用、当前可用、账号有权读取的工具可以参与。关闭后，声明、调用和对应的自动上下文都被过滤。 |
| 真机闭环 | 本地 Desktop 和 ADB 物理 Android 用同一个本地开发账号和后端。以代表线上工作流的本地学习数据独立建立对照，走真实 Gemini Live 调用链，修复后复验。 |

## 现有 Lab 与 Gemini 工具协议

`0fb5864d7` 定义 v2 协议，`d24753777` 接入自建后端会话，`3ed431926` 增加共享客户端运行时，`e2b2ff8f8` 和 `a3a55b7ca` 接上 Web/Desktop 与 Mobile 页面。`e6c3df117` 增加本地 fixture，`f0188fec9` 记录操作流程。`4024923f3` 把工具扩至 14 个并增加选集、开关搜索和脱离 Gemini 的工具试跑。 [Voice Integrations](../playbooks/voice-integrations.md#development-live-assistant-protocol-v2)

### 基线中的 14 项工具

盘点时，两端默认勾选全部工具。能否执行还取决于当前选中的资料、播放器实际状态和已返回的结果。Desktop/Web 使用 Lab 自带的 HTML 播放器，Android 用 Lab 自带的 Expo Audio 播放器。 [工具清单与客户端执行接口](../../packages/shared/src/assistant/domain.ts) · [场景和具体执行](../../packages/shared/src/assistant/lesson.ts) · [Desktop 播放器](../../apps/web/src/features/assistant/LessonWorkbench.tsx) · [Mobile 播放器](../../apps/mobile/src/features/voice/components/LessonWorkbench.tsx)

| 工具 | 执行端 | 当前行为和验收依据 |
| --- | --- | --- |
| `device_context` | 客户端 | 读设备平台、时钟、IANA 时区、应用语言。与系统和应用当前设置比对。 |
| `read_context` | 客户端 | 读 Lab 当前句子、播放器状态及最多五条转录。现有选区固定为 `null`。需接入真实来源页并验收切换、空状态和开关。 |
| `play`, `pause` | 客户端 | 从已就绪的播放器观察开始/暂停后的状态及位置。 |
| `previous_sentence`, `next_sentence` | 客户端 | 移动到加载的前一句或后一句，或者定位到实际转录对应的播放位置。检查首末句。 |
| `seek`, `set_speed` | 客户端 | 定位到秒数或把速度设为 0.5–2 倍，等待实际位置或速度成立。 |
| `repeat_segment` | 客户端 | 复播会话已经确认的指定片段，片段最多 30 秒，确认实际停止位置。 |
| `lookup_word` | 客户端 | 校验词在当前句，查询已就绪、可分发的真实词典，返回词义和词典来源。 |
| `save_word` | 客户端 | 将当前词写进播客剧集的 Study Basket，重新打开词表核对已保存。用可写验收数据测试相同词的重试。 |
| `open_destination` | 客户端 | 在 Lab 内打开前一工具提供的段落或统计结果。独立按来源、版本、句索引和引文核对段落，或重新查询区间报表。 |
| `find_highlight` | 后端 | 查询已同步的 Reading Review 条目。Lab 的工作区查询最多八条，空搜索按工作区排序。自建 v2 的空搜索尝试返回一个近期条目。需要真正的最近和全部高亮、章节信息及分页。 |
| `recorded_study_time` | 后端 | 查询过去一年内至多 31 天、按指定 IANA 时区和含首尾的区间统计的学习秒数。用独立报表核对。 |

本地试跑直接使用客户端执行接口，后端读走 `/_fixture/assistant/v2/query`。当前页面的真会话走 `/_fixture/assistant/v2/live`，同样使用真实数据。`/_fixture/assistant/v2/ws` 是脚本供应方，旧 `/_fixture/assistant/v2/chat` 使用真实 Gemini 配合合成服务端数据。正式的开发态 `/api/assistant/v2/*` 自建后端路由由 `LIVE_ASSISTANT_DEV_ENABLED` 和 `USAGE_ENFORCEMENT=self_hosted` 共同启用。 [Lab 接线](../../packages/shared/src/assistant/lab.ts) · [Fixture 路由](../../scripts/serve_assistant_fixture.py) · [自建路由](../../app/api/routers/voice_interfaces/__init__.py)

会话通过已鉴权的 WebSocket 报出客户端所选且可用的工具和版本，后端用可信目录生成 Gemini 函数声明。Gemini 发起调用后，后端校验参数和已确认目标，执行本地查询或将 `tool.call` 发给客户端。结果以原 Gemini 调用 ID 作为 `FunctionResponse` 返回。客户端用会话回执去重，重连对账沿用原工具选择。严格的 Pydantic 联合类型和生成的 TypeScript 类型、运行时校验器均需识别新增工具。v2 客户端与服务端版本不匹配时应只协商双方支持的能力。 [协议模型](../../app/models/assistant/__init__.py) · [工具目录](../../app/services/assistant/catalog.py) · [会话分发](../../app/services/assistant/session.py) · [Gemini 适配](../../app/services/voice/realtime_conversation/assistant_gemini.py)

盘点时，开关在连接时锁定，会话允许场景可用性在初始集合内变化。客户端 `sceneContext()` 只过滤 `actions`，句子、来源、时区和播放器仍可经场景更新提交。`Select none` 也会出现这个问题。本次实现补齐会话两端的字段投影，真机验收核对了空工具声明、可用性变化和重连。 [客户端控制器](../../packages/shared/src/assistant/controller.ts) · [Gemini 适配](../../app/services/voice/realtime_conversation/assistant_gemini.py)

## 学习上下文来源与缺口

### 当前页面与短期学习活动

使用现有 Current Activity Context 作为来源页的上下文读模型。它提供 `ongoing.primary`、小范围 `companions`、近期确认动作和学习模式、来源和新鲜度。可用于识别前台阅读时仍在后台播放的节目，以及最近的查词和回放。短期确认动作最长保留约五分钟。跨天历史和排行需要使用各域持久化记录。 [运行时](../../packages/shared/src/currentActivity/store.ts) · [现有序列化](../../packages/shared/src/currentActivity/serialize.ts) · [架构与接入约定](./2026-08-24-current-activity-context-architecture.md)

| 学习页面 | 已有信息与需要补齐的来源 |
| --- | --- |
| Reading、阅读复习与 Sentence Study | 两端已有资料、位置及学习动作。补齐当前可见句子、选区或词、书籍与章节定位，按现有遮罩与可见状态投影。 |
| 正常播放和精听 | 两端有应用级播客和有声书播放及精听状态，可读当前资料、游标、附近片段和已确认动作。补齐 Android 普通播放页面的剧集变更、移动端有声书前台资源、精听遮罩、循环范围及 Study Basket 可见状态。 |
| PDF、漫画 | 两端已有阅读器上下文。可沿用已显示的页码及区域确认相应文字，使用源版本、页码和区域定位。 |
| 复习、查词、语音 | 复习和伴随查词已有部分上下文，移动端有语音练习数据。补齐独立词典、播客剪辑复习的活动对象，以及尚未接入的前台学习状态。 |
| 首页、书库、播客/有声书/漫画浏览、统计及设置 | Desktop 有语义路由映射及多个细粒度页面来源。Mobile 有路由兜底和部分内容详情来源。先保证各相关路由有稳定页面标识，并给能定位学习资料的页面提供实际条目或分类信息。 |

Desktop 复用 Web renderer 的生产者。Mobile 在页面失焦时会撤销细粒度活动。学习页面上的助手使用保持来源页挂载和焦点的常驻宿主。会话可收起，让用户继续滚动、选词、浏览或切换内容，并在同一会话中更新来源。各次读写绑定发起时的账号、后端和运行时，切换账号、后端、退出或结束会话时失效。Web/Desktop 的认证切换处也需要使旧的上下文失效，尤其是 A→B→A。 [Web 路由表](../../apps/web/src/currentActivity/productActivityRoutes.json) · [Mobile 焦点处理](../../apps/mobile/src/currentActivity/useFocusedActivitySource.ts) · [Mobile 作用域重置](../../apps/mobile/app/_layout.tsx) · [认证运行时](../../packages/api/src/auth.ts)

### 高亮、章节与邻近文本

- 从 Reading Review 获取已登记的词、短语和句子、上下文、`enrolled_at` 和材料版本。工作区 `/api/review-workspace/{entries,tasks,units,books,sources}` 已有来源、章节和游标。书名、章名可通过 `SourceItem`、`SourceItemUnit` 补齐。用按登记时间倒序的分页支持最近或全量遍历。现有工作区还受活跃复习计划过滤，全量读取需从仍留存的真实高亮来源投影。 [工作区契约](../../app/models/learning/review_workspace_schemas.py) · [工作区投影](../../app/services/learning/review_workspace_service.py) · [阅读目标模型](../../app/models/learning/reading_target_review_orm.py)
- 阅读目标按章节、句索引和词项等字段归并，同一句的相同词可能对应多个位置。返回已确认的高亮文本、含它的句子、来源类型和版本。保留已保存的范围，只有唯一匹配时才能从旧记录补出范围，重复匹配标为位置不确定。阅读状态会组合查词和 Sentence Study 证据。带引文的 Content Notes 和 PDF 框选标注有各自的存储和坐标，把它们的来源明确返回。现有代码未证实普通 EPUB 任意拖选都已保存为历史记录，按实际行为决定是否在原操作增加记录。 [阅读状态](../../app/models/content/reading_cache_schemas.py) · [笔记锚点](../playbooks/content-notes.md) · [PDF 标注](../../app/api/routers/content_interfaces/content_annotations.py)
- 用版本化地址 `source_id`、`revision`、从 0 开始的 `sentence_index` 和原句核对位置，并返回书与章节标识。EPUB 的 `source_id` 指向章节；句索引只在该章节和内容版本内有效。旧记录可使用 `/api/content/progress/resolve` 尝试迁移，并按当前章节原句重新核对。`/api/content/reading/core?source_id=…&include_sentences=true` 提供完整章节、内容块和句子。用同一读取能力提供指定句子的窗口或完整章节的连续分页，能拿到最后一页，也能识别章节已变更和不可访问。 [EPUB 身份与版本](../playbooks/content-protocol-epub.md) · [地址解析](../../app/api/routers/content_interfaces/content_progress.py) · [章节读取](../../packages/shared/src/clientCache/resources/readingCore.ts)

### 最近查词、查词次数和到期复习

- `word_activity` 复用浏览器插件和 App 的账号查词历史。最近查词直接使用 `/api/vocabulary/logs`，按末次查词时间与日志 ID 翻页，返回词、原句、来源和 `lookup_count`。排行在同一份日志上按词汇总 `lookup_count`，可按来源或索引中的整书过滤。同一词、来源和原句在 60 秒内重复查词时沿用原记录，计数和末次查词时间保持原值。Reading 的本地 `reading.lookup` 证据经现有学习同步入口写入。 [查词接口](../../app/api/routers/learning/vocabulary.py) · [归并与排行](../../app/services/learning/vocabulary_lookup_service.py) · [本地证据同步](../../app/services/learning/local_learning_service.py)
- 复用 Reading Review 的任务和 FSRS 调度。到期需要 `active`、`due_at <= now` 和任务可用，词查询保留 `kind=word` 以及原目标 ID、来源和到期时间。若同一个词有多个上下文目标，按词展示时保留这些目标的引用。新加入且未到期的目标有独立语义。 [复习任务契约](../../app/models/learning/review_workspace_schemas.py) · [到期状态投影](../../app/services/learning/review_workspace_service.py)

### 播客历史和转录

- `PodcastEpisodeProgress` 按账号和剧集保留播放游标、更新时间和独立完成状态。`PodcastListeningSession` 还保留收听模式、会话时间和末次位置，`content_activity_daily` 提供按剧集、模式和日期的学习时长。活动时长与播放位置是不同的事实，回退重听时游标可以减小。 [数据模型](../../app/models/content/podcast_orm.py) · [运行契约](../playbooks/podcast-system-runtime.md#progress-authority)
- Lab 的选集使用继续收听、收藏和关注列表。`GET /api/podcast/recently-played` 的当前查询要求仍订阅、未完成且有可继续的播放位置。要覆盖已完成、多次收听及取消订阅后仍留存的记录，应在已有进度和收听活动模型上加账号范围的分页查询。返回剧集、节目、时间、位置、状态和可用的转录版本。 [现有查询](../../app/services/content/podcast/podcast_playback_state_service.py) · [Lab 选集](../../packages/shared/src/assistant/useLabEpisodes.ts)
- `/api/content/player/podcast/{episode_id}` 已返回版本化的转录和有起止时间的片段。用前台播放器或历史收听位置定位时窗，保留时间范围和片段顺序。可读取未播放过但当前账号有权访问且有转录的剧集，历史列表和内容读取各自按实际权限检查。缺失转录时返回可解释的状态，剧集简介始终标记为简介。 [播放器查询](../../app/api/routers/content_interfaces/content_player.py) · [客户端缓存](../../packages/shared/src/clientCache/resources/playerCore.ts)

## 接入方案

- 保留 Assistant v2 的能力协商、调用、回执和取消机制。客户端增加从来源页读取学习上下文的适配，继续使用已有阅读器、播放器和领域能力。Lab 工具面板与 Gemini 复用同一查询与结果契约。既有工具保持标识。新增读能力按当前活动、章节、查词与到期复习、播客历史与转录拆分。高亮搜索、最近和遍历能共享一项查询。 [现有客户端接口](../../packages/shared/src/assistant/domain.ts) · [现有 v2 执行](../../app/services/assistant/session.py)
- 设备和当前页面由客户端读取。内容版本、同步历史和复习状态沿用各域在客户端或后端已有的真实数据接口。历史范围、排序或聚合确有缺口时加已鉴权的只读查询。客户端能看到待同步本地记录时标注来源和新鲜度，用稳定 ID 对账。后端从认证会话推导账号，按真实来源权限过滤，调用参数只标识资料、范围和分页位置。 [API Client](../playbooks/api-client.md) · [Local Data](../playbooks/local-data.md)
- 在一处按工具保存执行方、版本和可读的数据范围。会话开始、场景更新、重连和工具结果提交均应用同一选择与账号校验。设备、当前页面、历史与源文本各按其开关分享。多个工具需要相同字段时，检查允许分享的范围，例如用不带引文的定位句柄执行播放控制。模型只接收经过投影的必要字段。遮罩内容、账号私有标识、凭据和本地路径均从模型可见结果移除。已有的 Google 会话授权和独立麦克风、摄像头交互继续适用。 [能力选择](../../packages/shared/src/assistant/controller.ts) · [授权和媒体](../playbooks/voice-integrations.md#development-live-assistant-protocol-v2)
- 读取结果保留来源、资料定位、观察时间、内容版本、覆盖口径和延续游标。区分零结果、不可用、权限或版本变化。按范围分页提供完整章节和历史，每页都可独立核对。限制单次发送给 Gemini 的片段数及文本体积。原文作为参考资料送入会话，结构化读模型可以直接用于后续的自然语言处理。
- 实现顺序为现有工具和分享规则、来源页交接、几类只读查询与历史缺口、两端真机联调。更新协议时从 Pydantic 生成客户端类型和运行时校验，验收旧能力在仅支持既有工具的客户端上的行为。

## 已确认的三项决策

1. **统一走本地账号和本地 Live。** Desktop 与物理 Android 使用同一个本地开发账号、自建后端和 Gemini Live 入口。用可复现的书、播客与转录材料，通过实际阅读、查词、标注、复习、播放或现有导入接口生成与线上数据形态一致的本地记录。工具读真实业务存储并返回实际结果。假定可使用项目已有的本地开发账号，启动时只核对凭据可用性。 [现有 Lab 入口](../playbooks/voice-integrations.md#development-live-assistant-protocol-v2)
2. **同一会话实时跟随页面。** 两端使用可收起的助手入口，让用户继续和当前应用交互。当前页面、学习资料、可见选区和游标随用户的实际操作更新，切换到下一学习页面时继续同一个会话。保留独立 Lab 试跑与调试入口。 [现有 Desktop 入口](../../apps/web/src/features/assistant/AssistantLabPage.tsx) · [现有 Mobile 入口](../../apps/mobile/src/features/voice/screens/AssistantLabScreen.tsx)
3. **已启用的上下文在相关采集点发送给 Gemini Live。** 用户开启相应工具且启动获准的会话后，首次可用的当前学习状态和随后的有意义变化可以主动发送。按语义去重和限制频率。历史列表、章节正文及长转录由相关工具按需分批读取。关闭项跳过采集结果的出站投影，也不提供工具调用。

## 真机验收

使用本地 Electron Desktop、ADB 连接的物理 Android、同一本地开发账号和本地自建后端联调。两端通过本地 Live 入口连接真实 Gemini。按用户要求使用产品操作和业务 API 验证，排除编写和运行单元测试。 [Desktop 运行流程](../playbooks/desktop-e2e-automation.md) · [移动端 ADB 与 CDP](../playbooks/mobile-cdp-adb-debugging.md)

| 场景 | 独立对照和通过条件 |
| --- | --- |
| 全部工具 | 在 Desktop 和物理 Android 上用实际应用操作，对照上表逐项检查现有 14 个工具与新增工具。会话中留下匹配的调用、参数、结果及能证实模型消费的后续回答。 |
| 高亮与章节 | 创建或确认多条能区分的标注，核对最近顺序、全部分页、书名、章节、句索引、选中文字及含词原句。以实际阅读器显示为准，核对前后窗口、章节首页末页及错误版本。 |
| 当前页面和学习信号 | 从阅读、复习、播客或精听、视觉阅读和其他已接线页面唤起。验证所读位置、选区或内容来自预期页面。检查新打开或切换资料后的更新、后台播放和遮罩状态。 |
| 查词与复习 | 在两个已知句子点若干不同次数，对照最近列表和排行口径。在复习队列确认已到期词，并核对条目在完成复习后的状态。 |
| 播客 | 对照真实节目、剧集和播放器时间，含一条已完成的收听记录。使用有转录的剧集比对该时点前后的原文，再检验缺失转录的返回。 |
| 开关与隔离 | 相同请求在启用、关闭或全关时核对声明、自动上下文和结果。验证切换账号、后端或重连后旧数据的使用情况。 |

每项使用正常学习操作建立可识别的数据，或先从原业务页面核对已有记录。环境验收通过应用和正常鉴权业务接口观察，不从数据库、应用存储或后端内部直接读取验收数据。Gemini 会话用问题中尚未给出的结果事实验证消费，例如回答包含词的完整原句、剧集刚听到的短语。播放控制对照实际播放位置、速率及停住的边界，保存词对照重新打开的业务词表。记录两端构建、账号环境、对照和实测结果。工具试跑用来定位问题，最终结论以真实设备和真实 Live 会话为准。

### 双端真实 Gemini Live 验收矩阵

使用同一本地开发账号、自建后端 `18084` 和 `/_fixture/assistant/v2/live` 的 `gemini-4-live`。Desktop 为 Electron 开发 renderer，Android 为 RMX3478 真机上的 `com.lumoralingo.practice.studylogqa` 开发客户端。两端分别按调用 ID 对上 `tool.call` 与成功回执，覆盖 20/20 项。Electron 的首轮完整记录包含 26 次匹配调用，后续又对修改后的挂载页面复验。播放器位置取实际读数，已保存内容取重新打开的 Study Log 和鉴权业务 API。

| 工具 | Electron 对照 | Android 真机对照 |
| --- | --- | --- |
| `device_context` | 回执及回答识别 `desktop` 和 `America/Los_Angeles`。仅设备设置下复验 `acf6680de068411aaf7159c84e2b4318`。 | 回执及回答识别 Android、`en-US` 和 `America/Los_Angeles`，令牌轮换后再次成功。 |
| `read_context` | 读取播客当前片段、Sentence Study 句索引 `1` 和有声书首条可见字幕。 | 阅读页读取 The Cobalt Weir 的第 `1` 句。Sentence Study 中点选 `waxed palimpsest` 后，出站帧带原句、句索引与章节版本。 |
| `play` | 播客播放控制变为暂停按钮，播放游标开始移动。 | 实际从 `278.72` 秒开始，随后播放秒数前进。 |
| `pause` | 实际播放器进入暂停状态，游标停止移动。 | 回执 `361.449` 秒与暂停后的 `6:01` 一致。 |
| `previous_sentence` | 定位到索引 `50`，播放器约 `283.1` 秒，Gemini 给出该句开头。 | 定位到索引 `49`、`4:34`，与转录起点对应。 |
| `next_sentence` | 定位到索引 `51`，播放器约 `291.8` 秒，Gemini 给出该句开头。 | 从开头附近定位到索引 `1`、`0:07`，界面更新。 |
| `seek` | 回执和播放器在 `278.72` 秒附近一致。 | 执行 `278.72` 和 `283.12` 秒两次定位，播放器完成缓冲后确认位置。 |
| `set_speed` | 回执和播放器都显示 `1.25×`。 | 回执和播放器都显示 `1.5×`。 |
| `repeat_segment` | `74ca6b0c5b6a4a038b3cd09404dbebd5` 在 `1.25×` 播放第 `50` 段，停于 `291.443506` 秒。 | `39a48a345adb43eba9eb96f57efe61e5` 在 `1.5×` 复播，实际暂停于 `7.511` 秒，与 `7.2` 秒段尾相差 `0.311` 秒。 |
| `lookup_word` | 从第 `50` 句查到 `roving`，报告 `free_ecdict` 的词义。 | 对同一句中的 `patrols` 返回 `free_ecdict` 词义。 |
| `save_word` | `6773dbdb9bf74c25b587cd33177f2bc4` 保存第 `50` 句的 `lifeguard`，正常 Study Log 和业务 API 均读到。 | `b688f3806a9e46568cce71b91dbac581` 保存第 `50` 句词项，Study Log 立即显示并可重新打开，Desktop 业务 API 读到同一记录。 |
| `open_destination` | 高亮回执定位到 The Cobalt Weir，阅读器显示第 `1` 句，与原句及 `core_revision` 对齐。 | `3900242b5eb94351a6e5e58f6ec70ce6` 打开同一原句。另一次打开统计结果并显示 `495 seconds · 2026-12-10 – 2026-12-10`。 |
| `find_highlight` | `carmine sextant` 对应 The Saffron Orrery 的笔记引文，Gemini 读出包含 wool blanket 的完整句子。 | Gemini 返回同一高亮及原句，可打开已确认的版本化位置。 |
| `recorded_study_time` | 当次查询返回 `210` 秒，使用 `America/Los_Angeles` 的本地日期。 | 后续查询返回 `495` 秒，和当次独立报表及打开的统计结果一致。 |
| `list_highlights` | 能读整书最近高亮，并返回章节及锚点。 | `book:967` 返回同一书籍范围内的实际高亮、章名和引文。 |
| `read_chapter` | 模型从 The Saffron Orrery 正文答出西钟中午敲七次。 | 读到指定 EPUB 章节的句窗、章节名与版本，Gemini 报告正文事实。 |
| `word_activity` | 最近回执 `9662bffbaa5e4568a23756953b3622ee`，排行回执 `3d12f73205c6416d86751a7ce03c7824`。界面回答给出 `lapis ferrule`、`waxed palimpsest`，以及 `humanities` 19 次、`statistics` 18 次、`trade` 17 次。 | 冷启动加载新 bundle 后，最近回执 `7938132d270e4555af6c3b1a5465a8a4`，排行回执 `a5218fce0a7f4fcc82688ad4130f08ea`。屏幕显示两条近期记录、所在章节和相同的前三名查词次数。 |
| `due_review_words` | Gemini 返回到期词 `whole`，查询保留源阅读目标。 | `whole`、`index` 的到期时间分别与鉴权工作区的 `2026-11-17T07:48:46.049013Z` 和 `2026-11-17T10:34:11.745623Z` 对齐。 |
| `podcast_history` | 模型从历史识别 Boost Your Blue IQ。 | 真实回执包含该剧集及当次记录的时间和游标，对照播放器及收听历史。 |
| `podcast_transcript` | 在剧集 `35521` 的约 `278` 秒返回实际话语，`27430` 返回缺失转录。 | 对同一有转录和缺转录案例复验。时间、版本和片段通过播放器业务数据核对。 |

### 独立对照与边界

- 从鉴权后的 `/api/vocabulary/logs` 遍历 471 条既有记录，涵盖 431 个不同的词。独立计算的最近记录与按 `lookup_count` 汇总的排行，均与工具前两页及 `book:967` 的筛选结果一致。不同排序的游标不能混用。插件 History 调用同一历史接口。验收账号没有浏览器插件或 YouTube 来源的记录。
- 对 `book:967` 以每页两条遍历六条高亮，并对照阅读及笔记业务接口。两个笔记锚点都处在句索引 `2`，范围分别为 `20–33` 和 `20–35`。独立核对全章 `4,179` 字符，续页偏移为 `3,000`。旧版本返回 `stale/target_changed`，跨章节使用续页游标返回 `failed/invalid_arguments`。
- Electron 在复习页筛选测试书中的 `conductor`，完成 **Arrival** 章节的单项复习，界面显示 **This chapter is complete**。同一鉴权到期查询从六条变为五条，目标 `17b04f31-352e-4af3-af55-bacf7ebf39ec` 在完成后退出到期列表。
- Electron 在播客 `35521` 的第 `50` 句重新保存 `lifeguard`，Gemini 回执 `5924eff63a6f4212bf332149e831d8fd` 成功。前后从鉴权 Study Basket 均只读到一条 `word:lifeguard`，句索引为 `50`、计数为 `1`。
- 全量遍历 `92` 条播客历史，与鉴权业务接口逐条对齐，其中 `49` 条已完成。剧集 `28613` 完成位置为 `968.173295` 秒。剧集 `35521` 在 `120` 秒的转录窗口为索引 `17–21`，续页为 `22–26`。剧集 `27430` 返回 `available: false` 和空片段。
- Electron 和 Android 的已保存剪辑在遮罩时返回 `transcript_visible: false`、空选区、无正文。点 **Reveal transcript** 后从界面和出站上下文核对原文，Android 此次成功回执为 `72da3d45882847ca8d32ba938fbf2c94`。两端 Sentence Study 在章内位置 `1` 只分享正在看的句子。
- Electron 同一会话经过 Home、PDF、漫画和有声书。PDF 的第 4 页对应 `page_index: 3`，文本拖选回传 `The Ape that Understood the Universe`。漫画第 2 页对应 `page_index: 1`。两者均带资料版本。有声书以字幕版本定位，Gemini 在回执 `c4981287ba844551ad1a3a3d520069a4` 后引用 `The station clock ran five minutes fast.`
- Android 原生 PDF 长按在第 5 页选中 `human`，Gemini 的 `read_context` 成功回执 `b85b0550a83a49b9864c49e185d277ee` 对上第 5 页和资料版本。同一会话翻到第 6 页，收到 `page_index: 5` 和空选区。首轮 PDF 有加载错误提示。清理 Metro 缓存并冷启动开发客户端后，重新打开的第 6 页和第 7 页正常渲染，未再显示该提示。新会话回执 `12add846e4df449483615623540e1115` 对上第 6 页及同一版本。
- Android 在 PDF 第 6 页通过原生选区工具保存黄色高亮 `anthropologist`。Electron 的鉴权标注接口返回标注 `9`、`page_index: 5` 和同一 `document_revision`。Android 的 Gemini 回执 `69bceb9888684a3a96cb377038806120` 返回对应的 `pdf:9`、原文、页码和版本，回答中读出该词和页索引。
- Android 有声书在 `0:04` 显示两条字幕。Gemini 在 `6109da37f5ba4f47b1aef3367612b43f` 后引用 `The station clock ran five minutes fast.` 并回答当前为 4 秒，回执带字幕版本及 `0–5` 秒边界。Android 在 `04eaea6b-ab55-8cb0-bd7d-3133186c0053` 同一会话中从书库打开漫画第 2 页。Gemini 回执 `988099cc86364267b0fdc834c2439638` 对上 `page_index: 1` 和资料版本。翻回第 1 页后，同一会话续接并发送 `page_index: 0`。
- Android 独立词典显示 `patrol` 的查词结果，出站页面为 `lookup` 并带同一选词。语音练习准备页的 `read_context` 回执 `7d2d345f860a4e6e9b6a1fbe46c70e54` 对上 `/voice`、`preparing_voice_practice` 和 `Daily · Present`。Electron 播客浏览页的 `467364def55e4db6a958104b6698c90e` 对上 `/podcast` 和 `browsing`，复习页回执 `eb4ac16fc14f47c78ebe4698b695512b` 读出章节 **Arrival**。
- 两端全关时 `capabilities`、`available` 为空，整轮上下文更新和工具调用均为零。只开 `device_context` 时，声明和回执均只覆盖设备，页面、来源、播放器、句子和选区字段为空。Android 自动令牌轮换续接同一会话并保留选择，回执 `2787b982342a482890f0102700816498` 在续接后成功。两端在会话进行中退出登录，旧 socket 以 `1000` 关闭，登录页没有助手入口。Electron 用同一后端的 `localhost:18084` 别名登录后，新的 Live socket 使用 `localhost:18084`，回执 `ef32031f2d5940e99a9849bffbfefbd5` 读取 Home。验收随后恢复到两端原有的 `127.0.0.1:18084`。
- Electron 会话 `11fefdcd-6256-8f61-bee0-f9d05c4c2894` 自动以 `4000/access_token_rotated` 关闭旧连接，使用同一会话 ID 和能力集合发出 `resume: true`。第二次 `session.ready` 后发出新的 `/podcast` 上下文，并取得 `read_context` 成功回执 `2b97ceb734414725bef94d25f0cb5bcf`。Gemini 回答当前在浏览播客。
- Electron 在 The Cobalt Weir 点选 `lapis ferrule`，词典面板显示该词组。上述续接会话的页面上下文对上词组、章内索引 `2` 和当前版本。长正文由工具按游标继续读，自动发送的页面上下文只带当前可见片段。
- 两端验收中出现过 Live 握手超时或供应方主动结束会话。重新连接后取得本文所列成功回执。使用类型检查、构建和协议检查验证同一工作树的代码。
- Web、Mobile 和 Shared TypeScript 检查通过。Web 生产构建、PDF worker 和扩展登录构建检查通过。Python 语法检查、生成的 OpenAPI 和 Assistant v2 协议校验及 `git diff --check` 通过。验收使用运行中的产品和静态检查，未编写或运行单元测试。
