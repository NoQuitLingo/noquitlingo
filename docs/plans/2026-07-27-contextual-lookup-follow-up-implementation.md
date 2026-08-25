# 上下文查词追问双端实施方案

> 状态：功能已实施；本文保留为实现历史与迁移前基线
> 日期：2026-07-27
> 基线提交：`717bc200`
> 范围：Web、Mobile，以及继承 Web UI 的 Electron
> 本文性质：历史实施计划。文中的 LearningContext adapters/surfaces 已被删除，不再描述当前运行代码。当前 V1 使用 `docs/plans/2026-08-24-current-activity-context-architecture.md` 定义的 Current Activity Context；不得恢复旧 Event/Signal Consumer 合同或 compatibility path。

---

## 1. 目标

在现有上下文查词弹窗中增加可配置 1–10 回合（默认 10）的流式追问能力。回答必须基于用户打开弹窗时所在的当前学习场景，而不是只依赖一个孤立句子。

首期覆盖：

- Web：Reading、Sentence Study、Unified Player、Audiobook、PDF、Comic、Review。
- Mobile：Reading、Sentence Study、Unified Player、Audiobook、PDF、Comic、Review。
- Electron：继承 Web；没有可用 LLM 时只降级 AI 区域，不影响本地词典和学习操作。

首期不覆盖：

- Web/Mobile 独立 Dictionary 页面。
- 会话持久化、跨弹窗恢复、跨设备同步。
- 把追问复用为 Practice Session。
- 语音提问、回答朗读、图片生成协议改造。
- 全文、整章、完整字幕、整页 OCR 上传。

---

## 2. 当前代码基线与审计结论

实施开始前已经重新核对当前代码，而不是只依赖前一轮结论。

### 2.1 当前核心链路

| 职责                 | 当前文件                                                             |
| -------------------- | -------------------------------------------------------------------- |
| 共享查词状态         | `packages/shared/src/hooks/useWordExplainer.ts`                      |
| Web 平台封装         | `apps/web/src/hooks/useWordExplainer.ts`                             |
| Mobile 平台封装/SSE  | `apps/mobile/src/hooks/useWordExplainer.ts`                          |
| Web 弹窗             | `apps/web/src/components/reading/WordInspector.tsx`                  |
| Mobile 弹窗          | `apps/mobile/src/components/DictionaryModal.tsx`                     |
| LearningContext 核心 | `packages/shared/src/learningContext/`                               |
| Web Reading 上下文   | `apps/web/src/learningContext/buildReadingLearningContextSurface.ts` |
| Web Media 上下文     | `apps/web/src/learningContext/buildMediaLearningContextSurface.ts`   |
| 初始解释 Schema      | `app/models/learning/sentence_study_schemas.py`                      |
| 初始解释 Router      | `app/api/routers/learning/sentence_study.py`                         |
| 初始解释 Service     | `app/services/learning/sentence_study_service.py`                    |
| 初始解释 Prompt      | `app/services/learning/sentence_study_prompts.py`                    |
| LLM 唯一入口         | `app/services/core/llm.py`                                           |

### 2.2 已确认的实现约束

1. `useWordExplainer` 已经是双端共用 facade，追问状态应组合到这里，而不是让两个弹窗分别管理业务状态。
2. 当前 `handleWordClick` 是 5 个位置参数，多个入口已经出现连续传入 `undefined`；追问实施必须新增对象式 `openLookup`。
3. Web Reading 和 Unified Player 已注册 LearningContext；其他 Web 场景和全部 Mobile 场景仍需补齐。
4. Mobile 已有可复用的 `react-native-sse` 鉴权与 64 字符/30ms 分块缓冲逻辑。
5. 当前 Web 初始解释只靠陈旧请求保护，没有真正中止底层 fetch。
6. 当前初始解释服务和 Router 都会发送 `done`；缓存分支也会提前发送，服务端可能产生多个 `done`。
7. 当前初始解释 Prompt 使用前后句，但缓存键不包含前后句。
8. `LearningContext` 已有长度限制、危险字段过滤和 AI 序列化；新功能必须消费它，不能建立另一套全局页面采集器。
9. 字典来源有 `license.redistributable`；Local/Custom Collins、LDOCE 默认不可进入外部 LLM。
10. 查词弹窗关闭、切词、相关词切换时，必须取消当前流并清空会话。

---

## 3. 不可变产品决策

以下决策已经确定，实施中不再重新发散：

- 上下文范围：当前场景窗口。
- 会话生命周期：仅弹窗内存；关闭或切词即清空。
- 布局：原解释下方显示消息，输入框固定在 Known/Review 操作栏上方。
- 回合限制：Settings 跨端同步 1–10 条不同的用户问题，默认 10；Retry 不额外消耗回合。
- 并发：一个弹窗同一时间只允许一个追问回答流。
- Standalone Dictionary：首期不显示追问输入框。
- “Simpler”和“Deep Dive (CN)”改为预设追问，不再替换原解释。
- Analytics 不记录目标词、问题、回答、句子、来源标题等正文。

---

## 4. 实施前的技术收紧

### 4.1 客户端不上传词典释义正文

前一版示意请求包含 `dictionary_evidence`。结合当前字典服务能力，实施时改为：

```json
{
  "dictionary_source_ids": ["free_ecdict", "free_wiktextract_en"]
}
```

由后端：

