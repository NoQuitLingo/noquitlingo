# Review 工作区重构实施计划

- 状态：正式实现、定向功能验收、完整提交门禁和 Android 开发版性能诊断已完成，已按用户授权分批本地提交。包含浏览 API、本地读模型、章节编排、整句帮助、播客单集 scope，以及 Web／Desktop／Mobile 工作区。未部署。验收范围与限制见第 10 节。
- 编写日期：2026-11-13；代码核查基线：`3e88ad41e`。
- 目标平台：Web、继承 Web 界面的 Desktop，以及原生 Mobile。
- 设计依据：[Web 原型](../../apps/web/candidate_ui/review-density.prototype.html)、[Mobile 原型](../../apps/web/candidate_ui/review-mobile.prototype.html)，以及原型评审中最后确认的修改。
- 业务依据：[复习队列](../playbooks/content-review-queues.md)、[本地数据](../playbooks/local-data.md)、[客户端读取缓存](../playbooks/client-read-cache.md)、[内容与 EPUB](../playbooks/content-protocol-epub.md)、[上下文追问](../playbooks/contextual-lookup.md)。

## 1. 目标与实施边界

将 Review 从三个模式入口改成围绕已有内容浏览和复习的工作区：

```text
阅读 → 书籍 → 章节 → 完整原文中的复习
             └→ 全书复习内容列表，按章展开

播客 → 节目 → 单集 → 集内片段列表与播放器
```

“阅读”合并 Sentence 与 Article 的展示入口。两者继续拥有各自的 Item、会话、证据、完成动作和排期。播客按单集组织的是 Podcast Clip Review，不是旧的 Podcast Episode Review。

本次包括浏览投影、必要的范围选择接口、两端界面、章节内任务编排、单集内片段选择、整句帮助与追问、返回恢复，以及受影响的本地数据适配。不能把这些接口缺口留给 UI 用内存数组或旧 preview 猜测。

本次不合并 Sentence／Reading 排期，不迁移 FSRS 规则，不把一个词或一条历史查词变成新任务，不替换普通阅读、Sentence Study、全局播放器或旧整集复习系统。对现有阅读器的扩展必须由 Review 上下文显式启用。

原型中的生产快照、Mock 节目、内嵌封面／音频、离线朗读、示例 AI 回答、故障注入、A/B/C 切换器及 `sessionStorage` 评分模拟均不进入产品代码。原型目前是本地未跟踪文件；交接时保留它们作为评审依据，不能自动将约 23 MB 的含真实内容 HTML 打进应用或公开发布。

## 2. 已确认的界面与交互

### 2.1 两端共同规则

| 区域     | 实施要求                                                                                                                                                                                     |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 一级分类 | 只显示“阅读”“播客”；不再显示“全部／单词／短语／句子／文章”过滤行。                                                                                                                           |
| 工具栏   | 搜索、紧凑／上下文、复习入口放在一起；默认上下文，两个密度按钮始终可直接切换。                                                                                                               |
| 搜索     | 从放大镜展开；外部点击、焦点离开或 Escape 收起，保留关键词和结果；不加关闭 X 或浏览器自带清除 X。收起后保留搜索激活状态与可访问名称，重新打开可编辑／清空。输入法组合输入时不误处理 Escape。 |
| 来源     | 使用真实书籍／节目身份；同名导入分别保留。来源目录独立于内容搜索结果。                                                                                                                       |
| 单来源   | 当前分类确实只有一个来源时隐藏来源导航，内容占满可用宽度；标题保留封面、名称和必要计数。搜索只命中一个来源不触发此规则。                                                                     |
| 内容密度 | 紧凑隐藏辅助上下文，上下文展示预览；切换保留当前内容锚点，不回到列表顶部。                                                                                                                   |
| 状态     | 区分没有复习内容、没有搜索结果、当前没有到期任务、读取失败、材料尚未准备，以及本轮完成。已有可用内容不因另一分类失败而消失。                                                                 |
| 返回     | 恢复分类、来源、搜索、密度、展开状态、内容滚动位置和触发项；浏览器后退／前进和直接链接均有效。                                                                                               |

顶部“复习”作用于当前分类、来源、搜索形成的完整范围，允许按该范围连续复习；它不受当前渲染批次限制。点击具体章节或单集则进入受限范围，不自动跳到下一章或下一集。

### 2.2 Web／Desktop

采用已确认的 B 方案，不保留方案选择器：

- 桌面来源侧栏宽 264 px，与内容间距 20 px；封面两列，列宽 116 px、间距 6 px。
- 书封面 104 × 146 px，卡片 116 × 158 px；播客封面 104 × 104 px，卡片高度 116 px。
- 侧栏独立纵向滚动；长名称在侧栏旁的固定浮层显示，支持 hover、键盘聚焦及 Escape，不盖在封面上。
- “全部书籍／全部来源”使用真实封面拼图；缺封面时使用既有缺省封面能力。
- 阅读概览显示章节卡，点击直接打开章节复习。书名／封面进入全书复习内容列表；全书页的章节标题进入复习，独立箭头控制折叠。
- 章节复习是一份完整 canonical reader 加章节内容侧栏。侧栏行负责定位和选择对应任务；不再经过一页中间词句列表。
- 播客外层只显示单集卡，标注“ N 个片段”；进入后左侧片段列表、右侧当前播放器，片段按时间排列。
- 移除每行重复的来源／章节／句子序号脚注和类型标签；Article 分组标题使用“历史查词”。

Web 的窄窗口沿用 Mobile 的信息层次与选择器语义，通过 Web 组件实现；宽窗口使用 B 侧栏。断点以侧栏与正文实际能否容纳为依据，不把原型 460 px 手机展示容器当作正式应用宽度上限。

### 2.3 Mobile

Mobile 使用原生组件实现，不将 HTML 原型放进 WebView：

