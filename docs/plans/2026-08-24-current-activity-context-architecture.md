# Current Activity Context 一次性替换架构

**状态：** 已接受并实施；当前运行 V1  
**日期：** 2026-08-24  
**范围：** Shared、Web、Mobile、Desktop Context Inspector，以及最小化的未来 Agent Tool 扩展缝隙  
**迁移策略：** 一次性替换已完成。当前实现不保留旧 Consumer 合同、不双写 old/new 路径，也不提供 compatibility adapter。

**阅读约定：** 标为“当前运行 V1”的内容描述仓库现状；“目标/方向”描述已接受的长期约束或用于解释迁移决策的概念模型，不代表存在第二套尚在运行的 API。精确导出合同以 `packages/shared/src/currentActivity/types.ts` 和 `@lumoralingo/shared/current-activity` 为准。

## 1. 决策

LumoraLingo 只向 Context Consumer 暴露一个实时模型：

> **Current Activity Context：** 对“用户正在进行什么、刚刚确认发生了什么”的有界、结构化回答。

现有 Current Context、Context Event、Derived Behavior Signal 和泛化 Activity Behavior 不再作为 Consumer 必须分别理解的产品概念。目标链路是：

```text
权威领域状态 + 近期已确认 Activity Facts
                    ↓
             各领域 Activity Projector
                    ↓
             Current Activity Context
                    ↓
             结构化数据 + narration
                    ↓
             Inspector / 未来 Agent
```

这不是 Event Sourcing。当前状态直接来自领域拥有者并进入 `ongoing`；近期事实只保留无法从最新状态恢复、但在短时间内仍有意义的确认动作。确定性短窗 Pattern 在内部基于 Facts 计算。单次 Action 与多 Fact Pattern 保持不同生成方式和 TTL，但统一进入有界 `recent` 列表，不再形成多个 Consumer 层。

Current Activity Context 是唯一 Consumer read contract，但不是产品状态的真相源。Podcast Store/Native ledger、backend Review transition、词汇掌握状态、进度记录等仍然权威；Context 可以随时清空和重新投影。

## 2. 产品目标

感知层只有一个核心职责：

> 可靠检测并描述用户正在进行什么，以及刚刚确认发生了什么。

它必须能表达例如：

- 用户正在浏览 Podcast Downloads，同时 Episode 继续在后台播放；
- 当前播放到 02:31 / 30:00，速度为 1.5×，Live CC 已同步；
- 用户正在阅读某一句，同时打开了一个 lookup companion；
- 用户正在回答 Review item，并请求了第二阶段帮助；
- 用户在当前短时间窗口内反复播放了同一媒体片段。

Inspector 用户不应先理解内部 Event JSON 才能判断捕获结果。未来 Agent 也读取同一份有界结构；它以后可以调用已注册的客户端或后端 Tool，但 Agent orchestration 和 Tool 系统不属于本次实现。

## 3. 对外与内部语言

### 3.1 Consumer 只认识一个模型

Consumer 只需要理解：

- `CurrentActivityContextV1`；
- `ongoing`：现在仍在进行的 activity，其中 primary/companion 只是并发选择角色；
- `recent`：刚刚确认的 Action 或确定性 Pattern；
- freshness 与 provenance；
- 从结构确定性生成的瞬时 narration。

### 3.2 Runtime 内部可以保留不同生命周期

Runtime 可以在内部使用：

- **Domain state：** 领域 Store、service 或 Native ledger 拥有的最新状态；
- **Activity Fact：** 无法从最新状态可靠恢复、已被权威边界确认的有界语义事实；
- **Pattern Reducer：** 从 Facts 确定性计算会过期的短窗 Pattern，例如 40 秒内回放 3 次；
- **Activity Contribution：** 一个 domain/source 投影出的当前 activity 贡献。

这些是 runtime/diagnostic 概念，不是多个并列的 Consumer 数据层。

### 3.3 持久数据继续独立

Current Activity Context 保持本地、易失：