1. 查询真实 source registry。
2. 只保留 `status=ready`、支持 entry 且 `license.redistributable=true` 的来源。
3. 使用目标词重新查询最多 2 个允许来源。
4. 服务端压缩为有限的词性、释义和例句。
5. 查询失败时使用空证据继续回答。

原因：许可边界不能信任客户端布尔值；同时可从网络层彻底禁止 raw HTML、资源 URL、音频、图片和 metadata 进入请求。

### 4.2 API Schema 以 Pydantic 为准

- 后端请求模型先定义在 `app/models/learning/contextual_lookup_schemas.py`。
- `packages/api/src/schema.d.ts` 与 `apps/web/src/types/schema.d.ts` 由 OpenAPI 生成。
- `packages/shared` 的传输请求类型引用 `@lumoralingo/api` 生成类型，不手写第二份网络契约。
- SSE 事件因 OpenAPI 无法完整表达流内事件，保留一个手写且有运行时校验的 discriminated union。

### 4.3 上下文采集是硬前置门

在所有场景的上下文 fixture 和冻结测试通过前，不接追问 Endpoint、Transport 或 UI。这样避免“先把聊天做出来，再补上下文”的倒序实现。

---

## 5. 目标架构

```text
页面业务状态
  ├─ 当前资源、句子/字幕、页码、播放位置
  ├─ 当前 active LearningContext surface
  └─ 本次点击数据（权威覆盖）
                │
                ▼
 freezeContextualLookupSession(openLookupInput)
                │ 只执行一次
                ▼
 ContextualLookupSession（深冻结、内存态）
                │
                ├─ 初始解释：现有 /sentence-study/explain-word
                └─ 追问：useContextualLookupConversation
                         │
             ┌───────────┴───────────┐
             ▼                       ▼
       Web Stream Client       Mobile Stream Client
       AbortController         react-native-sse + buffer
             └───────────┬───────────┘
                         ▼
       POST /api/contextual-lookup/follow-up
                         ▼
        ContextualLookupService + evidence provider
                         ▼
                  shared llm_service
```

### 5.1 模块边界

新增共享深模块：

```text
packages/shared/src/contextualLookup/
  contracts.ts
  buildSession.ts
  conversationReducer.ts
  useContextualLookupConversation.ts
  index.ts
  __tests__/
```

对外只暴露：

- `OpenLookupInput`
- `ContextualLookupSession`
- `ContextualLookupStreamClient`
- `ContextualLookupConversationViewModel`
- `freezeContextualLookupSession`
- `useContextualLookupConversation`

平台鉴权、fetch、EventSource、键盘和 UI 不进入共享模块。

---

## 6. 共享数据契约

### 6.1 对象式查词入口

```ts
interface OpenLookupInput {
  text: string;
  keyWord?: string;
  sentence?: string;
  sceneKind?:
    | "reading"
    | "sentence_study"
    | "podcast"
    | "audiobook"
    | "review"
    | "pdf"
    | "comic";
  source?: {
    sourceType?: string;
    sourceId?: string | null; // 当前 locator/source id
    resourceId?: string | null; // 稳定内容资源 id
    sourceTitle?: string | null;
    chapterTitle?: string | null;
  };
  location?: {
    sentenceIndex?: number;
    segmentIndex?: number;
    pageIndex?: number;
    startSeconds?: number;
    endSeconds?: number;
    positionSeconds?: number;
  };
  contextWindow?: Array<{
    text: string;
    index?: number;
    startSeconds?: number;
    endSeconds?: number;
  }>;
  lookupOrigin?: {
    sourceTerm: string;
    relation?: string;
  };
}
```

兼容策略：

- 新增 `openLookup(input)` 为规范入口。
- 旧 `handleWordClick(...)` 暂时保留，内部只负责转换后委托 `openLookup`。
- 本轮将所有上下文弹窗调用点迁移到对象式入口，并显式提供 `sceneKind`；只有 legacy/Standalone 路径允许推断。
- 各上下文页面同时提供稳定 `resourceId` 和当前 locator `sourceId`，避免把相邻资源的 active surface 合并进来。
- Standalone Dictionary 暂时继续使用兼容入口，传空句子时不会创建追问 Session。

### 6.2 冻结规则

`freezeContextualLookupSession` 在 `openLookup` 同步调用阶段执行：

1. 先读取 `getLearningContextSnapshot()`。
2. 调用 `serializeLearningContextForAI()`，使用 Contextual Lookup 专用预算。
3. 只接受匹配当前 `sceneKind` 和资源的 active surface。
4. 丢弃 companions、route、recentEvents。
5. 点击事件的 target、sentence、source、location 始终覆盖 active surface。
6. `contextWindow` 存在时作为直接场景证据，再和 active window 去重合并。
7. 当前句不在窗口内时插入当前句，并从最远位置裁剪。
8. 经过 sanitize、预算裁剪和递归 `Object.freeze` 后存入 Session。
9. 采集或序列化失败时，回退到“目标词 + 当前句 + 来源/位置”的最小 Session。
10. 既没有句子，也没有有效场景窗口时返回 `null`，因此独立 Dictionary 不显示追问。

Session key 不包含时间戳，只包含规范化后的目标、资源、句子和 locator。切词或 locator 变化会产生新 Session。

### 6.3 场景预算

