---
name: Voice Integrations
description: Production speech-synthesis boundary and raw API patterns for external voice providers.
---

# Voice Integrations

> **When to use**: 修改产品语音合成，或调用 ElevenLabs、Deepgram、Gemini、Dashscope 等语音 API 时

外部语音 Provider 优先使用 raw `httpx` API，以便稳定控制超时、流、错误映射和依赖体积。只有上游协议不适合 raw HTTP 时才使用官方 SDK。

## Product Speech Synthesis

产品代码只调用经过鉴权的 `POST /api/speech-synthesis`。不要恢复 `GET /api/tts`，也不要在页面或业务 Service 中直接选择 Provider。

旧的 `POST /api/voice-lab/tts` 已移除。Voice Lab 的普通合成检查也必须走产品 API；仅明确标记的供应商实验（例如供应商专有的 WebSocket 流）可以保留自己的实验路由。

正式边界位于 `app/services/voice/speech_synthesis/`：

- `service.py` 负责语义校验、能力校验和编排；
- `registry.py` 只注册显式允许的 Adapter，不做动态插件发现；
- `providers/edge.py`、`deepgram.py`、`remote_worker.py` 和 `disabled.py` 隔离 Provider 差异；
- `worker_protocol.py` 定义 LumoraLingo 自有的 V1 Worker 协议；
- `app/api/routers/voice_interfaces/speech_synthesis.py` 只处理 HTTP 映射和流式响应。

关键约束：

- Provider 可由 `SPEECH_SYNTHESIS_PROVIDER` 覆盖，可用值为 `disabled`、`edge`、`deepgram` 或 `worker`；未配置时，后端、标准 Desktop sidecar 和 Self-host 均默认使用无需密钥但需要联网的 `edge`。
- 不存在 `auto`，Provider 失败后也不允许静默回退。
- Web 不得在错误时静默降级到浏览器 `SpeechSynthesis`。
- 交互式文本默认最多 2,000 字符；修改时同步 Service、Worker 和相关测试。
- Adapter 返回真实异步音频流；路由必须保留实际 `Content-Type`、`X-Accel-Buffering: no`，不能为了计算长度先聚合整段音频。
- Deepgram 与 Worker Adapter 复用长生命周期 `httpx.AsyncClient`，并由 FastAPI lifespan 在关闭时释放。
- 不支持的音色模式、控制项或输出格式必须返回 `unsupported_capability`，不能静默忽略。
- Reference voice 已存在于 Service/Worker 合约中，但首版产品 HTTP API 尚不接受引用音频。
- Web/Mobile 的播放 owner 必须各自持有 `TtsPlaybackSession`，在重播和卸载时同时取消下载、拒绝旧 generation，并回收 Blob URL、播放器与 Mobile 临时文件；不要直接在组件中维护一个“请求完成后才存在”的 handle。
- 客户端保持 `output_format=auto`，依据响应 `Content-Type` 播放；不能强制 MP3，因为 Worker 可以只声明 WAV。
- 诊断只记录请求 ID、Provider/Engine/Model、能力、文本长度、队列等待、首字节/总延迟、字节数、取消和规范化错误；禁止记录文本、参考音频、密钥、带凭据 URL 或本地路径。

主要环境变量：

```env
# Edge 是零密钥默认方案，需要联网；只有切换时才配置这一项。
# SPEECH_SYNTHESIS_PROVIDER=deepgram
SPEECH_SYNTHESIS_MAX_TEXT_CHARS=2000
SPEECH_SYNTHESIS_REQUEST_TIMEOUT_SECONDS=120
SPEECH_SYNTHESIS_DEFAULT_VOICE_ID=

# 仅 provider=deepgram 时填写。
DEEPGRAM_API_KEY=

# 仅 provider=worker 时填写；三项必须与实际 worker 完全匹配。
SPEECH_SYNTHESIS_WORKER_URL=http://127.0.0.1:8021
SPEECH_SYNTHESIS_WORKER_API_KEY=
SPEECH_SYNTHESIS_EXPECTED_ENGINE_ID=cosyvoice3

```

Edge 默认音色是 `en-US-AndrewMultilingualNeural`。修改默认值时，同步生成的 API 文档、客户端设置和测试。

## Realtime Conversation