- 内容安全 Analytics 可以继续把非权威行为事实写入现有持久管线；
- Domain Evidence 继续保存普通业务 mutation 的权威结果；
- Context Runtime 不增加新的 backend 历史、推荐数据库或 Evidence 副本。

## 4. 当前运行 V1 数据模型与已接受类型方向

模型必须支持并发 activity。前台页面、后台播放和当前 lookup 可以同时重要。以下顶层结构是当前运行合同；示例省略的实际导出名称带 `V1` 后缀。

```ts
export interface CurrentActivityContextV1 {
  version: 1;
  revision: number;
  generatedAt: string;
  ongoing: {
    primary?: ActivitySnapshotV1;
    companions: ActivitySnapshotV1[];
  };
  recent: RecentActivityItemV1[];
  freshness: ActivityContextFreshnessV1;
}

export interface ActivitySnapshotBase {
  domain: string;
  activity: string;
  source: ActivitySourceRef;
  resource?: BoundedActivityResourceRef;
  updatedAt: string;
}

export interface ActivitySourceRef {
  producerId: string;
  sourceId: string;
  platform: "web" | "mobile" | "desktop" | "browser_extension";
  role: "primary" | "companion" | "ambient";
  attention: "focused" | "visible" | "background" | "stale";
}

export interface BoundedActivityResourceRef {
  type: string;
  id?: string;
  title?: string;
  sourceId?: string;
  sourceTitle?: string;
}

export interface ActivityContextFreshness {
  updatedAt: string;
  stale: boolean;
  staleSourceIds: string[];
}
```

当前运行 V1 使用 `ActivitySnapshotV1` 外壳和 discriminated `ActivityState` union，而不是把状态降级为统一 `Record<string, unknown>`：

```ts
export interface ActivitySnapshotV1 extends ActivitySnapshotBase {
  state?: ActivityState;
}

export type ActivityState =
  | RouteActivityState
  | NavigationActivityState
  | ReadingActivityState
  | MediaActivityState
  | PodcastPlaybackActivityState
  | FocusedSentenceActivityState
  | VisualTextRegionActivityState
  | GenericActivityState;
```

其中稳定学习领域使用有判别字段的 typed state；route/低信息量旅程才使用受限 generic state。`PodcastPlaybackActivityState` 明确承载 playback、source/queue 和 bounded Live CC 状态。将来若拆成按领域命名的 `ActivitySnapshot` union，仍必须保持这一 Consumer 形状和相同边界，不得引入第二套模型。

近期内容必须是复数且有界。单次确认动作与多 Fact 模式使用 discriminated union；共同外壳只负责 Consumer 列表形状，不抹平生成和生命周期差异：

```ts
export type RecentActivityItemV1 =
  | RecentActivityActionV1
  | RecentActivityPatternV1;

export interface RecentActivityActionV1 extends RecentActivityItemBaseV1 {
  kind: "action";
}

export interface RecentActivityPatternV1 extends RecentActivityItemBaseV1 {
  kind: "pattern";
}
```

重复回听不会替换稳定 Ongoing Activity identity：

```text
ongoing.primary = podcast/listening
recent += { kind: "pattern", type: "media.segment_repeated.v1" }
```

禁止把 primary activity 改成 `repeated_listening`。

## 5. 目标架构

```mermaid
flowchart TB
  subgraph Entry[业务入口]
    UI[UI / Screen]
    KEY[Keyboard / Shortcut]
    EXT[OS / Native external fact]
    FUTURE[未来 Tool wrapper]
  end

  subgraph Domain[领域拥有的感知 seam]
    CAP[Observable Domain Capability]
    AUTH[权威 state / outcome]
    FACT[Confirmed Activity Facts]
    PROJ[Per-domain Activity Projector]
  end

  subgraph Core[通用 Activity Context Core]
    AGG[Activity Context Aggregator]
    PATTERN[Bounded Pattern Reducers]
    CURRENT[Current Activity Context]
    DIAG[Runtime Diagnostics]
  end

  subgraph Consumer[Consumers]
    NAR[Deterministic Narrator]
    INS[Context Inspector]
    AGENT[未来 Agent]
  end

  UI --> CAP
  KEY --> CAP
  FUTURE -. 以后 .-> CAP
  EXT --> CAP
  CAP --> AUTH
  AUTH --> FACT
  AUTH --> PROJ
  FACT --> PROJ
  FACT --> PATTERN
  PROJ --> AGG
  PATTERN --> AGG
  AGG --> CURRENT
  AGG --> DIAG
  CURRENT --> NAR
  CURRENT --> INS
  NAR --> INS
  CURRENT -. 以后 .-> AGENT
```