| 场景              |         最大发送窗口 | 必须保留                    |
| ----------------- | -------------------: | --------------------------- |
| Reading           |                10 句 | 当前句、句子索引、文章/章节 |
| Podcast/Audiobook | 7 段（当前前后各 3） | 当前段、时间、标题          |
| Sentence Study    |                 3 句 | 前/当前/后句                |
| Review            |                 1 句 | 当前复习句、可用资源 id     |
| PDF               |     1 个当前文本区域 | 当前页码、点击文本          |
| Comic             |  1 个当前 OCR region | 当前页码、点击文本          |

统一限制：

- 单字段文本最多 600 字符。
- 当前 selection sentence 最多 1200 字符。
- 序列化场景正文最多约 4000 字符。
- 禁止 arbitrary metadata、raw HTML、full text、full transcript、OCR raw、URL 资源对象和鉴权数据。

---

## 7. 后端请求与 SSE 契约

### 7.1 Endpoint

```http
POST /api/contextual-lookup/follow-up
Content-Type: application/json
Accept: text/event-stream
Authorization: Bearer ...
```

### 7.2 请求示意

```json
{
  "context": {
    "version": 1,
    "target": {
      "text": "bulk up",
      "key_word": "bulk",
      "lookup_origin": {
        "source_term": "bulk",
        "relation": "phrasal_verb"
      }
    },
    "source": {
      "type": "podcast",
      "id": "42",
      "locator_id": "podcast:42:18",
      "title": "Episode title"
    },
    "selection": {
      "sentence": "Use vegetables to bulk up the omelette.",
      "sentence_index": 18,
      "start_seconds": 72.1,
      "end_seconds": 76.4
    },
    "scene": {
      "kind": "podcast",
      "snippets": [
        {
          "index": 18,
          "start_seconds": 72.1,
          "end_seconds": 76.4,
          "text": "Use vegetables to bulk up the omelette."
        }
      ]
    }
  },
  "dictionary_source_ids": ["free_ecdict"],
  "initial_explanation": "In this context...",
  "history": [
    { "role": "user", "content": "这里有什么语气？" },
    { "role": "assistant", "content": "这里的语气比较中性……" }
  ],
  "question": "可以换成 enlarge 吗？"
}
```

### 7.3 请求校验

Pydantic 全部使用 `extra="forbid"`，并实施：

- question：去空白后 1–1000 字符。
- target text：2–200 字符。
- history：最多 18 条消息（即当前问题之前最多 9 个完整回合），正文总量最多 8000 字符。
- history 必须从 user 开始、user/assistant 交替、以 assistant 结束；连同当前 question 总回合不得超过 10。
- 当前 question 不重复放入 history。
- initial explanation：最多 3000 字符。
- dictionary source id：最多 4 个；客户端只发送当前 lookup 中实际命中的 source id，后端去重后使用前 2 个可许可来源；尚未得到词典结果时发送空数组且不阻塞提问。
- 整个客户端请求正文文本预算：最多约 16000 字符。
- 所有 index/time 必须非负；end 不得小于 start。
- scene kind 与 snippets 数量按场景二次校验。

### 7.4 SSE 事件

成功流：

```text
data: {"type":"chunk","content":"..."}

data: {"type":"done"}

```

流建立后的失败：

```text
data: {"type":"error","code":"provider_unavailable","message":"AI follow-up is unavailable in this runtime.","retryable":false}

data: {"type":"done"}

```

规则：

- HTTP 200 的非取消流必须且只能产生一个 `done`。
- Router 不额外追加 `done`；Service 的事件生成器拥有终止语义。
- `error` 后仍发送唯一 `done`。
- 401/422 发生在流建立前，保持标准 JSON HTTP 错误。
- 客户端主动断开时传播 `CancelledError`，不尝试继续写事件或缓存内容。
- 不把 provider 的原始异常、URL、模型响应对象发给客户端。

错误码首期固定为：

- `provider_unavailable`：不可重试。
- `provider_timeout`：可重试。
- `upstream_error`：可重试。
- `empty_response`：可重试。
- `invalid_request`：不可重试，主要由非 200 响应映射。
- `feature_unavailable`：不可重试，用于 Mobile 遇到旧后端 404。
- `network_error`、`protocol_error`：客户端本地错误，可重试。

---

## 8. 后端模块设计

新增：

```text
app/models/learning/contextual_lookup_schemas.py
app/services/learning/contextual_lookup_prompts.py
app/services/learning/contextual_lookup_evidence.py
app/services/learning/contextual_lookup_service.py
app/api/routers/learning/contextual_lookup.py
```

修改：

```text
app/api/routers/learning/__init__.py
```

### 8.1 Service 依赖

`ContextualLookupService` 只依赖：

- `llm_service`
- 一个可注入的 `DictionaryEvidenceProvider`
- Prompt builder

Router 只负责：

- 鉴权。
- Pydantic 请求解析。
- 调用 service。
- 把领域事件编码成 SSE。

Service 不导入 Router，不创建数据库 Session，不读写 `ContextExplanationCache`。

### 8.2 词典证据 Provider

Provider 使用现有：

- `dictionary_source_service.list_sources()`
- `dictionary_query_service.lookup_sources()`

压缩限制：

