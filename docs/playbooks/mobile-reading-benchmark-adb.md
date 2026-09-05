# Mobile Reading Benchmark ADB Playbook

本文记录移动端 Reading benchmark、Expo dev client、ADB/logcat 和 React Profiler 调试中踩过的坑。目标是让下一次采集数据时，指标稳定、入口稳定、问题口径清楚。通用的场景身份、缓存、ready 信号、采样和报告口径遵循 [Application Performance Benchmarking](application-performance-benchmarking.md)。

> **入口已归档**：当前 `apps/mobile/app/` 没有 `/reading-benchmark` 路由。
> 路由包装保留在 `apps/mobile/archive/reading-benchmark-entry/reading-benchmark.route.tsx`，
> fixture/harness 保留在 `apps/mobile/src/features/reading/benchmark/`。
> 下文 deep link 和固定数据是历史 fixture 的使用说明，不是现成产品入口或通用性能预算。
> 如需临时入口，保留现有 auth guard，先用开发账户完成 preflight；不要新增匿名白名单。
> 结束后归档并移除临时入口，再运行完整 gate。新实验的采集与清理以
> [Mobile React Profiler](mobile-react-profiler.md) 为准。

## 核心结论

- Metro 通常是 `8081`，API backend 通常是 `8000`；下文 `192.168.0.101` 只是历史示例，必须替换为本次设备可达的 Metro 地址。
- ADB 冷启动 dev client 时，要先打开 `exp+lumoralingo-mobile://expo-development-client/?url=...:8081`，再打开 app 内 deep link。
- 离线 fixture 的计时工作应与账号和后端网络隔离；登录/选 server 属于计时前的 preflight，不是绕过 auth guard 的理由。真实产品冷启动则必须按其场景保留并记录这些成本。
- React Profiler 的 `commitCount` 会随真实渲染更新增加；向下滚动虚拟列表时新增 commit 是正常现象。
- initial render benchmark 必须和 scroll benchmark 分开；initial profile 应在稳定窗口后冻结，滚动不能继续改 initial 指标。
- benchmark 的第一目标是结构化观测，不是单一性能分数。进行渲染/列表/点击实验时，应同时检查 initial、scroll-run、layout、hydration、tap、restore 事件。
- 不再保留 `Full Rich` 口径：当前 Reading 主路径已经删除全量 rich/window 点击 gate，强行标注 full rich 会误导优化方向。

## 历史入口启动顺序

仅在临时入口已准备、开发账户 preflight 已完成时使用下面的历史命令示例。
先连接 dev client 到当前 Metro server，再打开 benchmark route；只有确认前台确实是 fixture
而不是登录页或未匹配路由，才能接受其 initial profile。ready 后再触发 scroll/jump 计时：

```powershell
adb logcat -c; if ($?) { adb shell am force-stop com.lumoralingo.practice }; if ($?) { adb shell am start -W -a android.intent.action.VIEW -d "exp+lumoralingo-mobile://expo-development-client/?url=http%3A%2F%2F192.168.0.101%3A8081" com.lumoralingo.practice }; if ($?) { Start-Sleep -Seconds 10 }; if ($?) { adb shell am start -W -a android.intent.action.VIEW -d "lumoralingo://reading-benchmark" com.lumoralingo.practice }; if ($?) { Start-Sleep -Seconds 8 }; if ($?) { adb logcat -d | findstr "\[ReadingBenchmark\]" }
```

如果要验证滚动不会污染 initial profile：

```powershell
adb shell input swipe 500 1700 500 500 700; Start-Sleep -Seconds 8; adb logcat -d | findstr "\[ReadingBenchmark\]"
```

## Pitfall: 进入 Dev Launcher 选 Server 页面

Symptom: ADB 打开后看到 Expo Dev Launcher 的 server selector，而不是 benchmark 页面。

Root cause: 直接打开 `lumoralingo://reading-benchmark` 时，dev client 还没有加载 Metro bundle。

Fix: 先打开 `exp+lumoralingo-mobile://expo-development-client/?url=http://192.168.0.101:8081`，等 bundle 加载，再打开 `lumoralingo://reading-benchmark`。

Signal: logcat 中应看到 `Running "main"`，再看到 `[ReadingBenchmark] data`。

## Pitfall: 把 8081 当成 API Backend

Symptom: 讨论 server/backend 时混在一起，导致排查方向跑偏。

Root cause: Expo dev server 用 `8081`，API backend 通常是 `8000`。Mobile runtime 会从 `hostUri` 自动推导 API URL，例如从 `192.168.0.101:8081` 推导 `http://192.168.0.101:8000`。

Fix: 调试 dev client 启动时看 `8081`；调试 API 请求时看 `getApiBaseUrl()`、active account backend origin、settings override。

Rule: 离线 fixture 的计时窗口不应包含 API backend 请求；账号、token、backend override 要在 preflight 确认。不要通过修改生产 auth/bootstrap 行为来获得更小的数字。

## Pitfall: 把 Auth Redirect 当成 Benchmark 已就绪

Symptom: deep link 打开后没有 `[ReadingBenchmark]` log，UI 进入 `Welcome Back` 或账号/server 选择相关页面。

