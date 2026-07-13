---
name: Voice Integrations
description: Patterns for using raw `httpx` API calls for ElevenLabs, Deepgram, and Dashscope integrations.
---

# Voice Integrations (Raw API Pattern)

> **When to use**: 需要调用 ElevenLabs/Deepgram/Gemini/Dashscope 语音 API 时

As of 2025-12-19, all voice provider integrations use **raw `httpx` API calls** instead of SDKs for better stability and control.

## Local TTS

- Built-in text-to-speech uses Edge-TTS through `app/services/voice/tts.py`.
- Default voice: `en-US-AndrewMultilingualNeural`.
- Keep generated API docs and client settings aligned with that default when changing it.

## ElevenLabs

文件: `app/services/voice_lab.py`

| 功能 | 端点 | 方法 |
|------|------|------|
| TTS | `/v1/text-to-speech/{voice_id}` | POST JSON, streaming response |
| STT | `/v1/speech-to-text` | POST multipart form data |
| SFX | `/v1/sound-generation` | POST JSON |
| STS | `/v1/speech-to-speech/{voice_id}` | POST multipart form data |

**Header**: `xi-api-key: {API_KEY}`

## Deepgram

文件: `app/api/routers/voice_interfaces/deepgram/` + `app/services/ai_tools/agent_functions.py`

| 功能 | 端点 | 备注 |
|------|------|------|
| TTS | `POST https://api.deepgram.com/v1/speak?model={voice}&encoding=mp3` | |
| STT | `POST https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true` | |
| Live STT/TTS | WebSocket | 使用 `websockets` 库代理 |

**Header**: `Authorization: Token {API_KEY}`

> **注意**: websockets v15.x 使用 `additional_headers`（不是 `extra_headers`）

## Google Gemini

文件: `app/services/voice_lab.py`

使用官方 `google-genai` SDK，通过 Live API 支持多模态 TTS/STT。

## Dashscope (Alibaba Cloud)

文件: `app/services/voice_lab.py`

| 功能 | 端点 |
|------|------|
| TTS | `POST https://dashscope.aliyuncs.com/api/v1/services/aigc/text-generation/generation` (Qwen3-TTS) |
| STT | `POST https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription` (Qwen3-ASR) |
| Realtime STT | `wss://dashscope.aliyuncs.com/api-ws/v1/inference` (Fun-ASR realtime, backend adapter for Live CC) |
| LLM | 使用 `AsyncOpenAI` 兼容模式，模型 `qwen3-30b-a3b` "Deep Thinking" |

**Header**: `Authorization: Bearer {API_KEY}`

Fun-ASR Live CC reuses `DASHSCOPE_API_KEY`; do not expose this key to web or mobile clients. Enable the backend provider with `REALTIME_CAPTION_ENABLED_PROVIDERS=voxtral,fun_asr` and route client sessions through `/api/realtime-captions/ws?provider=fun_asr`.

## Xfyun RTASR

| 功能 | 端点 |
|------|------|
| Realtime STT | `wss://office-api-ast-dx.iflyaisol.com/ast/communicate/v1` (实时语音转写大模型, backend adapter for Live CC) |

Xfyun RTASR Live CC keeps `XFYUN_RTASR_APP_ID`, `XFYUN_RTASR_ACCESS_KEY_ID`, and `XFYUN_RTASR_ACCESS_KEY_SECRET` on the backend. Enable it with `REALTIME_CAPTION_ENABLED_PROVIDERS=voxtral,xfyun_rtasr` and route client sessions through `/api/realtime-captions/ws?provider=xfyun_rtasr`. The adapter signs the WebSocket URL with HMAC-SHA1, forwards PCM16/16 kHz audio as 1280-byte frames paced at 40 ms, and sends Xfyun's `{ "end": true, "sessionId": ... }` marker on final commit.

## 为什么选择 Raw API 而非 SDK？

1. SDK 版本不匹配导致频繁故障（v3 vs v4 vs v5 API 变更）
2. 文档经常过时；原始 API 规范更可靠
3. 更好的错误处理和调试可见性
4. 减少依赖包体积