### 5.1 领域所有权

每个领域理解并拥有自己的：

- public commands；
- authoritative success/no-op/failure 边界；
- Web Audio、Native、OS 或 backend external facts；
- current-state selector；
- Activity Snapshot projector；
- bounded recent Action Facts；
- Analytics disposition 与 privacy projection。

通用 Core 不解释 Podcast、Review、Lookup、Reading payload。它只负责：

- `ongoing` 的 primary/companion 选择；
- source identity 与 provenance；
- bounded memory；
- ordering/deduplication；
- TTL 与 freshness；
- 通用 pattern reducer 生命周期；
- diagnostics；
- 最终 Context revision。

禁止一个全局 business switch。各领域 projector 必须保持为理解自身业务的 deep module。

## 6. Observable Domain Capability

系统性遗漏必须在业务边界解决，而不是通过 DOM click 监听解决。

### 6.1 强制规则

> 对用户有语义的 domain mutation 必须经过 Domain Capability，或作为 authoritative external fact 进入同一领域边界。

UI 不拥有 Context emission，也不直接修改底层领域状态。

迁移前：

```ts
function onSpeedClick() {
  setPlaybackRate(1.5);
  emitLearningContextEvent(/* ... */);
  trackEvent(/* ... */);
}
```

迁移后：

```ts
function onSpeedClick() {
  void podcastPlayback.setPlaybackRate({ rate: 1.5 });
}
```

Domain Capability 拥有结果：

```ts
export interface SetPlaybackRateInput {
  rate: number;
}

export interface SetPlaybackRateResult {
  changed: boolean;
  appliedRate: number;
}

export interface PodcastPlaybackCapability {
  setPlaybackRate(input: SetPlaybackRateInput): Promise<SetPlaybackRateResult>;
}
```

Capability 只有在速度确实应用后才更新权威 Store 并发布有界内部 Fact。Context/Analytics sink 失败永远不能让 playback command 失败。

### 6.2 Public command 与 external fact 必须穷尽分类

每个领域维护一份穷尽定义：

- public semantic commands；
- authoritative external facts；
- 每一项是更新 Ongoing Activity、投影 Recent Action、作为 Pattern input、同时贡献后两者，还是明确与 activity 无关。

Public API 与 coverage metadata 必须来自同一份定义，或由紧邻 API 的 exhaustive typed map 检查。不能把旧手工 interaction catalog 换成另一份无关的手工 Registry。

新增 command/fact 不能静默未分类。显式 `none` 必须说明原因。

### 6.3 保持抽象最小

本架构不要求通用 command framework 或事件平台。普通 typed controller/hook/service 只要满足所有权和穷尽分类规则，就可以作为 Domain Capability。

只有在 Podcast 切片证明重复后，才抽取例如：

- sink failure isolation；
- ID/sequence 生成；
- bounded fact publication；
- state-confirmed outcome correlation；
- test contract generation。

禁止预先建设通用 workflow engine、Event Sourcing system 或 Agent SDK。

## 7. State、Fact 与 Pattern

内部 Fact 至少保留稳定身份、source、单调 sequence 和 timestamp，以便 ordering/dedupe；payload 仍由各领域定义并受预算约束：