Voice learning time remains owned by `VoiceSession`. After a heartbeat commits
`total_active_seconds`, or an end request commits its final duration, use the shared
`invalidate_statistics` helper to retire server performance aggregates. Empty or
counts-only heartbeats do not change those aggregates. The client mutation map
also invalidates its account-scoped statistics snapshots, including unmounted
screens; a local snapshot is never the write authority.

麦克风对话使用独立的 `RealtimeConversationModule`，正式协议入口是经过鉴权和 Origin 检查的 `/api/voice/conversation/ws`。Core 只依赖 `send_audio`、`finish_input`、`interrupt`、标准化 Event Stream 和 `close`，Gemini 的 SDK Event 与命令隔离在 `app/services/voice/realtime_conversation/gemini.py`。

协议 V1 约束：

- 客户端输入是无 Header PCM16 little-endian、16 kHz、单声道 Binary Frame；输出是 24 kHz 同格式 Binary Frame；
- `session_id`、`turn_id`、`response_id`、`transcript_id` 明确出现在 Control Event；
- 手动输入结束使用产品级 `input.end`，中断使用 `response.interrupt`，不向客户端暴露 Provider 命令；
- Response terminal 为 `completed|cancelled|interrupted|failed`，Transcript terminal 为 `final|discarded`；
- 自然抢话依赖持续上行麦克风音频和 Gemini 自动 VAD；Provider 的 `interrupted` Event 触发本地终止。显式 `response.interrupt` 则立即停止本地播放并使 Backend generation 失效，在有界 reset window 内抑制迟到输出和输入；自动 VAD 模式不得伪造手动 `activityStart`。`response.done` 后不能继续发送该 Response 的 Binary Frame；
- 全部 JSON/Binary 输出经过一个 Serialized Writer；无自动 Provider fallback；
- Profile 固定由 Backend 解析为 `gemini-conversation-default`，客户端不能提交 Provider、Model、Endpoint 或 Key。

配置：

```env
GEMINI_API_KEY=<secret>
GEMINI_VOICE_MODEL_NAME=gemini-3.1-flash-live-preview
GEMINI_AUDIO_UNDERSTANDING_MODEL_NAME=gemini-3.7-flash
GEMINI_CONVERSATION_VOICE_NAME=Puck
```

Realtime adapter 使用 `google-genai` 2.x 的 `client.aio.live.connect`，显式启用自动 VAD、`START_OF_ACTIVITY_INTERRUPTS` 与 sliding-window context compression。Interactions API 用于离散请求，不能替代持续双工 Live WebSocket。Voice Lab 的诊断 STT 目前仍使用异步 `generateContent` 兼容路径，因为浏览器录制的是 WebM，而 Interactions 音频文档未列出该容器；迁移前必须先输出受支持的音频格式，且未来 Interactions 调用默认使用 `store=false`。

Google SDK 版本、Live Model 和 VAD Setup 都是 Gemini adapter 的私有实现细节。升级这些内容不得改变 Lumora 的鉴权 WebSocket、ID、Control Event、Canonical PCM、generation gate 或 Browser Client，也不得把 Google Event 暴露到 Provider-neutral Protocol。

Web/Desktop 与 Mobile 都必须直接使用 V1 Route；不得恢复 `/ws/voice`、录音容器/Base64 对话协议或 token bootstrap 路由。学习者使用的 Mobile `/voice` 仍以 `expo-audio` 的 `AudioStream` 持续发送 16 kHz PCM，并以短 WAV segment 队列播放 24 kHz PCM。仓库固定的 `expo-audio` patch 让 iOS 保持 `playAndRecord` + `voiceChat`，并让 Android 双工会话进入 `MODE_IN_COMMUNICATION` 与 `VOICE_COMMUNICATION` 路径。Android 的 `defaultToSpeaker` 只能作为没有外接通信设备时的回退；已连接的 Bluetooth HFP/BLE、助听器、USB 或有线通信设备必须优先。

Mobile Voice Lab 还可通过产品自有的 `RealtimeVoiceAudioSession` seam 显式选择实验性 RNAA PCM，实现 16 kHz PCM 采集、24 kHz PCM 内存队列播放、立即 clear 和确定性 close。RNAA 不得泄漏到 UI 或 Protocol V1 client，也不得自动替换 `/voice`。固定的 RNAA patch 包含 Android communication input/output 属性、Bluetooth communication-device 选择，以及 Oboe 在通信路由切换期间启动断连时的一次重建；固定的 Expo Audio patch 必须禁用 Android 预编译 publication，否则 native source patch 不会进入 APK。升级任一依赖时，必须先验证 patch 能应用和 native source 确实进入 APK，再在真实设备复验持续采集、播放、自然抢话、输出期间 stop/restart、内置扬声器和 Bluetooth HFP。当前只有 realme RMX3478 Android 16/API 36 的 Android 证据；iOS 未验证，因此 Expo/WAV 继续作为默认实现。