- 页面标题“复习”，阅读／播客分类，主体为全宽章节或单集内容；不常驻两列封面侧栏。
- 左侧 36 宽 A–Z／# 索引轨，顶部提供来源列表按钮。有效字母清晰，空字母变淡。
- 按下索引即进入预览，纵向移动选择字母，显示大字母与单列封面；空字母吸附至最近有效字母。保持按住后可横移到具体封面，同字母多个来源均可选；封面列表上下边缘支持自动滚动。
- 松手一次性确认来源并关闭预览；取消、指针丢失、失焦、后台、尺寸变化均取消临时选择。预览不提交复习状态。
- 点击来源列表按钮打开可持续点选的选择器。点击字母只定位，点击封面确认；只有明显拖动才进入松手确认。支持“全部”、关闭和无障碍点选，手势不是唯一入口。
- 索引来自完整来源目录，不随关键词缩减；预览过程中不让正文滚动或增量加载干扰手势。
- 密度使用紧凑的双图标切换：“带摘要的卡片”表示上下文，“列表”表示紧凑；两端一致，不常驻 Context／Compact 文字。选中项使用中性的浅底和清晰图标，Web 提供悬停名称，两端保留无障碍名称和选中态。控件视觉高度 32，每项宽 44；搜索与复习按钮同高。工具栏间距 12、水平留白 16。用独立且不重叠的 hit slop 保留原生触控目标。
- 按实施中的追加确认，章节内容使用与普通阅读相同的右侧小入口和抽屉面板，直接复用其组件、拖动和关闭行为；上下箭头保持既有阅读器的浮动样式。底部不再叠加一行章节导航。
- Article 上／下一处只在当前 Article 的历史目标句之间定位，同一句多个词只跳一次；不切任务、不作答、不完成。底部保留本轮已查数量和显式完成动作。
- Sentence 底部只有一行“忘记／记得／轻松”三个答案按钮，复用原有中性图标和文字样式；上下项使用侧边箭头，本章内容通过侧栏入口展开。手动切换项不等于回答该项。
- 底部 safe area 只由页面外层处理，按钮 dock 保留 8dp 普通内边距。切换忙态只禁用箭头操作，不把可用箭头变透明；评分按钮上方不添加 Loading、只读或完成等常驻状态小字，切换不改变 dock 高度。真正保存／推进失败仍提供可操作错误。
- 章节侧栏不再重复放上／下一组按钮。当前完成但本章还有任务时显示“继续复习”；本章完成后显示“返回列表”；未到期项不能完成。
- 会话标题反映当前任务：“句子复习”或“文章复习”。播客仍是集内片段选择与播放器，不强行套用 Article 底栏。

复用既有主题入口、应用 safe area 和原生 sheet；避免为原型外框重复增加 inset。移动浏览器定位按实际容器宽度计算，保留原型用 `100%` 替代 `100vw` 所解决的滚动条偏移问题。原生端按实际 layout 测量，不搬用 CSS 公式。

### 2.4 原型中的遗留差异，按以下规则收口

| 观察到的差异                                                   | 生产决策                                                                                |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Web 文件仍默认 A；Mobile 默认进入 Mock 节目                    | 产品使用 B 桌面布局；初始分类按有效 URL、已保存偏好、阅读默认值解析，不硬编码演示来源。 |
| Web 来源列表仍受到搜索结果影响；Mobile 索引不受影响            | 两端都独立读取真实来源目录。                                                            |
| Web Article 章侧栏相邻项可能跨 owner，打开时可能覆盖已保存位置 | 采用最后确认的 Mobile 行为：Article 目标导航只定位本 owner；无显式目标时恢复原位置。    |
| Web 浏览快照未完整保存 B 侧栏 `scrollTop`                      | 生产同时保存正文与来源侧栏的纵向位置和锚点。                                            |
| 原型分类 badge 包含未到期 owner，搜索时一次渲染全部匹配        | 生产可行动计数只统计合法待复习任务；搜索继续分页，不把未到期计入待完成。                |
| 原型只还原文本，省略部分图片／排版                             | 生产复用现有 canonical renderer，保留其正文、图片和布局能力。                           |
| 原型把回答统一记入本地 done 集合                               | 生产使用既有领域结果；“本轮已完成”不能成为永远排除未来复习的标记。                      |

## 3. 实施前基线与缺口

以下记录编写计划时基线代码及相应测试源码的核查，用于解释改动边界；不是当前实施状态或运行验收结果。

| 边界                       | 当前 owner                                                                                                                        | 本次需要补齐的部分                                                                                                                        |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Web 首页                   | `apps/web/src/views/ReviewHub.tsx`、`views/reviewWorkspace/`                                                                      | 三模式大卡改为两类工作区、来源导航、章节／单集列表。                                                                                      |
| Mobile 首页                | `apps/mobile/src/features/review/screens/ReviewHubScreen.tsx`                                                                     | 替换模式卡与横向 pager；新增原生来源索引和虚拟列表。                                                                                      |
| 首页读取                   | `packages/shared/src/hooks/useReviewHubReadModel.ts`、`localData/features/reviewHub.ts`、`clientCache/resources/reviewPreview.ts` | 现有 Sentence 最多 4 条、Reading 最多 20 条、Podcast 仅首个 due/new clip 的展示投影，不是完整目录。保留其轻量入口用途，另补完整浏览读取。 |
| Sentence 会话              | `packages/shared/src/hooks/useReviewQueue.ts`；Web `ReviewQueue.tsx`；Mobile `ReviewScreen.tsx`、`useMobileReviewQueue.ts`        | 当前为全局 due/random；没有章范围、指定任务选择和完整会话恢复接口；下一批会继续读取全局队列。                                             |
| Sentence／Reading 本地证据 | `packages/shared/src/localData/features/learning.ts`                                                                              | 队列准备最多 100 项，无章维度。必须扩展范围准备身份，保留原子证据、basis、revision、操作链和冲突规则。                                    |
| Article 阅读器             | Web `components/reading/ReadingMode.tsx`、`ReaderView.tsx`；Mobile `app/reading/[id].tsx`                                         | 已有完整原文、恢复、signals、targets；完成后读取全局 `getQueue(2)`，需让新章节入口改为章内推进。                                          |
| Article 目标               | `packages/shared/src/utils/readingReviewNavigation.ts`、两端 sidebar／sheet                                                       | 复用去重与恢复；新 session signal 不新增为历史目标行，Mobile 当前混合高亮集合不能直接当导航目标。                                         |
| Clip 会话                  | `packages/shared/src/hooks/usePodcastReview.ts`、`localData/features/podcastClips.ts`、`podcastClipAudio.ts`                      | 当前按 new/due 恢复和冻结选择；本地 answer 只允许首个 pending；播放器结束后卸载。缺单集 scope、任意已选片段作答和完成回听。               |
| Clip 后端                  | `app/services/learning/podcast_review_service.py`、`podcast_clip_local_service.py`                                                | 已有内部 `selected_clip_ids` 和逐 session item 作答；公开接口没有单集 scope，每种 queue 只有一个 active session。                         |
| 整句帮助                   | `SentenceReviewAssistance`、`SentenceInspector`、`useReviewQueue`                                                                 | 前者没有自由追问；Reading Inspector 为三阶段；Review 有高亮时还可能转词解释，并非始终整句解释。                                           |
| 追问底座                   | `packages/shared/src/contextualLookup/`、两端 stream client／composer                                                             | 已有单流、取消、重试、预算，但词级 target 会小写化并截断至 200 字符；不能直接承载整句。                                                   |
| 正文选择                   | Web `content/shared/SentenceBlock.tsx`；Mobile `NativeReadingRenderer.tsx`、`NativeParagraphBlock.tsx`、`NativeSentence.tsx`      | 现有整句点击主要受 unclear 状态限制，需新增明确的 selected sentence 与 help 回调，保留词级手势。                                          |