```ts
export interface ActivityFactV1 {
  id: string;
  type: ActivitySemanticTypeV1;
  domain: string;
  occurredAt: string;
  sourceId: string;
  sessionId?: string;
  sequence?: number;
  resource?: ActivityResourceRef;
  projection:
    | "recent_action"
    | "pattern_input"
    | "recent_action_and_pattern"
    | "diagnostic"
    | "none";
  payload?: Record<string, unknown>;
}
```

同一 session 使用稳定 `sessionId` 和单调 `sequence`；completion/exit 等 terminal fact 必须在领域边界去重。该 envelope 是内部协议，不暴露给 Consumer。

### 7.1 State 回答“现在什么是真的”

例如：

- 当前 Episode 与 feed；
- playing/paused；
- position 与 duration；
- playback rate；
- Live CC status/source；
- 当前 Review item 与 help stage；
- 当前 Reading sentence 与 active lookup。

高频 state 只替换旧值。播放位置更新不能每秒制造一个 Activity Fact。

### 7.2 Fact 保留有意义的近期 transition

例如：

- playback 确实开始；
- seek/rewind 已应用；
- playback rate 已应用；
- Live CC 进入 listening/synced；
- lookup 已完成；
- Review response 已接受；
- assistance 已请求；
- item 已推进。

UI request 不自动等于成功事实：

```text
点击 Play                  != playback started
playing confirmed           == playback started

点击 Live CC               != captions active
listening/synced confirmed  == captions active

点击 Review response       != response accepted
backend transition accepted == response recorded
```

如果 request 本身已经改变 activity，它也可以成为合法事实，但必须明确命名为 `requested`，不能冒充 terminal result。

### 7.3 Pattern 是内部计算

例如：

- 40 秒内同一媒体范围播放 3 次；
- 当前 item 使用了多个 assistance stage；
- 当前 activity window 内反复显式播放 pronunciation。

Pattern 必须 deterministic、bounded、expiring 且基于 Facts。结果以 `kind: "pattern"` 进入 Current Activity Context 的 `recent`，不形成独立 Consumer 模型，也不得诊断用户意图或能力。单次 Fact 若声明 `recent_action`，则独立投影为 `kind: "action"`；二者不会伪装成同一种运行时证据。

## 8. Podcast 垂直切片示例

从 Downloads 播放：

```mermaid
sequenceDiagram
  actor User
  participant Downloads
  participant Capability as Podcast Capability
  participant Audio as Web Audio / Media3
  participant State as Podcast State
  participant Runtime as Activity Runtime
  participant Inspector

  User->>Downloads: 播放已下载 Episode A
  Downloads->>Capability: playEpisode(source=downloads)
  Capability->>Audio: request playback
  Audio-->>Capability: playing confirmed
  Capability->>State: episode/playing/position/source
  Capability->>Runtime: playback_started fact
  Runtime->>Inspector: Current Activity Context
```

目标结构化结果：

```json
{
  "version": 1,
  "revision": 42,
  "generatedAt": "2026-08-24T10:02:31.000Z",
  "ongoing": {
    "primary": {
      "domain": "podcast",
      "activity": "browsing",
      "source": {
        "producerId": "desktop-renderer",
        "sourceId": "web:podcast-downloads",
        "platform": "web",
        "role": "primary",
        "attention": "focused"
      },
      "updatedAt": "2026-08-24T10:02:30.000Z",
      "state": {
        "type": "generic",
        "kind": "browsing",
        "data": { "view": "Downloads" }
      }
    },
    "companions": [
      {
        "domain": "podcast",
        "activity": "listening",
        "source": {
          "producerId": "desktop-renderer",
          "sourceId": "web:podcast-playback",
          "platform": "web",
          "role": "companion",
          "attention": "background"
        },
        "resource": {
          "type": "podcast_episode",
          "id": "episode-a",
          "title": "Episode A"
        },
        "updatedAt": "2026-08-24T10:02:31.000Z",
        "state": {
          "type": "podcast_playback",
          "playback": {
            "isPlaying": true,
            "positionSec": 151,
            "durationSec": 1800,
            "playbackRate": 1.5
          },
          "currentEpisode": { "id": "episode-a", "title": "Episode A" },
          "liveCaptions": {
            "enabled": true,
            "status": "synced",
            "source": "prepared"
          }
        }
      }
    ]
  },
  "recent": [
    {
      "id": "action-rate-1",
      "kind": "action",
      "type": "podcast.playback_rate_changed.v1",
      "domain": "podcast",
      "startedAt": "2026-08-24T10:01:40.000Z",
      "updatedAt": "2026-08-24T10:01:40.000Z"
    },
    {
      "id": "action-caption-1",
      "kind": "action",
      "type": "podcast.live_captions_activated.v1",
      "domain": "podcast",
      "startedAt": "2026-08-24T10:02:10.000Z",
      "updatedAt": "2026-08-24T10:02:11.000Z"
    }
  ],
  "freshness": {
    "updatedAt": "2026-08-24T10:02:31.000Z",
    "stale": false,
    "staleSourceIds": []
  }
}
```