Mobile 的 `/voice` 是学习者使用的 Voice Practice，`/voice-lab` 才是内部诊断工具；Stats 开发快捷区必须把两者显示为独立入口，不能都叫 `Voice`。Mobile Voice Lab 与 Web 对齐一级信息架构：`Conversation Loop`、`Google Gemini`、`Deepgram`、`ElevenLabs`、`Dashscope`，并保留 Deepgram 的 `Live STT`、`Voice Agent`、`Tools & REST` 二级分区；控件仍使用原生组件而不是复制 Web DOM。功能映射必须保持边界清楚：Conversation Loop 组合录音 STT、共享 LLM 与产品 Request TTS；Google Live 使用 Provider-neutral Conversation V1；Interactive TTS 使用 Synthesis V1；供应商实验 WebSocket 卡片在没有专用 Native 音频实现时只做鉴权 Echo，并必须在界面中明确说明。不得为了视觉一致恢复 Legacy transport、绕过产品 TTS API，或把 Provider 私有事件带进 V1。

## Interactive Speech Synthesis

增量文本输入使用独立的 `InteractiveSpeechSynthesisModule`，不能并入完整文本请求的 `SpeechSynthesisModule`，也不能并入带麦克风、转写和对话状态的 `RealtimeConversationModule`。

正式边界位于 `app/services/voice/speech_synthesis/interactive/`：

- 客户端连接经过鉴权和 Origin 检查的 `/api/voice/synthesis/interactive/ws`；
- `GET /api/voice/synthesis/interactive/profiles` 只返回安全 Profile，不返回 Provider 密钥、Endpoint、Workspace 或任意设置字典；
- 一个 Session 只允许一个 active utterance，文本通过 `text.append` 增量输入，以 `text.end` 结束；
- 输出固定为无 Header 的 PCM16 little-endian、24 kHz、单声道二进制帧；
- 中断先使 generation 失效并停止转发，再尽力取消上游；弱取消 Provider 的迟到音频也不能越过 `utterance.done`；
- `QwenTTSRealtimeAdapter` 每个 utterance 使用一个可丢弃的上游流；`DeepgramFluxTTSAdapter` 只在确认 clean Idle terminal 后复用连接；
- 不存在自动 Provider fallback、客户端 Provider option passthrough、全局连接池或 runtime capability negotiation。

该能力默认关闭。启用时显式 allowlist Provider，并把普通产品客户端限制在默认 Profile；只有内部 Voice Lab 比较才打开 Profile 选择：

```env
# 可选值：qwen_tts_realtime,deepgram_flux；留空表示关闭。
INTERACTIVE_TTS_ENABLED_PROVIDERS=qwen_tts_realtime
INTERACTIVE_TTS_DEFAULT_PROFILE_ID=qwen-realtime-default
INTERACTIVE_TTS_PROFILE_SELECTION_ENABLED=false

# Qwen Profile（密钥仍只在 Backend）。
DASHSCOPE_API_KEY=<secret>
QWEN_TTS_REALTIME_REGION=china
QWEN_TTS_REALTIME_MODEL=qwen3-tts-flash-realtime
QWEN_TTS_REALTIME_VOICE=Cherry

# Deepgram Profile 使用既有 DEEPGRAM_API_KEY。
DEEPGRAM_API_KEY=<secret>
DEEPGRAM_FLUX_TTS_MODEL=flux-haley-en
```

Deepgram interactive adapter 使用 `/v2/speak`，因此 Model 必须是 `flux-*` Voice；Aura / `aura-*` 只适用于 `/v1/speak`，不能混用。Streaming WebSocket 输出 Raw Audio，不得传入 batch-only `container` 参数。`Flushed` 只表示 Buffer 已 Flush，必须继续读取到 `SpeechMetadata`；Interrupt 则以 `SpeechInterrupted` 作为可复用连接的 clean terminal。若取消发生在任何 Audio Frame 到达之前，Flux 可能忽略 `Interrupt`，Adapter 会丢弃该 Socket 而不是等待一个不会到达的 Terminal Event。