现有 API 也不能通过提高 limit 代替新增契约：Sentence queue 最后才截取已经投影的 due 候选；Reading queue 只列到期项且最多 100；Clip preparation 可能只返回当前活动会话的 pending 集合。三者均缺完整的来源／章节／单集浏览和范围搜索。

## 4. 浏览读模型与身份

### 4.1 三类身份必须分开

| 身份         | 用途                                             | 约束                                                                                                  |
| ------------ | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| 内容身份     | 书籍／节目、Unit／单集、canonical 位置、revision | 书籍从 `SourceItemUnit.source_item_id` 归属，节目使用真实 feed 身份；不拆字符串猜父级、不按名称合并。 |
| 可视条目身份 | 一张词／短语／句子卡或一条历史查词入口           | 稳定 `entry_id` 引用 owner 与 locator；密度和排序变化不改变身份。                                     |
| 任务身份     | Sentence Item、Reading Item、Clip／Session Item  | 完成、进度和错误均依此归属；展示多个入口不能产生多次回答。                                            |

新增的共享类型应明确区分 `ReviewCategory = reading | podcast` 与原有领域 `sentence | reading | podcast_clip`。不要全局替换旧 `ReviewModeId` 并误改 API、遥测和旧路由语义。

建议新增 `packages/shared/src/reviewWorkspace/` 承载纯类型与范围／定位／排序工具，`hooks/useReviewBrowseReadModel.ts` 提供 `{data, actions}`。平台布局、路由、手势、播放器和存储实现不进入此目录。

### 4.2 最小读取能力

在 `app/models/learning/review_workspace_schemas.py` 定义新增模型，通过 `app/api/routers/learning/review_workspace.py` 和专属查询服务投影，客户端新增 `packages/api/src/endpoints/review-workspace.ts`。下表为拟新增契约，路径可在该命名空间内统一，但能力必须一起交付。

| 读取             | 输入                                            | 最小输出                                                                                              |
| ---------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 来源目录／索引   | category、字母桶、cursor、limit；不带内容关键词 | 完整范围的来源总数、A–Z/# 桶计数；当前页稳定来源 ID、标题、缩略图、排序键。                           |
| 概览／来源内容页 | category、source、query、cursor、limit          | 分页的来源组及章节／单集摘要、必要预览、各组 continuation；不能把一组任意大的子列表塞进一个响应。     |
| 章／集条目页     | unit／episode、query、cursor、limit             | 稳定 entry、task 引用、canonical locator、可视状态；Article 历史目标、Sentence 有效目标或 Clip 摘要。 |
| 范围任务选择     | 范围描述、continuation、期望定位项              | 去重后的合法 task 引用、继续读取信息、不可用原因；真正 start／answer 仍调用原领域 owner。             |

每页返回稳定游标和成员版本／失效依据，明确总数是否完整。排序必须有唯一 ID 兜底；不能用变化中的数组下标作游标。页成员变更时丢弃失效后续页并从有效锚点恢复，不能把旧尾页接到新头页。

浏览对象是该账户仍有效的复习内容，包括可查看的未到期项；不是整个书库，也不是永久复习档案。Known、来源准入、暂停／删除等过滤复用既有领域投影。Article“历史查词”取有效 Evidence／review targets 的去重展示，不用当前 session signals 伪造历史行；历史全集与有效目标不一致时，以领域有效目标作为默认复习范围。

### 4.3 计数合同

- `visible_entry_count`：当前搜索下的词、短语、句子和历史查词可视入口数。章节卡显示“ N 项”。
- `eligible_task_count`：该范围当前可行动、按领域 task ID 去重的任务数。用来决定“复习”是否可用及任务进度。
- `chapter_count`／`episode_count`：来源下有复习内容的章节／单集数。
- `clip_count`：当前单集匹配的片段数；与其 due、new、已在本轮回答的数量分开。
- 计数基于完整匹配集合，不能取已加载页长度；未到期可视入口不计入可行动任务。

例如两个 Sentence Item 分别投影为 3 项和 1 项，另一个 Article 有 5 条历史目标：章卡为“9 项”，若三项任务都到期，可行动任务是 3；完成 Article 后仍有 2 个 Sentence 任务，不是减去 5 次评分。

### 4.4 搜索、排序与中文索引

搜索覆盖来源标题、章／集标题、保存的原句、有效目标词／短语、Article 历史目标上下文，以及已有 Clip 转录摘要。来源／章标题命中可返回该范围内容；目标查询按同一服务端 predicate 计算条目与计数。不为搜索下载所有章节正文，不把已准备的本地子集冒充线上全量。

输入短暂 debounce，忽略过期响应；query、category、source、scope、cursor 均进入读取身份。离线时只搜索已保留内容，并只在此受限状态说明范围。密度与折叠不改变任务选择条件。

中文索引采用一个确定性来源：后端及 Desktop Python sidecar 使用同一固定版本的拼音实现，投影 `index_initial` 与 `sort_key`，客户端和本地记录消费该结果。实施时先核对现有依赖；没有可复用实现时添加固定版本 `pypinyin`，同时纳入 sidecar 打包。