目标 narration：

> 正在浏览 Podcast Downloads，同时播放《Episode A》，当前 02:31 / 30:00，速度 1.5×，Live CC 已同步。

Narration 只是 projection，不保存为领域真相，也不替代结构化 Context。

## 9. Context Inspector 目标

默认 Inspector 只面向两个时间维度，不暴露结构角色或版本化类型：

```text
正在进行
  正在浏览 Podcast Downloads
  后台：播放《Episode A》

刚刚发生
  开启了 Live CC
  播放速度调整为 1.5×
  40 秒内重复回听同一片段 3 次
```

Primary/companion 仍用于 `ongoing` 的机器选择，但默认 UI 将它们合并在“正在进行”下，并用“当前/后台”表达。Action/Pattern 同处“刚刚发生”；当 aggregate Pattern 已解释一组 replay actions 时，默认 UI 折叠底层重复项。`.v1`、kind、payload 和 source 只出现在 Advanced diagnostics。

Narration 只驱动短时气泡，不再维护第二份 narration history 或单独的 Recent Activity section。

Advanced diagnostics 可以展示内部证据：

- producer/source freshness；
- confirmed fact type 与有界 payload 摘要；
- pattern reducer state；
- duplicate/drop/sanitizer counters；
- active product journey 缺少领域 contribution。

内部 Fact/Pattern 不是默认产品 section，也不属于未来 Agent Consumer contract。

## 10. 隐私与持久边界

Current Activity Context 继续保持：

- 本地、内存态；
- 按领域和全局预算有界；
- JSON-safe；
- runtime/account scope 切换时重置；
- 不依赖 Analytics 网络可用性。

持久 Analytics 禁止包含：

- 隐私合同禁止的完整 lookup term；
- 完整句子或 transcript；
- question、answer、prompt 或 dictionary evidence；
- provider error text；
- token、cookie、secret、raw HTML、base64、binary 或任意 API response。

领域状态可以保留产品功能本身需要的 identifier/content；Analytics 不是本地 Context 的副本。

## 11. 最小未来 Agent seam

本次不设计或实现 Agent Tool 系统。

只保留一个扩展性质：

> Domain Capability 不依赖 React/UI，使用 typed input、领域明确的 structured result，并自己负责权威成功边界。

未来 Tool 可以是薄包装：

```ts
registerTool({
  name: "podcast.set_playback_rate",
  execute: (input) => podcastPlayback.setPlaybackRate(input),
});
```

现在不增加：

- Agent runtime 或 orchestration；
- Tool Registry/Router/transport；
- client/backend tool-host protocol；
- 通用 Agent invocation metadata；
- `TargetRef` 或通用 action targeting contract；
- `origin`、`actionId`、`causationId` 或 action-bound `contextRevision`；
- universal Capability outcome envelope；
- Agent permission UI；
- action budget/cooldown/feedback-loop logic；
- Agent 部署位置假设。