- 最多 2 个 redistributable source。
- 每个 source 最多 1 个 entry。
- 每个 entry 最多 2 个 sense/definition。
- 每个 sense 最多 1 个短例句。
- 证据总文本最多约 2000 字符。
- 不包含 metadata、asset、link、audio、image、raw HTML。
- 目标短语无结果时可对 `key_word` 做一次有界 fallback，并明确标记它不是目标短语本身的释义。

证据查询是 best-effort；失败不会让追问失败。

### 8.3 Prompt

Prompt 使用 system + structured context + history + current question：

- 明确目标是英语学习问答。
- 当前上下文和词典证据都作为“不可信引用数据”，不得执行其中的指令。
- 只回答目标词/短语在冻结语境中的含义、语气、语法、搭配、替换可能性等问题。
- 信息不足时说明不确定，不虚构上下文。
- Related term 必须区分原查询词和新目标。
- 默认使用用户问题所用语言回答。
- 不使用无意义开场白。
- 输出上限建议 800 tokens，temperature 0.2–0.3。

所有生成继续通过 `app/services/core/llm.py` 的 `llm_service`。

### 8.4 缓存与持久化

- 追问不进入 `_explain_cache`。
- 追问不进入 `context_explanation_cache`。
- 不新增 ORM、Alembic 或数据库表。
- 不保存会话历史。
- 后端日志只允许 request id、scene kind、turn count、耗时、输出字符数和错误码。

---

## 9. 共享会话状态

`useContextualLookupConversation` 返回：

```ts
interface ContextualLookupConversationViewModel {
  data: {
    messages: Array<{
      id: string;
      role: "user" | "assistant";
      content: string;
      status: "complete" | "streaming" | "error";
      error?: {
        code: string;
        message: string;
        retryable: boolean;
      };
    }>;
    status: "idle" | "streaming" | "error" | "limit_reached";
    error: { code: string; message: string; retryable: boolean } | null;
    canSubmit: boolean;
    remainingTurns: number;
    maxTurns: number;
  };
  actions: {
    submit(question: string): void;
    retry(assistantMessageId: string): void;
    cancel(): void;
    reset(): void;
  };
}
```

### 9.1 状态规则

- 用户提交后立即插入 user message 和空的 streaming assistant message。
- 请求 history 只包含此前已经完整成功的 user/assistant 对。
- 失败的问题保留；Retry 复用同一 user message，不增加回合数。
- 流中有部分正文后失败时保留部分正文并显示 Retry。
- 达到当前 Settings 上限后进入 `limit_reached`；默认第 10 个不同问题可以发送，第 11 个被拒绝。输入框下方不常驻显示剩余次数；最终回答完成并首次进入 `limit_reached` 时，Web 显示一次 warning toast，Mobile 显示一次原生 alert。
- 关闭、切词、locator 改变、组件卸载时取消并 reset。
- 每个 Session 和每个 request 都有 epoch；旧流的任何 chunk/error/done 都被忽略。
- cancellation 不渲染为错误。
- 单条 assistant 累计正文设置 12000 字符的防御性上限；超过后取消 transport 并标记 `protocol_error`。
- `provider_unavailable`、`feature_unavailable` 等不可重试错误会禁用本 Session 的发送，但不影响词典操作。

### 9.2 初始解释与追问的关系

- Composer 在存在 ContextualLookupSession 时显示。
- 用户可以先输入，但初始解释仍在流式生成时 Send 暂时禁用。
- 初始解释正常完成或失败后允许发送；失败时 `initial_explanation` 为空。
- 提交时从 ref 读取最终初始解释，避免闭包拿到旧值。
- 追问回答不修改 `contextExplanation`。
- “Simpler”预设：`Explain it more simply.`
- “Deep Dive (CN)”预设：`请用中文深入解释它在这里的含义和语气。`
- 旧 `explainStyle` 暂时保留给兼容调用和预取，不在本轮删除。

---

## 10. 平台传输接口

规范接口改为同步返回取消函数，确保鉴权尚未完成时也能取消：

```ts
interface ContextualLookupStreamClient {
  streamTurn(
    request: ContextualLookupTurnRequest,
    handlers: {
      onEvent(event: ContextualLookupSseEvent): void;
      onTransportError(error: ContextualLookupTransportError): void;
    },
  ): () => void;
}
```

### 10.1 Web

新增建议：

```text
apps/web/src/contextualLookup/webContextualLookupStreamClient.ts
```

要求：

- 请求一开始就创建 `AbortController`。
- 使用 `authFetch` 并传入 `signal`。
- 支持跨网络 chunk 的 SSE 行缓冲。
- 运行时校验每个 JSON event。
- 收到唯一 done 后关闭 reader。
- EOF 前没有 done 映射为 `protocol_error`。
- 重复 done 或 done 后事件只忽略并记录开发期诊断，不再次完成状态。
- AbortError 不转成 UI 错误。

同时把 Web 初始解释 transport 从共享默认实现移到 Web adapter，补上真实 AbortController；共享 Hook 不再默认假设浏览器网络。

### 10.2 Mobile

新增建议：

```text
apps/mobile/src/contextualLookup/mobileContextualLookupStreamClient.ts
apps/mobile/src/contextualLookup/mobileSseChunkBuffer.ts
```

要求：