规则为：Unicode 规范化、去除开头空白及包裹标点；拉丁字母归一到 A–Z；汉字按完整标题的词组拼音取首字母；数字和不能识别的开头进 #。真实内容元数据可提供按稳定来源 ID 保存的多音字覆盖，覆盖值优先；不写死 Mock 名称，不依赖不同运行时的 `localeCompare` 推导不同桶。相同拼音／标题再按稳定 ID 排序。

### 4.5 本地数据与容量

新增浏览模型接入已有 `learning` feature 注册、local resources、同步与通知。已迁移的 durable 浏览记录放在现有 `localData` owner；可丢弃的资源页按既有 cache policy 管理，不能在屏幕内另建一套缓存，也不能把旧的四条 preview 直接升级成业务授权。

- 读取本地已提交数据与远程同步状态分开；支持部分可用，不因一次远程错误清空已准入内容。
- 页快照与 membership 只在对应完整范围已知后退役；一页没有某条记录不是删除。
- 本地未确认回答覆盖旧浏览投影，仍保留原始 basis、revision、operation ID。客户端不计算新 rating 或 due date。
- 尊重账户／部署／admission epoch、撤权、内容 revision、no-store 和取消边界；A→B→A 的旧响应不能复活。
- 新来源、条目页及缓存前缀有明确边界；复用现有分页世代与刷新机制，不把所有已看过页面永久留在内存。
- 初始交互节奏参考原型：概览 6 个来源组、桌面侧栏 8 个来源、单集列表 6 项，滚动再取同量。每组章节也有 continuation；超大来源不会破坏有界读取。
- Web 列表按需分页，长列表使用现有可复用虚拟化能力；Mobile 使用原生虚拟列表，不在一个 ScrollView 中展开所有条目。已折叠组不挂载全部子项。
- 封面消费缩略图与现有媒体 owner，正文只加载当前 Unit；音频按 Clip 准备／播放需求获取。禁止进入 Review 就获取每章详情或全部音频。
- 索引桶计数先完整可用，封面按桶分页，避免为了能选 Z 就先下载 A–Y 全部封面。只有完整目录确认总数为 1 时才隐藏来源导航；本地只恢复了一页或目录未加载完不能当作单来源。
- Desktop Local-Only 延续其已有能力限制，不能因新 UI 无条件发远程 Podcast 请求；Python 查询和必要迁移同时兼容 PostgreSQL 与 SQLite。

## 5. 章节会话：统一阅读表面，保留任务边界

### 5.1 职责划分

新增薄的章节编排层，只负责 scope、选择哪个 owner、原文定位和返回。它不保存第二份答案或排期。

```text
章节编排：scope / entry selection / current task / return state
  ├─ Sentence：现有 useReviewQueue 的单题回答与帮助能力
  ├─ Article：现有 Reading session / signal / complete 能力
  └─ 一份 canonical reader：正文、词查询、定位、所选句子的帮助入口
```

将 `useReviewQueue` 中“当前题动作”和“获取下一题”拆出清楚的接口，或增加受控任务选择适配；沿用现有 answer、Forgot、transition／operation 引用和旧回调防护。旧全局 due/random 入口继续调用同一个 owner，不能复制一个章节专用答题 hook。

Article 的 start／saveProgress／recordSignal／complete 留在现有 owner。只替换新章节 scope 下的“完成后去哪里”；旧直接 Article 路由没有新 scope 时保持兼容行为。

### 5.2 选择、位置与进度

至少分开保存以下状态：

- `scope`：章入口或顶部筛选范围，以及开始时的搜索条件。
- `currentTaskRef`：领域、Item／Session 引用、version／basis 和任务 generation。
- `selectedEntryId`：用户点击的展示入口。
- `focusedLocator`：当前原文位置。
- `selectedHelpSentence`：明确选择的 canonical source、revision、sentence index、原句。
- `returnState`：浏览位置与焦点，不承载业务完成状态。

入场优先级：显式点击的目标 → 所选 owner 的有效恢复位置 → 本章首个合法待复习任务／目标。Article 未指定目标时恢复 unfinished session 的 progress；显式目标只覆盖本次定位，不清空既有 signals。

选择词／短语／历史入口清除显式整句选择；选择 Sentence 入口设置对应句子的帮助入口。点击普通句子只改变 `selectedHelpSentence`，不改变任务。点击高亮词仍走词查询；拖选文字、滚动和长按不应误触整句选择。

同章切任务保持一份 reader，不重复加载全文。换任务必须退役旧 help／lookup 请求与回调，不能因为 source ID 相同就认为它仍属于新任务。

### 5.3 回答与推进

| 动作                          | 结果                                                                                            |
| ----------------------------- | ----------------------------------------------------------------------------------------------- |
| Sentence 记得／简单           | 沿用原动作保存；接受后进入本 scope 下一个合法未答任务。                                         |
| Sentence 忘记／请求答案性帮助 | 先保存 Forgot，停留当前题进行帮助；不能立即被“已回答过滤”移走。                                 |
| 帮助后理解／继续              | 沿用原有补救完成动作；不把 Forgot 升级为独立回忆成功。                                          |
| Article 上／下一处            | 只在当前 Article 原 targets 的不同句位置移动，保存位置；不写 signal。                           |
| Article 查询词／短语          | 沿用合法 signal 写入、去重与失败处理。                                                          |
| Article 完成                  | 等待 pending signal 写入，调用原 complete；服务端按 0／1–2／3+ signals 映射 Good／Hard／Again。 |
| 保存失败                      | 保留当前任务、草稿和可恢复状态，不能推进。                                                      |
| 保存成功、下一项加载失败      | 保留已接受结果，仅重试推进；不再次提交评分。                                                    |
| 本章任务耗尽                  | 停留本章，允许继续浏览，提供返回列表；不跨章，也不把未到期项算完成。                            |

自动推进按稳定 task ID 去重，跳过本轮已完成与当前不合法任务；若从中部开始，可回到本 scope 更早的遗漏任务，但不会越出边界。顶部筛选范围可以跨章，切换时显式加载新 Unit。