Root cause: 临时入口未完成登录 preflight，或根本没有恢复该路由；deep link 成功不代表被测组件已经挂载。

Fix: 保留 auth guard，使用已授权的开发账户并确认前台 route 和 fixture-ready 信号。不要把旧实验的 public-route 例外加回产品代码；当前匿名访问受保护页面应继续跳转登录。

Regression contract: auth 路由测试仍保护匿名重定向；归档/移除临时入口后，路由扫描不应再发现它。

## Pitfall: `uiautomator dump` 读不到 RN Text

Symptom: `uiautomator dump` 只看到容器节点，看不到 benchmark metric 文本。

Root cause: 当前 React Native 新架构/Fabric 视图不保证把所有 Text 暴露为可读 UI XML 节点。

Fix: 不依赖 UI XML 读指标。用 `console.info` 输出结构化 JSON，再从 `adb logcat` 抓 `ReactNativeJS`。

Expected log:

```text
ReactNativeJS: '[ReadingBenchmark] data', '{...}'
ReactNativeJS: '[ReadingBenchmark] profile', '{...}'
ReactNativeJS: '[ReadingBenchmark] profile-locked', '{...}'
ReactNativeJS: '[ReadingBenchmark] event', '{...}'
ReactNativeJS: '[ReadingBenchmark] scroll-run', '{...}'
```

## Pitfall: Profiler 被统计 UI 自己污染

Symptom: `profileStats` 刷新后又触发 Profiler commit，`commitCount` 自己增长。

Root cause: Profiler 包住的子树和显示 metrics 的父组件在同一个 render 链路里，`setProfileStats` 会让页面重新 render。

Fix: 把被测的 `NativeReadingRenderer` 包在 memoized profiled child 里，metrics UI 更新不能重新 render 被测子树。

Regression test: 第一次 stats refresh 后，再推进一个 refresh tick，不应新增 profile log，mock renderer render count 应保持不变。

## Pitfall: 滚动后 `commitCount` 继续增加

Symptom: 初始 profile 已输出，但手动向下滚动后 `commitCount` 继续增加。

Root cause: Reading 使用虚拟列表，滚动会真实渲染/回收后续 item。Profiler 继续采样是正常行为。

Fix: initial benchmark 和 scroll benchmark 分开。initial profile 在最后一次 renderer commit 后等待稳定窗口并冻结。冻结后滚动不应继续改变 initial profile log。

Regression test: 模拟 renderer 子组件内部更新，等待 initial lock 后触发更新，不应新增 `[ReadingBenchmark] profile` log。

## Pitfall: 初始 HAR 数据不完整

Symptom: HAR 里只有首屏或前几批 collocation，benchmark 看起来比真实阅读轻很多。

Root cause: 网络日志只记录已触发请求，Reading collocation 可能按可见区/滚动逐步加载。

Fix: 固化 benchmark fixture 前，确认正文、lookup logs、collocation 全量覆盖。缺失的 collocation 要用本地后端补齐。

Expected coverage for this fixture:

```text
sentences: 228
blocks: 71
lookupLogs: 117
collocationSentenceCount: 228
collocationCount: 771
emptyCollocationSentences: 5
```

## Pitfall: `baseUrl=""` 或空资源 URI 噪音

Symptom: logcat 出现 `source.uri should not be an empty string`。

Root cause: 离线 fixture 中图片或资源 URL 被置空，但 renderer 仍可能走到 image/source 路径。

Fix: benchmark fixture 应避免让空资源参与真实图片渲染；如果只测文本渲染，图片 block 要规整为不会触发 native image 空 URI 的数据。

## Data Contract

`[ReadingBenchmark] data` 应描述 fixture 完整性，不描述性能：

```json
{
  "sourceId": "epub:065eafb32f935ab9:2",
  "renderMode": "viewport",
  "articleSentences": 228,
  "articleBlocks": 71,
  "renderNodes": 135,
  "lookupLogs": 117,
  "lookupItems": 110,
  "masteredLookupTexts": 2,
  "collocationSentenceCount": 228,
  "collocationCount": 771,
  "emptyCollocationSentences": 5
}
```

`[ReadingBenchmark] profile` 应描述 initial render 快照：

```json
{
  "renderMode": "viewport",
  "commitCount": 5,
  "mountActualMs": 45.6,
  "lastActualMs": 154.7,
  "maxActualMs": 236.2,
  "averageActualMs": 94.3,
  "lastBaseMs": 449.5
}
```

自动消费时优先读 `[ReadingBenchmark] profile-locked`。`profile` 可能在 capture 期间多次刷新 UI，`profile-locked` 才是 initial settle window 结束时的稳定记录。

`[ReadingBenchmark] event` 是 renderer 结构化事件，可能带 `runId:null`（初始布局/未进入 scroll run）或某个 scroll run id：

```json
{
  "runId": 1,
  "type": "scroll",
  "offsetY": 1280,
  "direction": "down",
  "viewportHeight": 760,
  "contentHeight": 12400,
  "activeSentenceIndex": 42
}
```

常见 `event.type`：