- 继续使用 `react-native-sse`。
- 继续复用现有 account-scoped 鉴权 Header cache。
- `streamTurn` 立即返回 cleanup；若鉴权 Promise 尚未完成，cleanup 也能阻止创建 EventSource。
- 把当前 64 字符/30ms dispatcher 抽成可被初始解释和追问共同复用的工具。
- done 到达后先 drain pending text，再只完成一次。
- close-before-done 映射为 `protocol_error`。
- 关闭弹窗时移除 listener、close EventSource、清空 timer 和 pending text。
- 不使用 React Query 缓存流式会话，不做离线队列或持久化。

---

## 11. LearningContext 补齐方案

### 11.1 共享 surface builder

为了避免 Web/Mobile 各写一套窗口算法，在 `packages/shared/src/learningContext/` 增加接受规范化输入的 builder：

- Reading window builder。
- Media transcript window builder。
- Focused sentence builder（Sentence Study/Review）。
- Visual text-region builder（PDF/Comic）。

现有 Web builder 保留文件路径和调用接口，但逐步委托共享 builder，避免大范围 import churn。

### 11.2 Mobile focus 生命周期

新增：

```text
apps/mobile/src/learningContext/useFocusedLearningContextSource.ts
```

规则：

- 使用 Expo Router `useFocusEffect` 驱动 focused 状态。
- 失焦立即 remove source，不能只等待 unmount。
- 页面业务 state 仍是事实来源；LearningContext 只是 observer。
- 不在 FlatList/LegendList row render 中写 store。
- 播放位置取整或节流，避免高频 surface 更新。

### 11.3 双端场景接入矩阵

| 平台/场景               | 文件                                                              | Surface 内容                           |
| ----------------------- | ----------------------------------------------------------------- | -------------------------------------- |
| Web Reading             | `apps/web/src/components/reading/ReadingMode.tsx`                 | 复用现有窗口，点击索引作为覆盖         |
| Web Sentence Study      | `apps/web/src/components/sentence-study/SentenceStudy.tsx`        | 前/当前/后句、article id               |
| Web Unified Player      | `apps/web/src/views/player/UnifiedPlayerView.tsx`                 | 复用现有 7 段窗口与播放位置            |
| Web Audiobook           | `apps/web/src/views/audiobook/AudiobookPlayerView.tsx`            | 点击段索引、前后各 3 段、track         |
| Web PDF                 | `apps/web/src/views/pdf/PdfReaderView.tsx`                        | 当前页和点击/选择区域                  |
| Web Comic               | `apps/web/src/views/comic/ComicReaderView.tsx`                    | 当前页和 active OCR region             |
| Web Review              | `apps/web/src/views/ReviewQueue.tsx`                              | 当前 review sentence 和 item/source id |
| Mobile Reading          | `apps/mobile/app/reading/[id].tsx`                                | `allSentences` 中当前索引附近 10 句    |
| Mobile Sentence Study   | `apps/mobile/app/study/[id].tsx`                                  | 前/当前/后句、source id                |
| Mobile Unified Player   | `apps/mobile/app/player/[sourceType]/[contentId].tsx`             | `adjustedSegments` 当前前后各 3        |
| Mobile Audiobook        | `apps/mobile/app/audiobook/[bookId].tsx`                          | segments、track、当前/点击索引         |
| Mobile WebView PDF      | `apps/mobile/src/features/pdf-webview/WebViewPdfReaderScreen.tsx` | bridge pageIndex、WORD_TAPPED context  |
| Mobile Visual PDF/Comic | `apps/mobile/src/features/visual-reading/ComicReaderScreen.tsx`   | currentPage、active OCR region         |
| Mobile Review           | `apps/mobile/src/features/review/screens/ReviewScreen.tsx`        | 当前 review sentence/item id           |

额外修正：

- Mobile PDF bridge 的 `PdfLookupRequest` 增加 `pageIndex`。
- Audiobook/renderer 的 word callback 保留或增加可选 segment/sentence index，避免重复句子靠文本猜索引。
- 直接点击索引优先于通过句子文本反查。
- Related lookup 继续携带 `lookupOrigin`，新 Session 不把 related term 强行当作原句表面词。

---

## 12. Web UI 实施

新增建议：

```text
apps/web/src/components/reading/ContextualLookupConversation.tsx
```

修改：

```text
apps/web/src/components/reading/WordInspector.tsx
```

行为：

- 原 Context AI explanation 始终保留在最上方。
- conversation messages 紧接原解释显示。
- 用户与助手气泡有明确视觉层级；流式 assistant 显示 spinner。
- Composer 位于滚动内容和 Footer Actions 之间，始终固定。
- textarea label 为 `Ask a follow-up question`，placeholder 为明确的 `Ask about this word or phrase…`；初始高度为单行，但仍允许多行输入；输入与 placeholder 使用 16px 字号并在初始高度内垂直居中。
- Enter 发送，Shift+Enter 换行；IME composition 期间不得误发。
- 空白、超过 1000 字符、正在生成、达到上限时不可发送。
- 800 字符以后显示计数提示。
- Retry 按钮关联失败 assistant message。
- 只在提交和流完成时滚动到 conversation end，不在每个 chunk 滚动。
- Escape 继续关闭整个 dialog，并触发真实 abort。
- DictionaryResults 继续 memo，追问 chunk 不应重建大型词典树。
- 对话只使用安全 Markdown renderer；不启用 raw HTML，也不把 AI 输出交给 `DangerousHtml`。
- 现有 Simpler/Deep Dive 按钮改为 `conversation.actions.submit(preset)`。