章入口继承打开时的搜索范围：agenda 与目标导航展示匹配条目，原文仍完整呈现。Article 的 signal 计数和完成仍属于整个原 Item，不因搜索裁剪证据。“本轮已查 N 处”取该 session 已接受并提交到当前领域 owner 的去重 signals；待写入可显示忙态，失败不增加计数，本地保存也不能表述为已同步服务器。

Sentence 当前没有完整持久化会话恢复，不能在 UI 文案中假装已有。新增保存的是轻量 scope／selection checkpoint，恢复时由本地领域证据重建是否已答、是否处于 Forgot 补救及下一步；不复制成绩。Article 继续使用自己的 unfinished session，不能用浏览 checkpoint 覆盖它。

### 5.4 canonical 定位

新增浏览／选择响应提供已解析 locator、revision 和定位状态；前端不能把旧句号直接用于另一版正文。

复用 source ID、Unit alias、精确映射与 Review context 的现有服务。注意进度解析允许受控比例映射，不能把它当作精确复习定位。现有 Review context 可查找唯一同文句，但不返回修正坐标，因此需要补齐可定位结果。

精确位置不可确认时，保留保存时原句和恢复说明，关闭依赖准确上下文的原文定位／作答入口；不默默跳到第 0 句、不按章序猜新 ID，不在 UI 用正则重新分句。该失败不能被汇总为“本章已完成”。

## 6. 整句帮助与自由追问

这是产品接入工作，原型的示例回答不能视为已完成能力。

### 6.1 解释协议

整句帮助始终以所选整句为目标，展示四阶段：词语提示、句子结构、简单表达、完整理解。保留原句引用、阶段进度、重试与自由问题输入。

当前 `/api/sentence-study/simplify` 的阶段定义、Reading 三阶段和 Review 词解释分支并不完全匹配。实施时在现有生成服务增加明确的 Review 整句 workflow，定义这四阶段输出并更新 prompt／cache 版本；保留原有 Reading 与 Sentence Study workflow，不通过重命名按钮掩盖内容不一致。

自由追问给现有 contextual follow-up 增加明确的 sentence target 分支：完整句子、canonical locator／revision、当前阶段、受限上下文和所需初始解释。词级请求继续兼容。整句不能经过词级小写化／200 字符截断，也不调用词典来解释“整句话这个词条”。请求仍有明确长度与上下文预算。

复用 `useFollowUpConversation`、通用 stream client、现有 composer／conversation 展示，保留单流、done、取消、同 turn 重试、历史预算和旧响应隔离。所有生成继续经过 `llm_service`，无 SQL 连接跨生成等待。阶段 1–3 使用学习语言、阶段 4 使用解释语言；追问遵循当前问题语言规则。

### 6.2 学习副作用

- 打开空帮助面板、选句、移动到原句都不算回答。
- 首次请求揭示当前未回答 Sentence 任务的解释／追问前，成功执行 `ensureForgotBeforeAnswerHelp`。等待结束后再次核对 task、selection 和 account generation，才开始生成。
- Forgot 保存失败保留问题草稿，不发送 AI 请求。composer 需支持可等待的提交接受结果，不能先清空问题再等待业务门禁。
- 周围句帮助、Article 整句帮助走纯解释路径，不回答当前 Sentence，不入队、不调用普通 lookup log，不制造 Article word／phrase signal。
- 帮助过程中切换目标、任务、账号、关闭页面或进入后台，取消并退役旧流。阶段内切换可保留本次目标的会话，离开目标后不承诺跨启动聊天恢复。
- 词／短语查询继续按实际 owner 路由。不能只设 `logLookups:false` 就认为没有副作用；还要检查 `onLookupLogged` 等回调，避免一条行为同时落到 Sentence 和 Article。

### 6.3 正文组件

Web 在既有 `SentenceBlock`／click delegation 中显式传递选中句与帮助动作；Mobile 在 `NativeReadingRenderer → NativeParagraphBlock → NativeSentence` 增加可选 selection／help props，不新增正文 renderer。

Mobile 的纯 Text 与 token 布局两条分支均要支持句尾入口；按钮不得插进原文字符串、token 身份或 inline span。保留 canonical index、词 occurrence、短语空白点击、长按和移动取消。只更新原选中／新选中所在行，不因选句重建节点或 cell key。

帮助入口跟随真实句尾并占据适当布局空间；不能以整句容器右下角充当最后字形坐标。布局变化继续向原虚拟列表测量根报告。`onSettled` 也会在取消／超时时触发，不能单凭它认定定位准确或打开定位浮层。

## 7. 播客单集会话与音频

### 7.1 必要的会话扩展

明确采用按单集限定的新会话 scope，以支持在多个单集之间保留进度。新增 `scope = global | episode:<id>`，与 `queue_kind = due | new` 分开；一个集内界面可以协调两种 queue，但不混合其排期语义。

这会调整现有“每账户每 queue 一个 active”的唯一性，属于必须显式实现的会话合同变化，不能仅在前端筛选当前会话：

1. 新 episode 会话按账户、queue、scope 保证唯一活动会话；现有记录保持 global，不拆分、不重排已有 selection。
2. scope 贯穿 Pydantic、ORM／迁移、session start／response、local prepare、`clip.start`、receipt、API port、shared hook、本地 active pointer 与恢复逻辑。
3. 同一 clip 不得被两个活动 selection 重复占用。继续使用现有 session owner 锁，选取时检查已有活动归属；线上与本地准备使用同一规则。
4. 打开单集时先查已有本地 active／未确认 head，再读库存。若其片段属于旧 global 会话，以该会话作为底层 owner、以单集作展示和推进边界；不裁掉旧会话其他片段。
5. 新 scope 选择与已有会话冲突时返回结构化归属信息，恢复真正 owner；无法恢复时显示可操作的恢复状态，不伪造新会话或替用户完成旧任务。
6. 无 scope 的旧入口继续解释为 global；顶部广域复习优先恢复已有任务，再选择未被活动会话占用的内容。空库存不掩盖待确认的完成记录。

数据库及本地记录升级必须加法兼容，保留旧 key、start operation 与 pending command 的恢复路径；不能为升级清空 outbox。新的 scope 身份不能重新签发旧操作。`podcastClipAudio.protectedIds` 当前仅枚举 `clip:active:new/due`，必须同步覆盖新 scope 以及本地已完成但仍有未确认 head 的会话。

### 7.2 冻结批次与片段选择