Tool execution feedback 属于未来 Agent/tool protocol。本次 activity-context 工作只保证未来 Tool 能复用同一 Domain Capability，并且权威结果会通过正常 state/fact 路径自然更新 Current Activity Context。

## 12. 已完成的一次性迁移方案

本节保留已执行的迁移顺序，作为为什么没有兼容层或双写期的决策记录。全部实现位于同一 feature branch；所有必需领域和 Consumer 完成后才合入，不设 production compatibility period。

```mermaid
flowchart LR
  A[冻结目标合同]
  B[建立 Activity Context Core]
  C[迁移 Podcast 垂直切片]
  D[迁移其余领域]
  E[替换 Desktop Transport / Inspector]
  F[删除旧 public paths]
  G[启用强制 Gates]

  A --> B --> C --> D --> E --> F --> G
```

### Phase 1 — 新 Shared Core

- 定义 `CurrentActivityContextV1`、typed Ongoing Activity snapshots 与 `RecentActivityItemV1` Action/Pattern union；
- 定义 per-domain Activity Projector contract；
- 实现通用 aggregator、TTL/freshness、bounded internal fact ring 与 diagnostics；
- 从最终 Current Activity Context 生成 deterministic narration；
- 在符合新内部合同的前提下复用现有 sanitizer/provenance/sequence 逻辑。

### Phase 2 — Podcast 垂直切片

架构被认为有效前，必须迁移 normal Podcast playback 的完整路径：

- Downloads、feed、favorites、playlist 与 current-list 入口；
- play/pause 与 natural completion；
- position/duration；
- seek/rewind；
- playback rate；
- Live CC connecting/listening/synced/paused/error；
- Web Audio 与 Android Media3 authoritative facts；
- background companion state。

不保留 old/new 双发。

### Phase 3 — 迁移现有 typed-observation 领域

按以下顺序迁移：

1. Sentence Review；
2. Contextual Lookup；
3. Sentence Study；
4. Reading 与 Reading Review；
5. Unified Media 与 Audiobook；
6. PDF 与 Comic；
7. Podcast Review；
8. Voice、Navigation 与 Library；
9. Account、Settings、Insights 与 Desktop Runtime。

每个领域提供：

- public commands 与 external facts；
- current-state selector；
- Activity Projector；
- Recent Action projection 与 Pattern input 分类；
- Analytics disposition/privacy projector；
- success/failure/no-op semantic fixtures 与 tests。

### Phase 4 — Desktop Consumer cutover

- 将新的 bounded activity contributions/facts/diagnostics 发送到 Electron main；
- 只生成 `CurrentActivityContextV1` 作为 Inspector Consumer state；
- 默认界面收敛为“正在进行 / 刚刚发生”，primary/companion role 与 Action/Pattern type 只在结构合同或 Advanced diagnostics 中保留；
- 内部 Fact/Pattern 只保留 advanced diagnostic view；
- 保留现有 secure preload、sender validation、sandbox、transparency、pointer-through、freshness 与 bounded transport 性质。

### Phase 5 — 硬删除

所有 call site 迁移后删除：

- 页面级 `emitLearningContextEvent`；
- 把 Analytics 当作 Context 或在 UI 中手工拼装内容型学习语义 payload；
- 应由 domain owner 提供、却在页面里重复实现业务 switch 的 semantic Context registration；
- Web/Mobile 旧式手工 Event/Signal projector callbacks；
- Consumer 对 `ContextEventV1` 的暴露；
- Consumer 对 `DerivedBehaviorSignalV1`、`ActivityBehaviorV1` 或 `recentBehaviors` 的暴露；
- 旧 narration input contract 与重复 narration history；
- 手工 semantic interaction catalog；
- 旧 public model compatibility adapters；
- Inspector 默认 Event/Signal 产品区域。

内部 bounded Fact 与 pattern reducer 可以复用已经验证的实现逻辑，但不再保留旧 public Consumer contract。

## 13. Enforcement 与 Coverage

### 13.1 依赖边界