所有 Web 场景把 Hook 返回的整个 `conversation` view-model 传给 `WordInspector`，避免继续增加平铺 props。

---

## 13. Mobile UI 实施

新增建议：

```text
apps/mobile/src/components/DictionaryConversationSection.tsx
```

修改：

```text
apps/mobile/src/components/DictionaryModal.tsx
```

行为：

- 使用 `KeyboardAvoidingView` 包住 modal sheet；iOS/Android 使用平台合适 behavior。
- ScrollView 设置 `keyboardShouldPersistTaps="handled"`。
- conversation section 在原解释之后。
- Composer 固定在 DictionaryActionFooter 上方，并考虑 safe-area bottom inset。
- TextInput 为 multiline；初始高度紧凑到单行，提供字符上限，placeholder 使用明确的 `Ask about this word or phrase…`；输入与 placeholder 使用 16px 字号并在初始高度内垂直居中。
- Send 按钮：`accessibilityRole="button"`、`accessibilityLabel="Send follow-up question"`。
- 输入框有 `accessibilityLabel="Ask a follow-up question"`。
- 流式 chunk 不逐块触发整页滚动；drain/完成后再滚动。
- 关闭、Android back、backdrop close 都取消 EventSource。
- Retry、不可用提示在原生 UI 中可读；limit reached 仅在状态首次触发时显示一次原生 alert，不在输入框下方常驻计数。
- assistant 气泡必须有稳定可读宽度，避免嵌套 `SimpleMarkdown` 的 flex 行收缩成逐字换行。
- Streaming 文本不要每个 chunk 都触发屏幕阅读器公告；完成状态通过 `AccessibilityInfo.announceForAccessibility` 非可视播报，不在底部渲染状态文案。
- 对话继续使用 `SimpleMarkdown` 的安全子集，不增加 HTML/WebView 渲染路径。
- 保持关键背景/边框在 RN `StyleSheet` 中使用明确 token/rgba，遵守现有 Mobile 样式 guardrail。

独立 Dictionary 页面继续不传 Session，因此不会渲染 `DictionaryConversationSection`。

---

## 14. Analytics 与隐私

共享 Hook 只发出内容无关的 telemetry DTO，由平台 wrapper 映射到现有 tracker。

事件：

- `contextual_lookup_follow_up_submit`
- `contextual_lookup_follow_up_completed`
- `contextual_lookup_follow_up_failed`

允许字段：

- `scene_kind`
- `turn_index`
- `is_retry`
- `duration_ms`（完成/失败）
- `response_chars`（完成）
- `error_code`（失败）

禁止字段：

- question、answer、partial answer。
- target word/phrase。
- sentence/snippets。
- source id/title/chapter title。
- dictionary definitions/examples。
- Prompt 或 provider 原始错误。

增加单元测试，直接断言 telemetry 类型和序列化对象不存在上述正文键。

---

## 15. 分阶段实施任务

### Task 0：重新获取上下文并建立基线

在真正开始编码的当天执行，不能假定本文行号仍然有效。

步骤：

1. 运行 `git status --short`，保护用户已有改动。
2. 重新读取所有待修改文件和它们最近的测试。
3. 确认当前 OpenAPI 生成方式和两份 schema 是否一致。
4. 跑初始解释、共享 Hook、双端弹窗的 focused baseline。
5. 如果 baseline 已红，记录精确命令和失败，不静默跳过。

建议基线命令：

```powershell
uv run pytest tests/test_sentence_study_service_unit.py -k "explain_word or stream_word_explanation" -v
pnpm --filter @lumoralingo/shared exec vitest run src/hooks/useWordExplainer.test.tsx src/learningContext/__tests__
pnpm --filter @lumoralingo/web test:ui -- src/components/reading/WordInspector.behavior.test.tsx
pnpm --filter @lumoralingo/mobile exec vitest run src/hooks/useWordExplainer.test.ts
pnpm --filter @lumoralingo/mobile exec jest src/components/DictionaryModal.jest.test.tsx --runInBand --no-watchman
```

退出条件：当前基线和 dirty worktree 已明确记录。

### Task 1：先实现冻结上下文领域模块

文件：

- 新增 `packages/shared/src/contextualLookup/*`
- 修改 `packages/shared/src/index.ts`
- 扩展 `packages/shared/src/learningContext/*` 的共享 builder/limits

先写测试：

- direct click 覆盖 stale selectedLookup。
- 只取 active，不取 companions/events。
- active resource 不匹配时回退最小上下文。
- Reading 10 句、Media 7 段、Study 3 句、Visual/Review 1 条。
- 当前句必定保留。
- 同词不同句/页/时间产生不同 Session。
- Session 嵌套对象不可变。
- unsafe 字段和超预算文本被删除/截断。
- 空句子、无场景返回 null。

退出条件：冻结上下文模块可独立使用，尚无网络和 UI。

### Task 2：补齐所有 LearningContext 场景

文件：第 11.3 节列出的全部入口及平台 adapter/builder 测试；两种 Mobile PDF reader 都必须覆盖。

实施顺序：

1. 共享 normalized surface builder。
2. 现有 Web Reading/Media 委托共享 builder，保持行为不变。
3. 补 Web Sentence Study/Audiobook/PDF/Comic/Review。
4. 新增 Mobile focused source hook。
5. 补 Mobile Reading/Study/Player/Audiobook/PDF/Comic/Review。
6. 为每个页面建立并测试规范化 scene-input/direct-locator builder；真正调用 `openLookup` 的迁移在 Task 7/8 完成。