单集列表按 `start_seconds`、`end_seconds`、clip ID 排序；展示当前集全部匹配内容，读取仍分页。首次从指定 clip 进入时，将该合法目标纳入对应 due／new 的有界选择，再冻结顺序、basis、revision。新批次只在既有选择合法结束后获取，不能因为 limit 或搜索变化改写已开始的 selection。

将 `selectedPlaybackClip` 与底层 session 的默认 pending 指针分开：

- 任意已加载片段都可选择查看／回听，选择本身不作答。
- 对已在合法 frozen selection 中的 pending clip，允许显式作答该 session item，不局限首个 pending。后端逐 item 入口已有基础，本地 `pending(value)[0]` 门禁与 shared `answer` 参数必须同步扩展，并保留 membership、version、串行提交和幂等检查。
- 自动推进选本集内下一个未答片段；可回绕遗漏，不跨集。未选入当前批的片段可查看，进入下一批后才作答；明确准备状态，不能以页面可见当作回答授权。
- 已完成片段只回听，不再次提交；本集完成仍保留列表、转录和播放器。以后重新到期是新的正式复习，不受旧的本轮完成标记永久阻止。
- due／new 各用原资格规则及会话；首次 new 回答才建立其排期，不因浏览单集提前建立。

### 7.3 播放与回答证据

保留重播、速度、按需转录和前后文。以 clip 身份记录本次使用过的 assistance；显示选项关回去不抹掉已使用证据，切另一片段也不串用。

选择另一片段、离开会话、撤权或身份更换时，停止旧音频并释放 lease；迟到的加载不能播放旧片段。继续通过 `podcastClipAudio` 和平台音频 owner 验证 bytes／revision，不能在失败时回退到 raw URL。

Mobile 新播放器接入已有 `MobileAudioOwnership` 协调全局播客／有声书，避免双重出声；Review 聚焦状态、后台暂停和全局 mini player 的显示需要一起处理，不能遮挡章节／单集操作。完成后回听允许在资源已被回收时重新获取，并有真实失败／重试状态，不承诺永久 pin 所有已完成音频。

## 8. 平台集成、路由与恢复

### 8.1 Web／Desktop 改动落点

- `ReviewHub.tsx` 保留应用 shell、错误反馈、已有上传同步入口与 Current Activity 接入，移除三模式大卡。
- 在 `views/reviewWorkspace/` 分离 toolbar、source navigator、chapter／episode list、浏览路由状态，保留 `useReviewWorkspaceData` 作为平台适配而非第二套数据 owner。
- 现有 `ReadingMode`／`ReaderView` 接受明确 Review task context，使 Sentence 和 Article 共用正文；不在章节页同时挂两个完整阅读器。
- `ReadingContentReviewSidebar` 承载整合后的章节 agenda；Article 定位与切换其他任务使用不同动作。
- `PodcastClipReviewView` 与 `PodcastReviewClipSurfaces` 承载集内布局、选择和回听，不从旧 Episode Review 拷贝评分逻辑。
- Desktop 复用 Web 组件和共享本地数据；只有新契约需要时修改 sidecar／schema／依赖打包，不新增平行桌面 UI。

### 8.2 Mobile 改动落点

- `ReviewHubScreen` 改用共享浏览模型；新增原生来源索引、来源 chooser、章节／单集虚拟列表。移除旧 pager 对新索引和正文的手势争抢，不保留隐形横向整页切换层。
- `app/reading/[id].tsx` 保留材料、进度与领域 session owner，抽出 Review task context 接入与底栏组合；不要借此改写整页无关功能。
- `ReadingReviewSheet`／`ReadingReviewHighlightNavigation` 复用有效 targets 与定位；新增整合 dock，移除重复完成条／导航条。
- `ReviewScreen`／`useMobileReviewQueue` 复用 shared Sentence 动作，适配原文表面与旧路由。
- `PodcastClipReviewScreen` 保留既有 lease 和迟到结果保护，增加集内 agenda、所选播放目标和完成回听。
- 字体放大、长书名、横竖屏、键盘与 sheet 使用现有平台容器规则；只设一个键盘避让 owner。

### 8.3 路由合同

- 首页新 URL／参数表达 category、source、query、view；原 `tab=sentence`、`reading`、`article` 均兼容到阅读分类，`tab=podcast` 到播客。
- 现有 `/review/sentences`、`/review-queue`、Article 阅读路由、`/review/podcast-clips` 保留有效入口；旧 `/review/podcast/:itemId`／原生对应路由仍属于旧 Episode Review。
- 新章入口继续使用现有 reader 路由能力，增加明确 task kind 与 scope context；Article 的 `review_item_id` 不能被误解释为 Sentence ID。路由解析和序列化使用共享纯函数。
- 返回信息只存有限浏览状态与稳定 anchor，不把全文、答案、完整任务 ID 数组或音频 URL 塞进 route state。
- 直接链接先验证来源、scope 和 task 归属；不存在／撤权／过期定位有明确恢复路径，不能静默打开别的章节。
- Web 后退先关闭可导航的帮助／会话层，最后回浏览列表；Mobile 按平台规则先处理键盘／顶层 sheet，再退出会话。无来路时回到对应来源概览。
- 列表页尚未重新加载目标行时，按稳定 anchor 恢复必要页；恢复失败才落回相邻有效位置。来源侧栏与内容滚动分别保存。

主题使用现有设计 tokens；新增文案走 `packages/i18n`，完成生产语言 key／复数／无障碍名称。RTL 保留语义导航镜像，英语正文与媒体时间方向保持正确。字母轨采用明确的物理左侧设计，手势坐标与正文方向分离，避免跟随文本翻转后计算错误。

Current Activity／analytics 延续已有确认事件边界：选来源、选句、展示答案按钮不是已完成复习；只有领域接受结果才发回答／完成。新增 category 与 scope 信息不能覆盖旧领域值，也不上传原文、问题或回答内容。

## 9. 实施顺序与交付标准

每个阶段交付实际可调用的接口或可操作的页面；前置契约完成后再接后续 UI。无需搭建新的验证平台或先做全库重构。

### 阶段 1：浏览模型、身份与读取