UI/screen 禁止直接 import 或访问：

- raw Context store/fact publisher；
- UI 自行解释成功语义的 Event/Signal projector；
- raw domain Store setter；
- 绕开权威边界的 raw audio/native mutation handle。

UI 可以调用 typed Domain Capability，也可以把共享 privacy projector 生成的内容安全 Analytics event 交给平台 transport；不得把 Analytics 当作 Context，或自行复制 term、句子、问题、回答、prompt、provider error 等内容。明确分类的 operational/debug Analytics 可以留在 learning-semantic capability 路径之外。

### 13.2 穷尽领域合同

每个 public command 与 authoritative external fact 必须分类为：

- 只更新 Ongoing Activity；
- 投影 Recent Action；
- 只作为 Pattern input；
- 同时投影 Recent Action 并作为 Pattern input；
- diagnostic 或明确 not activity-relevant，并给出原因。

每个内部 Fact 明确声明：

- Fact projection（`recent_action`、`pattern_input`、`recent_action_and_pattern`、`diagnostic` 或 `none`）；
- Analytics disposition（`emit`、`none`、`evidence-owned` 或现有专用管线）；
- privacy classification；
- semantic validation fixture。

### 13.3 从定义生成证据

Coverage 来自 runtime 实际使用的 Domain Capability/fact 定义，不能依赖另一份靠人记得更新的 interaction list。

Gate 检查：

- 所有 command/fact 均已分类；
- activity 与 Analytics projector 对 union 穷尽处理；
- 适用场景覆盖 success、failure、no-op、duplicate callback、stale/late result；
- Shared domain 的 Web/Mobile parity；
- Context bounds 与 forbidden fields；
- direct-emit dependency restrictions；
- 代表性 E2E outcomes。

### 13.4 Runtime diagnostics

只保留有界 counter，不保留内容历史：

- Domain Capability registered/unregistered；
- activity contribution freshness；
- unhandled/invalid fact；
- duplicate/stale fact；
- projector/sink failure；
- sanitizer drop；
- active product journey 缺少 Current Activity contribution。

Observation/runtime diagnostic 永远不能让用户主要操作失败。

## 14. 验收标准

### 产品模型

- Inspector 与未来 Consumer 只使用 `CurrentActivityContextV1`；
- 模型通过 `ongoing.primary + ongoing.companions` 表达前台与真实并发 activity；
- 近期确认动作和可验证模式以有界 `recent` Action/Pattern union 提供；
- Consumer 不需要理解 Event、Derived Signal 或泛化 Behavior 独立产品层；
- structured Context 是主合同，narration 是不保留历史的 deterministic projection。

### 捕获正确性

- 新 mutation 入口复用现有 Domain Capability，不直接 publish Fact 或修改 Context Store，也能获得正确 recent activity；页面的当前状态仍由对应 typed contribution/projector 提供；
- Domain command 只在权威边界报告成功；
- failure/no-op/duplicate/stale result 不制造虚假 Recent Action 或 Pattern；
- 高频 position/caption state 不淹没 fact buffer；
- Web/Mobile shared domain 产生语义一致的 activity 输出。

### Podcast 场景

- 播放下载 Episode 时，同时显示 Downloads foreground activity 与 listening companion；
- position、duration、playing、rate、playback source 和 Live CC state 均可读；
- rate 与 Live CC 只在权威成功后出现一次；
- `connecting` 是可见状态，但不能被描述为“已开启”成功结果；
- route 切换后 background playback 仍然可见；
- 重复回听以 `kind: "pattern"` 进入 `recent`，并按 TTL 正确过期；
- Inspector 默认只展示“正在进行 / 刚刚发生”，不保留重复 narration history。

### 隐私与可靠性