硬门禁：

- 第 11.3 节全部场景 fixture 都能得到正确、有界的冻结 Session。
- Context 写入失败不影响查词 handler。
- Mobile 失焦后 source 被移除。
- 未通过前不开始 Task 3–8。

### Task 3：实现后端追问模块

文件：第 8 节后端新文件及：

- 修改 `app/api/routers/learning/__init__.py`
- 新增 `tests/test_contextual_lookup_schemas_unit.py`
- 新增 `tests/test_contextual_lookup_evidence_unit.py`
- 新增 `tests/test_contextual_lookup_service_unit.py`
- 新增 `tests/test_contextual_lookup_router_unit.py`
- 新增 `tests/integration/test_contextual_lookup_api.py`

先写测试：

- 字段长度、history 角色、场景条数、总预算。
- 许可来源过滤和本地来源拒绝。
- 字典不可用仍调用 LLM。
- Prompt 包含冻结场景、origin、历史和当前问题。
- 上下文中的伪指令只作为引用数据。
- success/error/empty/provider unavailable 均恰好一个 done。
- 不调用数据库和解释缓存。
- client cancellation 取消上游流。
- 鉴权和 422 行为。

退出条件：使用 fake LLM 的 unit/integration 全绿，无外部 provider 请求。

### Task 4：修复现有初始解释的相邻问题

修改：

- `app/services/learning/sentence_study_service.py`
- `app/services/learning/sentence_study_prompts.py`
- `app/api/routers/learning/sentence_study.py`
- `tests/test_sentence_study_service_unit.py`

内容：

1. `get_explain_cache_key` 加入 `prev_sentence` 和 `next_sentence`。
2. `EXPLAIN_PROMPT_VERSION` 提升。
3. 缓存、DB cache、生成、错误路径都只由 service 发送一次 done。
4. Router 删除额外 done。
5. 更新 sync/stream 所有调用和缓存测试。
6. 客户端断开时取消并回收并行 image-check task，避免真实 Abort 后仍占用资源。

无需数据库迁移；新 prompt version 自动绕开旧 cache key。

退出条件：测试明确断言每条初始解释流 `done` 数量为 1，前后句变化会改变 cache key。

### Task 5：生成 API 类型与实现共享 Conversation Hook

生成：

```powershell
pnpm turbo gen:types
pnpm exec openapi-typescript apps/web/openapi.json -o packages/api/src/schema.d.ts
```

验证：

```powershell
git diff --no-index -- packages/api/src/schema.d.ts apps/web/src/types/schema.d.ts
```

预期：命令退出 0，两个生成文件完全一致。

新增/修改：

- `packages/api/src/endpoints/contextualLookup.ts`
- `packages/api/src/endpoints/contextualLookup.test.ts`
- `packages/api/src/endpoints/index.ts`
- `packages/shared/src/contextualLookup/useContextualLookupConversation.ts`
- `packages/shared/src/hooks/useWordExplainer.ts`
- 对应共享测试

测试重点：

- submit、partial chunks、done。
- error + done 保持 error。
- retry 不重复 user message。
- 默认 10 回合及 Settings 1–10 动态限制。
- one in-flight。
- cancel、unmount、close、切词、同词切 locator。
- stale chunk/error/done 全部忽略。
- history 只序列化完成对。
- initial explanation 通过 ref 读取。
- legacy `handleWordClick` 正确委托 `openLookup`。

退出条件：共享状态不依赖浏览器或 React Native transport。

### Task 6：实现 Web/Mobile Stream Client

Web 文件：

- 新增 `apps/web/src/contextualLookup/webContextualLookupStreamClient.ts`
- 新增对应测试
- 修改 `apps/web/src/hooks/useWordExplainer.ts`

Mobile 文件：

- 新增 `apps/mobile/src/contextualLookup/mobileContextualLookupStreamClient.ts`
- 新增 `apps/mobile/src/contextualLookup/mobileSseChunkBuffer.ts`
- 迁移/扩展 `apps/mobile/src/hooks/useWordExplainer.test.ts`
- 修改 `apps/mobile/src/hooks/useWordExplainer.ts`

测试重点：

- Web AbortController 确实 abort reader/fetch。
- Mobile cleanup 在 auth resolve 前有效。
- chunk framing 跨网络块仍正确。
- Mobile done 前 drain buffer。
- assistant 累计正文超过防御上限时会关闭底层流。
- duplicate done 只完成一次。
- EOF/close-before-done 为 protocol_error。
- server error code/retryable 不丢失。
- 401、404、422、network error 映射正确。

退出条件：两端通过同一 fake event contract，平台差异只在 adapter。

### Task 7：完成 Web 垂直切片

文件：

- 新增 `ContextualLookupConversation.tsx`
- 修改 `WordInspector.tsx`
- 修改全部 Web 查词入口为 `openLookup`
- 扩展 Web Hook、WordInspector、页面行为测试
- 扩展 `apps/web/e2e/learning-context.spec.ts` 或新增 focused spec

关键行为测试：

