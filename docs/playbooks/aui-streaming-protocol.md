---
name: AUI Streaming Protocol
description: Architecture and event specifications for Agent-to-UI real-time streaming protocol.
---

# AUI Streaming Protocol (Agent-to-UI)

> **When to use**: Implement or debug real-time streaming UI updates from an Agent.

The system supports a streaming UI protocol for real-time Agent updates.

## Events

| Event                         | Description                                                |
| ----------------------------- | ---------------------------------------------------------- |
| `aui_render_snapshot`         | Full component render (backward compatible)                |
| `aui_text_delta`              | Incremental text update (ChatGPT-style)                    |
| `aui_text_message_start/end`  | Message lifecycle events (concurrent streams)              |
| `aui_messages_snapshot`       | Message history synchronization                            |
| `aui_state_snapshot`          | Full state (restore/initialization)                        |
| `aui_state_delta`             | Fine-grained state updates using **JSON Patch** (RFC 6902) |
| `aui_activity_snapshot/delta` | Activity progress tracking                                 |
| `aui_tool_call_*`             | Tool-call lifecycle (start/args/end/result)                |
| `aui_run_*`                   | Agent run lifecycle (started/finished/error)               |
| `aui_interrupt`               | Control-flow interruption (such as user input)             |

## Architecture

```
Backend                          Frontend
────────                         ────────
app.services.aui_events   →      AUIStreamHydrator
  (generate events)               (consume events + apply JSON Patch)

app.api.routers.aui_websocket    fast-json-patch
  (handle streaming transport)

app.services.aui_schema
  (validate component props with Pydantic)
```

## Interactivity (Bi-directional)

- **Downstream**: WebSocket pushes UI state (buttons/forms).
- **Upstream**: Clients send actions through `POST /api/aui/input`.
- **Backend**: `AUIInputService` uses **PostgreSQL LISTEN/NOTIFY** to pause execution and notify waiting Agents across processes.
- **Persistence**: User input is stored in the `aui_inputs` table so HITL workflows survive restarts.

## AG-UI Alignment (2025-12-23)

- `InterruptEvent` includes an automatically generated `interrupt_id` and structured `payload`.
- `RunFinishedEvent` supports `outcome="interrupt"` and associated interruption details.
- The `InterruptBanner` component displays interactive buttons from `payload.options`.

## WebSocket Transport (2025-12-23)

- **Backend**: The `/api/aui/ws/{stream_type}` endpoint is in `aui_websocket.py`.
- **Frontend**: The `useAUITransport` hook uses WebSocket only; `AUIContext` provides the `send` function.
- **Bidirectional**: The `interactive` and `interrupt` streams use `handle_interactive_stream` for HITL.
- **Unified**: WebSocket replaces legacy SSE as the sole transport (SSE code was removed in 2025-12).

## Mobile Compatibility (2025-12-25)

- **Frontend**: `useAUITransport.js` supports automatic reconnection with exponential backoff and visibility handling.
- **Layout**: `AUIStreamingDemo` and all inline components use a mobile-first design.
- **Touch Targets**: All interactive elements are optimized for a minimum height of 48px.
