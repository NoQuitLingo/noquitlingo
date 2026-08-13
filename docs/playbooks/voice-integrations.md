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

## Google Gemini

文件: `app/services/voice/voice_lab.py`

使用官方 `google-genai` SDK，通过 Live API 支持多模态 TTS/STT。

## Dashscope (Alibaba Cloud)

文件: `app/services/voice_lab.py`

| 功能         | 端点                                                                                               |
| ------------ | -------------------------------------------------------------------------------------------------- |
| TTS          | `POST https://dashscope.aliyuncs.com/api/v1/services/aigc/text-generation/generation` (Qwen3-TTS)  |
| STT          | `POST https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription` (Qwen3-ASR)          |
| Realtime STT | `wss://dashscope.aliyuncs.com/api-ws/v1/inference` (Fun-ASR realtime, backend adapter for Live CC) |
| LLM          | 使用 `AsyncOpenAI` 兼容模式，模型 `qwen3-30b-a3b` "Deep Thinking"                                  |

**Header**: `Authorization: Bearer {API_KEY}`

Fun-ASR Live CC reuses `DASHSCOPE_API_KEY`; do not expose this key to web or mobile clients. Enable the backend provider with `REALTIME_CAPTION_ENABLED_PROVIDERS=voxtral,fun_asr` and route client sessions through `/api/realtime-captions/ws?provider=fun_asr`.

## Xfyun RTASR

| 功能         | 端点                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------ |
| Realtime STT | `wss://office-api-ast-dx.iflyaisol.com/ast/communicate/v1` (实时语音转写大模型, backend adapter for Live CC) |

Xfyun RTASR Live CC keeps `XFYUN_RTASR_APP_ID`, `XFYUN_RTASR_ACCESS_KEY_ID`, and `XFYUN_RTASR_ACCESS_KEY_SECRET` on the backend. Enable it with `REALTIME_CAPTION_ENABLED_PROVIDERS=voxtral,xfyun_rtasr` and route client sessions through `/api/realtime-captions/ws?provider=xfyun_rtasr`. The adapter signs the WebSocket URL with HMAC-SHA1, forwards PCM16/16 kHz audio as 1280-byte frames paced at 40 ms, and sends Xfyun's `{ "end": true, "sessionId": ... }` marker on final commit.

## 为什么选择 Raw API 而非 SDK？

1. SDK 版本不匹配导致频繁故障（v3 vs v4 vs v5 API 变更）
2. 文档经常过时；原始 API 规范更可靠
3. 更好的错误处理和调试可见性
4. 减少依赖包体积