普通产品启用时必须显式设置默认 Profile，Backend 不会按 allowlist 顺序隐式选择。内部 Voice Lab 可在 `PROFILE_SELECTION_ENABLED=true` 时留空默认值，并显式选择 Profiles API 返回的条目。

默认 gate 只使用 Fake Provider 和协议级单元测试，不访问外部服务。真实 Provider smoke 必须显式 opt-in，并分别验证短文本、多 chunk、interrupt 和第二 utterance。

### Synthesis Worker Protocol

重模型不得进入主后端依赖或标准 Desktop sidecar。CosyVoice、IndexTTS、Qwen3-TTS 等模型各自在独立且固定版本的运行时中实现：

- `GET /readyz`：返回 protocol、engine、model 和 capabilities；
- `POST /v1/synthesize`：multipart 中包含 JSON `request` 和可选 `reference_audio`，响应为音频流；
- 流开始前的错误使用稳定 `{ "error": { "code", "message" } }` 包装；
- 无空闲容量时立即返回 429，并在可用时带 `Retry-After`；
- 非 loopback Worker 必须配置 Bearer key；公网暴露还必须由受信反向代理或隧道终止 TLS。

协议参考实现和开发启动方式位于 `apps/services/speech-synthesis/README.md`。共享一致性 harness 位于 `tests/helpers/speech_synthesis_worker_conformance.py`；新增实际模型 Worker 必须对自己的客户端 fixture 调用它，并通过同一组鉴权、429、超时、取消与版本错配测试，且不得 import 应用 Router 或业务 Service。

当前维护的实际 Worker 位于同目录下的 `cosyvoice3/`、`indextts2_5/` 和
`qwen3_tts/`，共享 host 位于 `worker_common/`：

- 上游 engine commit、模型 revision、IndexTTS 辅助文件目标和校验值以
  `models.lock.json` 为准；不得用可移动的 `main` 代替锁定 revision；
- 模型权重不得进入 Git、仓库 `.local`、主后端环境或标准 Desktop
  sidecar；Worker 运维方通过 Worker 专属配置把准备好的模型目录只读挂载，
  并强制 Hugging Face/Transformers 离线；产品只关心 Worker 协议连接；
- API 请求和容器启动不得隐式下载模型。缺文件时 Worker 必须在 readiness
  阶段失败；
- 消费级 GPU 默认一次只运行一个实际模型 Worker，并保持并发上限为 1；
- 具体下载目录、续传命令、启动/停止、端口、能力矩阵和基准命令维护在
  Worker README，不在本 playbook 重复；
- 机器相关的报告、JSON 和试听音频统一放在
  `.local/benchmarks/runs/speech-synthesis/<date>/`，不得提交 Git；脚本默认
  按日期和 engine ID 创建子目录。

## ElevenLabs

文件: `app/services/voice/voice_lab.py`

| 功能 | 端点                              | 方法                          |
| ---- | --------------------------------- | ----------------------------- |
| TTS  | `/v1/text-to-speech/{voice_id}`   | POST JSON, streaming response |
| STT  | `/v1/speech-to-text`              | POST multipart form data      |
| SFX  | `/v1/sound-generation`            | POST JSON                     |
| STS  | `/v1/speech-to-speech/{voice_id}` | POST multipart form data      |

**Header**: `xi-api-key: {API_KEY}`

## Deepgram

文件: `app/api/routers/voice_interfaces/deepgram/` + `app/services/ai_tools/agent_functions.py`

| 功能         | 端点                                                                     | 备注                                         |
| ------------ | ------------------------------------------------------------------------ | -------------------------------------------- |
| Product TTS  | `POST https://api.deepgram.com/v1/speak?model={voice}&encoding=mp3`      | 由 `DeepgramSpeechSynthesisAdapter` 统一实现 |
| STT          | `POST https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true` |                                              |
| Live STT/TTS | WebSocket                                                                | 使用 `websockets` 库代理                     |

**Header**: `Authorization: Token {API_KEY}`

> **注意**: websockets v15.x 使用 `additional_headers`（不是 `extra_headers`）

## Realtime Caption Module

