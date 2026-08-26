---
name: Log Bridge
description: Use when debugging frontend-backend interactions, tracing AI or audio flows, or inspecting unified runtime logs collected through the frontend log bridge.
---

# Unified Log System (Log Bridge)

This project has a centralized logging system that collects both frontend and backend logs.

## Architecture

- Backend collector: `app/services/core/log_collector.py`
- Frontend bridge: `frontend/src/utils/logBridge.js`
- Log file: `logs/unified.log`

Behavior:

- The frontend bridge intercepts `console.log` and sends entries to the backend via `navigator.sendBeacon`.
- `logs/unified.log` is cleared on each server restart.
- Do not commit `logs/unified.log`.

## Categories

| Category | Description | Color |
| --------------- | ----------------------------- | ------ |
| `user_input` | User speech/text, STT results | Blue |
| `agent_output` | AI responses, TTS | Green |
| `function_call` | Tool/function executions | Violet |
| `audio` | Audio processing, chunks | Cyan |
| `network` | API calls, WebSocket, latency | Yellow |
| `lifecycle` | Connect/disconnect/init | White |
| `general` | Default | White |

## Debugging

Read recent entries directly:

```powershell
Get-Content logs/unified.log -Tail 50
```

## Runtime Memory And Cache Logs

The API emits `Runtime census:`, `Event loop lag:`, and `Podcast player bundle built:` records for correlating request latency with cache pressure, process memory, swap, and page faults. Field definitions and the triage procedure live in `docs/playbooks/runtime-cache-diagnostics.md`.