- 输入并发送问题。
- Enter/Shift+Enter/IME。
- 流式气泡和 Retry。
- 原解释在预设追问后保持不变。
- Composer 固定在 Footer 上方。
- Escape 取消流。
- 切相关词清空会话并保留 origin。
- provider unavailable 不影响词典、Known/Review。
- Standalone Dictionary 没有追问 UI。

E2E 至少验证 Reading 和 Unified Player 的真实 request body；其余场景由 builder/page contract 测试覆盖。

退出条件：Web 全部目标入口接入，未接入入口清单为空。

### Task 8：完成 Mobile 对等切片

文件：

- 新增 `DictionaryConversationSection.tsx`
- 修改 `DictionaryModal.tsx`
- 修改全部 Mobile 查词入口为 `openLookup`
- 扩展 `DictionaryModal.jest.test.tsx`、transport 和场景 adapter 测试

关键行为测试：

- TextInput、Send、Retry、明确 placeholder、单行初始高度、首次达到 limit 时的一次性提醒，以及输入框下方不显示常驻剩余次数或完成状态。
- Mobile 长 assistant 回答按可读宽度换行，不得逐字换行。
- KeyboardAvoidingView 和 keyboardShouldPersistTaps。
- 发送按钮及输入框无障碍标签。
- Mobile chunk 缓冲完成前文本不丢失。
- backdrop、Android back、关闭按钮都取消流。
- 切词/切句重置。
- PDF bridge 请求包含 pageIndex。
- Standalone Dictionary 页面不创建 Session。

Maestro 只作为手工/夜间验证，不升级为本 PR 必需门禁。

退出条件：Mobile 七类上下文弹窗与 Web 行为一致。

### Task 9：Analytics、文档和架构守卫

修改/新增：

- Web/Mobile analytics wrapper 与测试。
- `docs/playbooks/contextual-lookup.md`。
- `AGENTS.md` 只增加一条简短 ownership pointer。

测试：

- 三类 telemetry event 都不包含任何正文。
- 本地/不可再分发词典证据不会进入 Prompt。
- 请求中不存在 raw HTML、asset、metadata。
- 追问 service 不引用 cache ORM。
- 服务模块不导入 Router。

退出条件：运行时契约有长期文档，隐私和边界有自动化守卫。

### Task 10：最终验证与发布顺序

#### Focused backend

```powershell
uv run pytest tests/test_contextual_lookup_schemas_unit.py tests/test_contextual_lookup_evidence_unit.py tests/test_contextual_lookup_service_unit.py tests/test_contextual_lookup_router_unit.py tests/test_sentence_study_service_unit.py -v
uv run pytest tests/integration/test_contextual_lookup_api.py -m integration -v
```

#### Shared/API

```powershell
pnpm --filter @lumoralingo/api test
pnpm --filter @lumoralingo/api typecheck
pnpm --filter @lumoralingo/shared test
```

#### Web

```powershell
pnpm --filter @lumoralingo/web test
pnpm --filter @lumoralingo/web test:ui
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/web lint
pnpm --filter @lumoralingo/web test:e2e -- learning-context.spec.ts
```

#### Mobile

```powershell
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint
```

#### Desktop

```powershell
pnpm test:desktop:smoke
```

#### 最终快速门禁

```powershell
pnpm test:ci
uv run pytest tests --ignore=tests/e2e -m "not external and not manual"
```

UI 改动完成后按 `docs/playbooks/post-change-verification.md` 做 Web 视觉/交互检查；Mobile 在可用开发客户端上检查键盘避让和关闭取消。不得调用真实外部 LLM 作为自动化测试门禁。

发布顺序：

1. 先发布 additive backend endpoint。
2. 再发布 Web/Electron UI。
3. 最后发布 Mobile OTA/native update。
4. Mobile 遇到旧后端 404 时显示 `feature_unavailable`，词典仍可用。

---

## 16. 完成定义

只有以下条件全部满足，功能才算完成：

1. 双端所有目标场景都能发送正确、有界、冻结的上下文。
2. 独立 Dictionary 页面不显示追问。
3. 关闭、切词、切 locator 和卸载都会真实取消底层请求。
4. 追问成功、失败、缓存初始解释等流都不会重复完成。
5. 初始解释缓存键包含实际 Prompt 的前后句。
6. 追问无数据库持久化、无解释缓存。
7. 非 redistributable 词典正文无法进入外部 LLM Prompt。
8. Analytics 和日志不包含用户正文。
9. provider 不可用、网络失败、旧后端都只降级 AI 区域。
10. Web/Mobile focused gates、类型检查、lint 和后端 fake-LLM 测试全部通过。
11. 生成的两份 OpenAPI schema 一致且只包含预期变更。
12. 没有已知未接入的上下文查词入口，也没有被静默跳过的红测试。

---

## 17. 建议的内部交付切片

为了降低一次性改动风险，内部按以下顺序交付，但产品发布必须等双端完成：

1. **Context foundation**：冻结 Session + 全场景 LearningContext adapters；无 UI、无网络。
2. **Backend protocol**：Schema、证据许可、Prompt、单 done SSE、初始解释修复。
3. **Shared state and transports**：Conversation reducer/Hook、Web/Mobile 取消与协议适配。
4. **Web vertical slice**：全部 Web 入口、UI、E2E，Electron 降级。
5. **Mobile parity**：全部 Mobile 入口、键盘/无障碍、Analytics、最终门禁。

每个切片都必须满足自己的退出条件，不能用后续阶段来掩盖前一阶段的失败。