1. 定义来源、章／集、entry、task、locator、counts、scope 与分页模型；写出小型独立 fixture 的期望结果。
2. 实现真实账户范围的浏览查询、全量口径计数、搜索和索引桶；复用来源准入、Known 投影与 canonical 解析。
3. 增加 local resource／同步与共享 read model，保留 preview 的轻量用途，接好失效与本地未确认结果覆盖。
4. 定义拼音和 override 合同，补齐 sidecar 依赖；Pydantic 改动后运行 `pnpm turbo gen:types`，不手改生成 schema。

交付标准：能完整发现第二页以后的来源／章节／单集及未到期项；搜索和计数与分页无关；同名来源不合并；无效位置有明确状态；读取不创建任何学习记录。

### 阶段 2：复习范围与恢复合同

1. 扩展 Sentence 指定任务／范围准备与下一批选择，保留原回答／帮助 owner。
2. 增加薄的章节编排与返回 checkpoint；将 Article 完成后的新 scope 路径限制在本章。
3. 实现 Clip scope、旧 global 恢复、多 scope active pointer／唯一性迁移、冻结选择与显式 session item 回答；同步更新音频保护枚举。
4. 接通 local evidence、receipt、冲突、账户切换和 pending 恢复；新增协议保持旧输入兼容。

交付标准：混合章节两个领域独立完成；保存后下一项失败不会重答；旧活动 Clip 与未确认命令不丢失；任意合法已选片段可回答，单集入口不跨集。

### 阶段 3：整句帮助与 reader 接口

1. 增加 Review 四阶段整句 workflow、sentence follow-up target 与生成接入。
2. 复用通用会话／流组件，实现等待 Forgot 接受后再提交、草稿保留与目标切换取消。
3. 扩展 Web／Mobile 现有正文组件的显式选句与句尾入口；把 canonical index 从点击处一直传到 owner。

交付标准：任务 A、周围句 B、词目标 C 可独立存在；问 B 不回答 A，不增加 Article signal；问 A 的答案性问题先保存 Forgot；词查询和正文定位保持可用。

### 阶段 4：Web／Desktop 工作区

1. 接上两分类、工具栏、B 侧栏与来源拼图。
2. 实现章节卡、全书折叠列表、直接章节 session 和整合侧栏。
3. 实现单集卡、片段列表、播放器、完成后回听。
4. 接入分页、搜索、加载／空／错误状态、窄屏 chooser、旧路由兼容与返回恢复。

交付标准：能够从首页完成一条真实的章节和单集复习路径；不依赖 Mock 数据；Desktop 使用相同组件并保持 Local-Only 限制。

### 阶段 5：Mobile 工作区

1. 接同一共享模型，实现两分类和原生虚拟列表。
2. 实现字母索引的预览／确认／取消状态，真实拼音桶、同字母选择与可访问点选替代。
3. 接章节 reader、唯一底部 dock、章节 sheet 与四阶段帮助。
4. 接单集片段选择、音频 owner、回听、原生返回与键盘／safe area。

交付标准：不必打开 sheet 就能 Article 前后定位和完成；三个工具栏控件视觉同高；索引不会误确认、误评分或偏离页面边缘；关闭后原页面可继续操作。

### 阶段 6：收口与交接

1. 更新与被替换展示相关的测试，保留业务、恢复、撤权与幂等断言；移除无引用旧模式卡／pager，保留兼容路由。
2. 按下面矩阵做受影响范围验证，修复真实失败；不为通过而跳过红测。
3. 更新 `content-review-queues.md` 的两分类、范围会话与单集合同；必要时更新 local-data／contextual-lookup 文档，避免实现后文档仍规定旧唯一性或词级专用能力。
4. 确认生产包不含原型、Mock、内嵌媒体和演示开关，记录实际检查结果与剩余限制。

交付标准：两端交互达到本文基线，现有领域数据保持连续，文档与实现一致。发布／部署是后续操作，不包含在本次写计划中。

## 10. 最小验证矩阵

优先扩展既有覆盖；下表是各风险对应的最小可靠层，不要求每阶段重复全套。

| 范围              | 优先复用                                                                                                                                         | 必须证明                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| 浏览与计数        | `workspaceData.test.ts`、`useReviewWorkspaceData.test.tsx`、`useReviewHubReadModel.test.tsx`，新增查询服务测试                                   | 同名不同源、混合章投影数与 task 数、搜索全范围、分页后仍可达、Known／准入一致、单来源判断与搜索分离。                     |
| Sentence／Article | `useReviewQueue.test.tsx`、`learning.test.ts`、`learning.context.test.ts`、`readingReviewNavigation.test.ts`、两端 reader 行为测试               | Forgot 停留补救、保存／推进失败分离、Article 等待 signal、resume 与显式目标优先级、手动导航不作答、本章完成不跨章。       |
| Clip／本地升级    | `usePodcastReview.test.tsx`、`podcastClips.test.ts`、`podcastClipAudio.test.ts`、`test_podcast_clip_local_evidence.py`、相关 PostgreSQL 集成测试 | 旧 global／新 scope 恢复、同 clip 不重复占用、冻结批次、指定 pending 回答、重复操作幂等、待确认完成恢复、音频保护与回收。 |
| 整句帮助          | `contextualLookup/__tests__/`、`test_contextual_lookup_*`、现有解释与平台 stream tests                                                           | sentence target 不走词截断、阶段语言、Forgot 门禁失败保留问题、门禁期间换句、周围句无学习写入、关闭取消、流失败重试。     |
| Web 交互          | `ReviewHub.*.test.tsx`、`ReviewQueueSurface.behavior.test.tsx`、`PodcastClipReviewView.behavior.test.tsx`                                        | 来源与搜索独立、直接章／集入口、密度保锚点、键盘／焦点、后退恢复、已完成可浏览但不重答。                                  |
| Mobile 交互       | 既有 ReviewScreen／Clip tests、`ReadingReviewSheet`、`NativeSentence`／renderer Jest tests                                                       | 一个底栏、有效 target 导航、索引 preview／release／cancel、同字母多来源、虚拟行更新不重建正文身份、音频 lease 清理。      |

新增查询与会话 schema 变更同时检查生成类型与受影响包的 typecheck／lint；迁移需要 PostgreSQL 与 Desktop SQLite 的旧数据／pending 恢复用例。端到端测试使用独立小型合成数据与假流，不复制真实快照或调用收费 LLM。不要将组件私有实现细节写成大量脆弱断言。