- `scroll-activity`: 滚动开始/停止，scroll-run 自动以它切分。
- `scroll`: 滚动过程采样，包含 offset、方向、内容高度、当前 active sentence。
- `viewable-range`: FlatList 当前可见 item/sentence 范围。
- `active-sentence`: 进度恢复/保存用的可见句子信号，区分 `measured` 和 `viewable-fallback`。
- `cell-layout`: cell y/height 变化，scroll-run 会汇总 layout shift 次数和最大 delta。
- `paragraph-mode`: paragraph 是否 lightweight；从 `lightweight:true` 变回 `false` 计为 hydrate。
- `jump`: `Restore Probe` 或 lookup jump 的 requested/coarse/fine/adjusted/failed 阶段。
- `tap`: token press-in、press-out commit/cancel、commit、duplicate-suppressed；用于判断滚动后不可点或误触。

为避免 logcat 本身污染滚动性能，`cell-layout` 只在 y/height delta 超过阈值时输出原始事件；`paragraph-mode` 只输出 lightweight 进入或 hydrate 回补。scroll-run 汇总仍会统计这些事件。

`[ReadingBenchmark] scroll-run` 是一次真实滚动的聚合摘要。必须等 initial 显示 `locked` 后再滚动，否则不会创建 run。滚动停止后会等待一个 settle window，把停滚后的 lightweight hydrate、layout 变化和 Profiler commit 也纳入同一个 run：

```json
{
  "runId": 1,
  "direction": "down",
  "durationMs": 832,
  "startOffsetY": 0,
  "endOffsetY": 1420,
  "deltaY": 1420,
  "startVisibleSentence": 6,
  "endVisibleSentence": 31,
  "profileStats": {
    "commitCount": 4,
    "maxActualMs": 88.2
  },
  "layoutShiftCount": 2,
  "maxAbsDeltaY": 14,
  "maxAbsDeltaHeight": 20,
  "lightweightRows": 3,
  "hydratedRows": 3,
  "tapCommits": 1,
  "tapCancels": 0
}
```

`Restore Probe` 会输出：

```text
ReactNativeJS: '[ReadingBenchmark] restore-probe', '{...}'
ReactNativeJS: '[ReadingBenchmark] restore-result', '{...}'
```

用它观察恢复目标句子、最终 visible sentence 和 `sentenceDelta`，不要只看页面是否“大概跳过去”。

## Verification Checklist

- ADB 先打开 Expo dev client URL，再打开 `lumoralingo://reading-benchmark`。
- logcat 里有 `[ReadingBenchmark] data`。
- logcat 里有 `[ReadingBenchmark] profile`。
- 等 initial lock 后执行 swipe，不新增 initial profile log。
- 等 initial lock 后执行 swipe，应新增 `[ReadingBenchmark] scroll-run`，且 `profileStats` 只描述这次滚动期间的 commit。
- 快速上下滚动时检查 `[ReadingBenchmark] event` 中的 `cell-layout`、`paragraph-mode` 和 `active-sentence`，确认 layout shift、hydrate、visible sentence 信号完整。
- 滚动后手动点击单词/短语，应看到 `tap` event 的 `press-in`、`press-out-commit`、`commit`；误触或拖动应体现为 `press-out-cancel` 和 `cancelReason`。
- 点击 `Restore Probe` 后，应看到 `restore-probe`、`jump` event 和 `restore-result`。
- 临时入口保留 auth guard；登录与账号/backend 确认在离线 fixture 计时前完成。
- 离线 fixture 的 initial mount 与 ready 后交互分别计时；不要将这些结果当作包含 auth/bootstrap 的真实产品冷启动耗时。
- fixture 数据覆盖全篇正文、lookup logs 和 collocation。
- 跑 `pnpm --filter @lumoralingo/mobile typecheck`。
- 跑 `pnpm --filter @lumoralingo/mobile run lint:styles`。
- 跑 `pnpm --filter @lumoralingo/mobile run lint:routes`。

## Reading Problem Observation Matrix

比较不同实现时，不要只奖励“看起来滚得快”。至少检查这些观测面：

- 卡顿/加载慢：看 `scroll-run.profileStats.maxActualMs`、`averageActualMs`、`commitCount`、滚动方向和 `deltaY`。
- 白屏/加载边界：看 `paragraph-mode.lightweight` 是否出现，以及 `hydratedRows` 是否在停滚后回补。
- 进度恢复：看 `restore-result.sentenceDelta`、`jump` 阶段和 `active-sentence.source`。
- 段落闪动：看 `layoutShiftCount`、`maxAbsDeltaY`、`maxAbsDeltaHeight`，并结合 `cell-layout` 事件定位 item。
- 滚动后不能点击：滚动结束后手动点 token，应有完整 `tap` 事件链且最终 `commit`。
- 滚动后误触：拖动/惯性附近的 tap 应记录 `isDragging`、`isMomentum`、`sinceScrollEndMs`、`cancelReason`。
- collocation/lookup 可用性：tap 事件里的 `lookupText` 应能从 word fallback 升级到 collocation phrase；不要只看 decoration 是否已显示。