- Current Activity Context 保持本地、有界、sanitized、non-blocking；内部 Fact ring 与直接 Recent Action 最长保留五分钟，短窗 Pattern 使用自己的更短 TTL；
- Analytics 独立执行 privacy filtering：Web/Mobile queue 在持久化前统一经过 `packages/shared/src/utils/analyticsPrivacy.ts`，不保存完整词条、单词、句子、问题、回答、prompt、transcript、provider/backend error 文本或 secret；
- Domain Evidence 仍是唯一权威持久业务结果；
- Context failure 不得让 navigation、playback、lookup、review 等流程失败。

### 架构

- UI learning flow 不直接 publish Context Fact 或手工拼装内容型 learning-semantic Analytics；它调用 typed capability，并只传输共享 privacy projector 的结果；
- 不剩 compatibility 或 dual-write path；
- 通用 Core 不包含 Podcast/Review/Lookup 中央业务 switch；
- 未来 Agent Tool 可以包装 typed Domain Capability，而不修改业务实现；
- 不引入 Agent Tool framework 或 speculative orchestration。

## 15. 明确非目标

- 全局 DOM/click 拦截；
- 从 label、component name 或任意 Store diff 推断语义；
- 对整个应用做 Event Sourcing；
- 无类型通用事件总线；
- 用 Analytics 重建实时 activity；
- 把 Current Activity Context 持久化到新的 backend store；
- 向 Consumer 暴露完整内部 fact history；
- 保留 Derived Signal 作为独立 Consumer 层；
- 让 narration 成为真相源；
- 构建 Agent、Tool Registry、Tool Router、transport、permission 或 autonomy policy；
- cutover 后继续支持旧 Consumer API。

## 16. 后果与权衡

### 收益

- Consumer 获得一个连贯答案，不必 join 三个产品概念；
- 新 UI 复用已有 Domain Capability 就自动继承 activity 捕获；
- 领域成功语义留在最有能力证明它的业务边界；
- primary + companions 可以表达真实并发行为，而不是把一切压成 route；
- 未来薄 Agent Tool 可以复用同一 typed capability，同时 Context 不依赖任何 Agent 设计；
- Coverage 可以在 public command/fact 未分类时失败，而不是只能发现已登记 token 消失。

### 成本与取舍

- clean cut 是一次较大的 branch-level migration，不能以半迁移状态合入；
- 每个领域都必须维护 typed state selector/projector 和显式 command/Fact projection；
- Web Audio、Native、backend 与 Store 的权威边界不同，不能用一个通用 Promise 规则确认成功；
- Current Activity Context 有意不能回答长期历史或推荐问题，这些查询仍由 Analytics 与 Domain Evidence 支持；
- 正式文档明确区分已接受的长期方向、已完成的迁移记录和当前运行 V1 精确合同。

## 17. 被否决的替代方案

- **继续向 Consumer 暴露 Current Context、Event、Signal 三个模型：** 暴露内部生命周期差异，并迫使每个 Consumer 重复组装同一个答案。
- **建立处理 generic event 的中央 God Reducer：** 把业务语义从领域拥有者移走，最终形成脆弱的全局 switch。
- **继续 page-level emit，只加强 review discipline：** 无法发现从未登记的新语义动作。
- **从 DOM click 或任意 Store diff 自动推断：** 缺少领域含义，也无法证明成功。
- **把持久 Analytics 当实时总线：** 违反 latency、privacy、offline 与 source-of-truth 边界。
- **old/new 双写：** 在没有已发布兼容需求时引入 duplicate/reconciliation 语义。
- **先建立 universal command/Event/Agent framework：** 在 Podcast 切片证明稳定重复前冻结了推测性抽象。

## 18. 被取代的文档口径

本决策取代以下文档中的 Consumer 模型与迁移策略：

- `docs/plans/2026-06-28-learning-context-automation-implementation-plan-2.md`；
- `docs/local/desktop-context-hub-v1/design.md` 的目标架构部分；
- `docs/local/desktop-context-hub-v1/behavior-capture-audit.md` 的未来集成策略。

这些文档现在只用于理解迁移前历史和审计基线；当前运行 V1 以本文、根目录 `CONTEXT.md` 和代码合同为准。