实际实现后的少量运行验收集中在低层测试无法证明的行为：

- Web 宽／窄窗口：独立侧栏滚动、tooltip、搜索收放、返回锚点、句尾按钮不覆盖文字。
- Android／iOS：字母纵拖／横选／边缘滚动／取消，系统返回，sheet／键盘关闭后可再次打开，字体放大与底部 safe area。
- 章节：纯 Sentence、纯 Article、混合章各一条路径；恢复未完成 Article、未到期只读、周围句求助不误评分。
- 播客：同集多片段、跨集重新进入、已有 global／未确认会话恢复，真实切片停音与完成回听；不能仅靠播放器按钮状态声称已验证音频。
- Desktop：继承的工作区可用；触及 sidecar 依赖／SQLite scope 迁移时再做相应打包与本地恢复检查。

实施期验证使用隔离的本地后端和生产数据副本，学习写入仅发生在该副本。已运行 PostgreSQL／Desktop SQLite 39 迁移、领域与客户端定向测试、Web 构建及 Desktop smoke/E2E；Android 真机已验证 Sentence 保存／推进及周围句真实 AI 帮助，Web 已验证 Article 显式完成和 Podcast 片段作答／实际回听，Android／iOS 已验证共享底部抽屉及评分按钮布局。重新到期的 Clip 在旧 global 会话未完成时可启动新的 episode due 会话，旧成员和已存答案保持不变。待同步回答以同一 operation 重试，最终只接受一次；其范围复习入口在待同步时不可用。

最终追加反馈将两端 Context／Compact 文字按钮改为带无障碍名称的双图标切换。Web 1440／375／320 宽度已验证选中态、预览显隐与搜索，实际滚动后的 1440／375 密度往返保持同一条目的位置；Android 长列表及短列表末尾往返保持原锚点，iOS 已验证图标、预览与来源选择器。Web Sentence reader 的任务标题、下一项／上一项定位和整句帮助在最后修改后再次通过实际运行检查。

最终定向检查包括 Shared 135 项测试、Web 105 项行为测试、Mobile ReviewHub 6 项及封面准入 3 项测试、受影响包 typecheck，以及后端浏览 8 项测试和 Ruff。最后的 reader／锚点修正分别追加通过 76 项 ReadingMode 测试、6 项 ReviewHub 测试与 Web typecheck／ESLint；未通过重复全库测试代替针对性覆盖。

提交检查补齐了读取归属：浏览同步默认由本地 resource owner 调用共享认证传输，页面不直接引用底层网络函数；三个新 hooks 纳入自动边界检查，既有封面传输、后端选择及全局播放器明确登记为有限 owner。两处章节按钮的无障碍名称改为完整翻译模板。SQLite／IndexedDB 的上下文测试补充来源、版本与准确／不可用定位断言，相关 43 项测试通过。调整后 Web 和 Android 再次实际打开阅读／播客列表及集内界面，sources／units／entries 均取得新的 HTTP 200 响应。

完整 Web 行为门禁另外发现并修复了两个集成点：正文外层保留唯一的 `data-sentence-idx` 滚动锚点，整句帮助改用独立标记；Home 的空闲预热改读新工作区的两分类来源／章节窗口，保留只读本地数据约束。测试实际点击整句帮助，并在阻塞底层存储读取时断言保存的章节立即可见。相关 Web 31 项及 Mobile 3 项测试通过。与并行内容元数据读取重构合并后的后端浏览／上下文／播客服务检查通过 48 项测试；生成的两份 API 类型与当前模型逐字节一致。

最终完整 `pnpm test:ci` 门禁通过 17/17 个任务，包括 Shared 3453 项、Web 基础 1555 项／UI 1212 项、Mobile Jest 1460 项／Vitest 2247 项及相应类型／静态检查。Mobile Storybook 分类表已同步为 Review Workspace，28 项目录测试及生成索引检查通过。后端／共享逻辑两批提交的 Web bootstrap 门禁均按既有重试策略通过，其中 Home 首次显示超过 5 秒断言期限；这些波动保留在验收记录中，没有调整重试或超时配置。Web／Desktop 批次通过 13/13 项门禁，Mobile 批次通过完整测试、静态与端点审计。

Android 性能使用同一条 18 步路径，先通过功能重放，再同时采集 React／Hermes 与 Perfetto。基线及最终两轮均完整通过。修正回调引用与折叠条目的读取挂载后，仅由打开回调变化造成的章节卡重渲染从 46 次降为 0，最慢 React 提交从约 572ms 降为两轮均约 389ms。开发版仍有长提交，原生帧尾延迟也有波动；这些是诊断结果，不代表发布版帧率或性能预算已达标。

覆盖限制：活动索引手势同时按系统返回未单独录制；横屏请求后应用仍保持竖屏，因此没有横屏验收结论；最终 iOS 图标检查未重跑此前的 reader／大字体路径。所有 profiler 已停止，设备设置已恢复。详细运行证据保存在忽略目录 `.local/review-workspace-validation/`，本地验收报告为 `docs/reports/2026-12-19-reading-library/2026-11-14-review-workspace-verification.md`；它们及含真实内容的原型均不随产品发布。

## 11. 上下文覆盖记录

写计划前已完整核读两个原型的作者 CSS、DOM、交互 JS 及其差异；大型内嵌封面／音频／正文快照仅核对边界、结构和身份映射，不逐字读媒体字节，也未重新访问生产数据。

生产核查覆盖首页／preview／本地投影、Web 与 Mobile 会话容器、共享回答与帮助 hooks、Sentence／Reading／Clip 本地 feature owners、音频保护、两端完整 reader 主流程、Mobile 三层正文 renderer、API façade、Pydantic／ORM、router、查询／命令／排期／会话服务、canonical 身份／位置解析，以及直接相关现有测试源码。Web 底层通用 token 算法、通用存储驱动、解析器、PDF／漫画与其他播放器内部实现未展开；本文不要求重构这些无关模块。

旧研究文档记录了多轮已被替代的过滤行、章节中间页、搜索清空行为和计数口径，不能逐条当作本次需求。本计划以最后确认的交互收口，并将查明的生产接口缺口纳入实施步骤。