正式实时字幕/听写边界位于 `app/services/voice/realtime_caption/`，同时服务 Contextual Lookup 语音输入的 `dictation` 模式和 Podcast Live CC 的 `continuous` 模式。

- 能力探测：authenticated `GET /api/voice/captions/capability`，只返回 `enabled`、`mode=streaming`、`max_seconds`；不得返回 provider、model、endpoint 或 secret。
- 会话入口：authenticated `WS /api/voice/captions/ws`。控制帧为 JSON，音频帧必须是 binary PCM16 little-endian / 16 kHz / mono。
- `transcript.partial` 是指定 `segment_id` 的完整可替换假设；只接受更高 `revision`。`transcript.final` 固化片段，`session.completed` 是唯一完成终态。
- 默认 profile 由后端 `REALTIME_CAPTION_PROVIDER` 和 `REALTIME_CAPTION_ENABLED_PROVIDERS` 显式选择；默认配置为 disabled，不做隐式 provider fallback。
- Web/Mobile 普通产品客户端不得选择 provider、提交上游 URL、传模型名或持有供应商密钥。Desktop 通过正式 `providerSettings.realtime_caption` 启动其 managed backend。
- 供应商协议只存在于 adapters：Voxtral 可在其上游内部使用 Base64 JSON，Fun-ASR 使用 DashScope task protocol，Xfyun 使用签名 URL 和节奏化 binary frames；这些都不是产品协议。
- 脱敏真实冒烟使用 `uv run python scripts/diagnose_realtime_captions.py`。输出只允许 provider ID、事件计数和 transcript 是否存在，不得打印密钥、签名 URL、原始供应商 payload 或 transcript 内容。

## Google Gemini

正式麦克风对话 Adapter 位于 `app/services/voice/realtime_conversation/gemini.py`，通过 `google-genai` Live API 产生标准化 Transcript、Response terminal 和 24 kHz PCM。`app/services/voice/voice_lab.py` 仍承载其他 Vendor Lab 实验，不得让 Browser/Mobile 直接持有 Gemini Key。

## Dashscope (Alibaba Cloud)

文件: `app/services/voice_lab.py`

| 功能         | 端点                                                                                               |
| ------------ | -------------------------------------------------------------------------------------------------- |
| TTS          | `POST https://dashscope.aliyuncs.com/api/v1/services/aigc/text-generation/generation` (Qwen3-TTS)  |
| STT          | `POST https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription` (Qwen3-ASR)          |
| Realtime STT | `wss://dashscope.aliyuncs.com/api-ws/v1/inference` (Fun-ASR realtime, backend adapter for Live CC) |
| LLM          | 使用 `AsyncOpenAI` 兼容模式，模型 `qwen3-30b-a3b` "Deep Thinking"                                  |

**Header**: `Authorization: Bearer {API_KEY}`

Fun-ASR Live CC and dictation reuse `DASHSCOPE_API_KEY`; do not expose this key to web or mobile clients. Select it explicitly with `REALTIME_CAPTION_PROVIDER=fun_asr` and include `fun_asr` in `REALTIME_CAPTION_ENABLED_PROVIDERS`; clients still connect only to `/api/voice/captions/ws`.

## Xfyun RTASR

| 功能         | 端点                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------ |
| Realtime STT | `wss://office-api-ast-dx.iflyaisol.com/ast/communicate/v1` (实时语音转写大模型, backend adapter for Live CC) |

Xfyun RTASR keeps `XFYUN_RTASR_APP_ID`, `XFYUN_RTASR_ACCESS_KEY_ID`, and `XFYUN_RTASR_ACCESS_KEY_SECRET` on the backend. Select it explicitly with `REALTIME_CAPTION_PROVIDER=xfyun_rtasr` and include `xfyun_rtasr` in `REALTIME_CAPTION_ENABLED_PROVIDERS`; clients still connect only to `/api/voice/captions/ws`. The adapter signs the WebSocket URL with HMAC-SHA1, forwards PCM16/16 kHz audio as 1280-byte frames paced at 40 ms, and sends Xfyun's `{ "end": true, "sessionId": ... }` marker on final commit.

## 为什么选择 Raw API 而非 SDK？

1. SDK 版本不匹配导致频繁故障（v3 vs v4 vs v5 API 变更）
2. 文档经常过时；原始 API 规范更可靠
3. 更好的错误处理和调试可见性
4. 减少依赖包体积
