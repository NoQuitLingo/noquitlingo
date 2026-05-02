# Podcast Realtime Captions Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add ephemeral realtime captions to normal podcast playback using the existing Voxtral realtime WebSocket protocol and locally available podcast audio.

**Architecture:** `PodcastContext` continues to own normal podcast playback and will also own live-caption state/actions. A small side-effect controller taps the existing `HTMLAudioElement` with Web Audio, streams 16 kHz PCM16 chunks to Voxtral, and reports caption events back to React state. `PlayerBar` renders the trigger and live-caption overlay.

**Tech Stack:** React 19, Vite, Vitest, Web Audio API, browser WebSocket, existing `PodcastContext`, existing `resolvePodcastAudioSource`, existing Voxtral realtime protocol helpers.

**Repo Constraints:** Do not create a git worktree for this repo. Do not use subagents unless the user explicitly asks for subagent-driven implementation.

---

## Task 1: Share Voxtral Realtime Helpers

**Files:**

- Create: `apps/web/src/utils/voxtralRealtime.ts`
- Create: `apps/web/src/utils/voxtralRealtime.test.ts`
- Modify: `apps/web/src/views/debug/voxtralRealtime.ts`
- Modify: `apps/web/src/views/debug/voxtralRealtime.test.ts`

**Step 1: Write the shared helper tests**

Create `apps/web/src/utils/voxtralRealtime.test.ts` by moving the existing helper tests from `apps/web/src/views/debug/voxtralRealtime.test.ts` and adding parser coverage:

```ts
import { describe, expect, it } from "vitest";

import {
  createAppendAudioEvent,
  createCommitAudioEvent,
  floatTo16BitPcm,
  parseVoxtralRealtimeEvent,
  resampleLinear,
} from "./voxtralRealtime";

describe("voxtralRealtime helpers", () => {
  it("converts float audio samples to little-endian PCM16", () => {
    const pcm = floatTo16BitPcm(new Float32Array([-1, 0, 1]));

    expect(Array.from(new Uint8Array(pcm.buffer))).toEqual([
      0x00, 0x80, 0x00, 0x00, 0xff, 0x7f,
    ]);
  });

  it("resamples mono audio with linear interpolation", () => {
    const resampled = resampleLinear(new Float32Array([0, 1, 0]), 3, 2);

    expect(Array.from(resampled)).toEqual([0, 0.5]);
  });

  it("builds vLLM append events with base64 PCM audio", () => {
    const event = createAppendAudioEvent(new Int16Array([0, 32767]));

    expect(event).toEqual({
      type: "input_audio_buffer.append",
      audio: "AAD/fw==",
    });
  });

  it("builds final commit events without closing the transport", () => {
    expect(createCommitAudioEvent(true)).toEqual({
      type: "input_audio_buffer.commit",
      final: true,
    });
  });

  it("parses transcription delta events", () => {
    expect(
      parseVoxtralRealtimeEvent(
        JSON.stringify({ type: "transcription.delta", delta: "hello" }),
      ),
    ).toEqual({ type: "transcription.delta", delta: "hello" });
  });

  it("returns an error event for invalid JSON", () => {
    expect(parseVoxtralRealtimeEvent("not json")).toEqual({
      type: "error",
      message: "Received non-JSON realtime event",
    });
  });
});
```

**Step 2: Run the test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- src/utils/voxtralRealtime.test.ts`

Expected: FAIL because `apps/web/src/utils/voxtralRealtime.ts` does not exist yet.

**Step 3: Create the shared implementation**

Move the helper implementation from `apps/web/src/views/debug/voxtralRealtime.ts` into `apps/web/src/utils/voxtralRealtime.ts` and add event parsing:

```ts
export const VOXTRAL_DEFAULT_WS_URL = "ws://localhost:8000/v1/realtime";
export const VOXTRAL_DEFAULT_MODEL =
  "mistralai/Voxtral-Mini-4B-Realtime-2602";
export const VOXTRAL_TARGET_SAMPLE_RATE = 16000;

export interface VoxtralAppendAudioEvent {
  type: "input_audio_buffer.append";
  audio: string;
}

export interface VoxtralCommitAudioEvent {
  type: "input_audio_buffer.commit";
  final: boolean;
}

export type VoxtralRealtimeEvent =
  | { type: "transcription.delta"; delta: string }
  | { type: "transcription.done"; text?: string }
  | { type: "error"; message: string; code?: string }
  | { type: string; [key: string]: unknown };

export function parseVoxtralRealtimeEvent(raw: string): VoxtralRealtimeEvent {
  try {
    const payload = JSON.parse(raw) as Record<string, unknown>;
    if (payload.type === "transcription.delta") {
      return {
        type: "transcription.delta",
        delta: typeof payload.delta === "string" ? payload.delta : "",
      };
    }
    if (payload.type === "transcription.done") {
      return {
        type: "transcription.done",
        text: typeof payload.text === "string" ? payload.text : undefined,
      };
    }
    if (payload.type === "error") {
      const error = payload.error as { message?: string; code?: string } | undefined;
      return {
        type: "error",
        message:
          error?.message ||
          (typeof payload.message === "string" ? payload.message : "Realtime server error"),
        code: error?.code,
      };
    }
    return {
      type: typeof payload.type === "string" ? payload.type : "unknown",
      ...payload,
    };
  } catch {
    return { type: "error", message: "Received non-JSON realtime event" };
  }
}
```

Then copy the existing `resampleLinear`, `floatTo16BitPcm`, `int16ArrayToBase64`, `createAppendAudioEvent`, and `createCommitAudioEvent` functions unchanged.

Update `apps/web/src/views/debug/voxtralRealtime.ts` to re-export the shared helpers:

```ts
export * from "../../utils/voxtralRealtime";
```

Update `apps/web/src/views/debug/voxtralRealtime.test.ts` to either import from `../../utils/voxtralRealtime` or delete the duplicate test file if the new utility test fully replaces it. Prefer deleting the duplicate if no other debug-specific behavior remains.

**Step 4: Run tests to verify they pass**

Run: `pnpm --filter @lumoralingo/web test -- src/utils/voxtralRealtime.test.ts src/views/debug/voxtralRealtime.test.ts`

Expected: PASS. If the debug test file was deleted, run only `src/utils/voxtralRealtime.test.ts`.

**Step 5: Commit**

```bash
git add apps/web/src/utils/voxtralRealtime.ts apps/web/src/utils/voxtralRealtime.test.ts apps/web/src/views/debug/voxtralRealtime.ts apps/web/src/views/debug/voxtralRealtime.test.ts
git commit -m "refactor: share Voxtral realtime helpers"
```

---

## Task 2: Add Realtime Caption Source Eligibility

**Files:**

- Modify: `apps/web/src/views/player/podcastAudioSource.ts`
- Modify: `apps/web/src/views/player/podcastAudioSource.test.ts`

**Step 1: Write the failing eligibility tests**

Add these tests to `apps/web/src/views/player/podcastAudioSource.test.ts`:

```ts
import {
  canUseRealtimeCaptionsForPodcastAudio,
  resolvePodcastAudioSource,
} from "./podcastAudioSource";

it("allows realtime captions for local desktop audio", () => {
  expect(canUseRealtimeCaptionsForPodcastAudio("desktop-file", "blob:desktop-audio")).toBe(true);
});

it("allows realtime captions for cached audio", () => {
  expect(canUseRealtimeCaptionsForPodcastAudio("cache", "blob:cached-audio")).toBe(true);
});

it("allows realtime captions for any blob-backed source", () => {
  expect(canUseRealtimeCaptionsForPodcastAudio("remote", "blob:manual-audio")).toBe(true);
});

it("rejects realtime captions for remote podcast streams", () => {
  expect(canUseRealtimeCaptionsForPodcastAudio("remote", "https://cdn.example.com/audio.mp3")).toBe(false);
});
```

If the file already imports `resolvePodcastAudioSource`, merge the imports instead of duplicating them.

**Step 2: Run the test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- src/views/player/podcastAudioSource.test.ts`

Expected: FAIL because `canUseRealtimeCaptionsForPodcastAudio` does not exist.

**Step 3: Implement the helper**

Add to `apps/web/src/views/player/podcastAudioSource.ts`:

```ts
export function canUseRealtimeCaptionsForPodcastAudio(
  source: PodcastAudioUrlSource | null | undefined,
  audioUrl: string | null | undefined,
): boolean {
  const normalizedUrl = (audioUrl || "").trim().toLowerCase();
  if (normalizedUrl.startsWith("blob:")) {
    return true;
  }
  return source === "desktop-file" || source === "cache";
}
```

**Step 4: Run the test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- src/views/player/podcastAudioSource.test.ts`

Expected: PASS.

**Step 5: Commit**

```bash
git add apps/web/src/views/player/podcastAudioSource.ts apps/web/src/views/player/podcastAudioSource.test.ts
git commit -m "feat: detect podcast realtime caption eligibility"
```

---

## Task 3: Add Pure Live Caption State

**Files:**

- Create: `apps/web/src/context/podcast/realtimeCaptionState.ts`
- Create: `apps/web/src/context/podcast/realtimeCaptionState.test.ts`

**Step 1: Write the failing reducer tests**

Create `apps/web/src/context/podcast/realtimeCaptionState.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import {
  createInitialLiveCaptionState,
  reduceLiveCaptionState,
} from "./realtimeCaptionState";

describe("realtimeCaptionState", () => {
  it("accumulates partial deltas", () => {
    const first = reduceLiveCaptionState(createInitialLiveCaptionState(), {
      type: "delta",
      delta: "hello ",
    });
    const second = reduceLiveCaptionState(first, {
      type: "delta",
      delta: "world",
    });

    expect(second.partialText).toBe("hello world");
  });

  it("commits done text and clears partial text", () => {
    const withPartial = reduceLiveCaptionState(createInitialLiveCaptionState(), {
      type: "delta",
      delta: "hello",
    });

    const done = reduceLiveCaptionState(withPartial, {
      type: "done",
      text: "hello world",
    });

    expect(done.partialText).toBe("");
    expect(done.finalText).toBe("hello world");
  });

  it("keeps final text when clearing only partial text after seek", () => {
    const done = reduceLiveCaptionState(createInitialLiveCaptionState(), {
      type: "done",
      text: "first sentence",
    });

    const cleared = reduceLiveCaptionState(done, { type: "clear-partial" });

    expect(cleared.finalText).toBe("first sentence");
    expect(cleared.partialText).toBe("");
  });

  it("sets error state", () => {
    const state = reduceLiveCaptionState(createInitialLiveCaptionState(), {
      type: "error",
      message: "Realtime caption server unavailable.",
    });

    expect(state.status).toBe("error");
    expect(state.error).toBe("Realtime caption server unavailable.");
  });
});
```

**Step 2: Run the test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- src/context/podcast/realtimeCaptionState.test.ts`

Expected: FAIL because `realtimeCaptionState.ts` does not exist.

**Step 3: Implement the reducer**

Create `apps/web/src/context/podcast/realtimeCaptionState.ts`:

```ts
export type LiveCaptionStatus =
  | "idle"
  | "connecting"
  | "listening"
  | "paused"
  | "stopping"
  | "error";

export interface LiveCaptionState {
  status: LiveCaptionStatus;
  partialText: string;
  finalText: string;
  error?: string;
  isAvailable: boolean;
}

export type LiveCaptionAction =
  | { type: "availability"; isAvailable: boolean }
  | { type: "status"; status: LiveCaptionStatus }
  | { type: "delta"; delta: string }
  | { type: "done"; text?: string }
  | { type: "clear" }
  | { type: "clear-partial" }
  | { type: "error"; message: string };

export function createInitialLiveCaptionState(): LiveCaptionState {
  return {
    status: "idle",
    partialText: "",
    finalText: "",
    isAvailable: false,
  };
}

export function reduceLiveCaptionState(
  state: LiveCaptionState,
  action: LiveCaptionAction,
): LiveCaptionState {
  switch (action.type) {
    case "availability":
      return { ...state, isAvailable: action.isAvailable };
    case "status":
      return { ...state, status: action.status, error: undefined };
    case "delta":
      return {
        ...state,
        status: state.status === "paused" ? state.status : "listening",
        partialText: `${state.partialText}${action.delta}`,
        error: undefined,
      };
    case "done": {
      const text = (action.text || state.partialText).trim();
      return {
        ...state,
        status: "idle",
        partialText: "",
        finalText: text
          ? `${state.finalText}${state.finalText ? "\n" : ""}${text}`
          : state.finalText,
        error: undefined,
      };
    }
    case "clear":
      return { ...state, partialText: "", finalText: "", error: undefined };
    case "clear-partial":
      return { ...state, partialText: "" };
    case "error":
      return { ...state, status: "error", error: action.message };
    default:
      return state;
  }
}
```

**Step 4: Run the test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- src/context/podcast/realtimeCaptionState.test.ts`

Expected: PASS.

**Step 5: Commit**

```bash
git add apps/web/src/context/podcast/realtimeCaptionState.ts apps/web/src/context/podcast/realtimeCaptionState.test.ts
git commit -m "feat: add podcast live caption state"
```

---

## Task 4: Implement The Realtime Caption Controller

**Files:**

- Create: `apps/web/src/context/podcast/PodcastRealtimeCaptionController.ts`
- Create: `apps/web/src/context/podcast/PodcastRealtimeCaptionController.test.ts`

**Step 1: Write the failing controller tests**

Create `apps/web/src/context/podcast/PodcastRealtimeCaptionController.test.ts` with dependency-injected WebSocket and audio graph fakes:

```ts
import { describe, expect, it, vi } from "vitest";

import { PodcastRealtimeCaptionController } from "./PodcastRealtimeCaptionController";

function createFakeWebSocket() {
  const socket = {
    readyState: 0,
    sent: [] as string[],
    onopen: null as null | (() => void),
    onmessage: null as null | ((event: { data: string }) => void),
    onerror: null as null | (() => void),
    onclose: null as null | (() => void),
    send: vi.fn((payload: string) => socket.sent.push(payload)),
    close: vi.fn(),
  };
  return socket;
}

describe("PodcastRealtimeCaptionController", () => {
  it("opens a session and sends session update plus prime commit", async () => {
    const socket = createFakeWebSocket();
    const statuses: string[] = [];

    const controller = new PodcastRealtimeCaptionController({
      audio: {} as HTMLAudioElement,
      createWebSocket: () => socket as unknown as WebSocket,
      createAudioGraph: vi.fn(async () => ({
        sampleRate: 48000,
        cleanup: vi.fn(),
        setAudioChunkHandler: vi.fn(),
      })),
      onStatus: (status) => statuses.push(status),
      onDelta: vi.fn(),
      onDone: vi.fn(),
      onError: vi.fn(),
    });

    const startPromise = controller.start();
    socket.readyState = 1;
    socket.onopen?.();
    await startPromise;

    expect(statuses).toContain("connecting");
    expect(statuses).toContain("listening");
    expect(socket.sent[0]).toContain("session.update");
    expect(socket.sent[1]).toContain("input_audio_buffer.commit");
  });

  it("reports delta and done events", async () => {
    const socket = createFakeWebSocket();
    const onDelta = vi.fn();
    const onDone = vi.fn();

    const controller = new PodcastRealtimeCaptionController({
      audio: {} as HTMLAudioElement,
      createWebSocket: () => socket as unknown as WebSocket,
      createAudioGraph: vi.fn(async () => ({
        sampleRate: 48000,
        cleanup: vi.fn(),
        setAudioChunkHandler: vi.fn(),
      })),
      onStatus: vi.fn(),
      onDelta,
      onDone,
      onError: vi.fn(),
    });

    const startPromise = controller.start();
    socket.readyState = 1;
    socket.onopen?.();
    await startPromise;

    socket.onmessage?.({
      data: JSON.stringify({ type: "transcription.delta", delta: "hello" }),
    });
    socket.onmessage?.({
      data: JSON.stringify({ type: "transcription.done", text: "hello world" }),
    });

    expect(onDelta).toHaveBeenCalledWith("hello");
    expect(onDone).toHaveBeenCalledWith("hello world");
  });

  it("sends final commit on stop and cleans up audio graph", async () => {
    const socket = createFakeWebSocket();
    const cleanup = vi.fn();

    const controller = new PodcastRealtimeCaptionController({
      audio: {} as HTMLAudioElement,
      createWebSocket: () => socket as unknown as WebSocket,
      createAudioGraph: vi.fn(async () => ({
        sampleRate: 48000,
        cleanup,
        setAudioChunkHandler: vi.fn(),
      })),
      onStatus: vi.fn(),
      onDelta: vi.fn(),
      onDone: vi.fn(),
      onError: vi.fn(),
    });

    const startPromise = controller.start();
    socket.readyState = 1;
    socket.onopen?.();
    await startPromise;

    await controller.stop();

    expect(socket.send).toHaveBeenCalledWith(
      JSON.stringify({ type: "input_audio_buffer.commit", final: true }),
    );
    expect(cleanup).toHaveBeenCalled();
  });
});
```

**Step 2: Run the test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- src/context/podcast/PodcastRealtimeCaptionController.test.ts`

Expected: FAIL because the controller file does not exist.

**Step 3: Implement the controller**

Create `apps/web/src/context/podcast/PodcastRealtimeCaptionController.ts`.

Required shape:

```ts
import {
  createAppendAudioEvent,
  createCommitAudioEvent,
  floatTo16BitPcm,
  parseVoxtralRealtimeEvent,
  resampleLinear,
  VOXTRAL_DEFAULT_MODEL,
  VOXTRAL_DEFAULT_WS_URL,
  VOXTRAL_TARGET_SAMPLE_RATE,
} from "../../utils/voxtralRealtime";
import type { LiveCaptionStatus } from "./realtimeCaptionState";

type AudioChunkHandler = (chunk: Float32Array, sampleRate: number) => void;

interface RealtimeAudioGraph {
  sampleRate: number;
  setAudioChunkHandler: (handler: AudioChunkHandler | null) => void;
  cleanup: () => void | Promise<void>;
}

interface PodcastRealtimeCaptionControllerOptions {
  audio: HTMLAudioElement;
  wsUrl?: string;
  model?: string;
  createWebSocket?: (url: string) => WebSocket;
  createAudioGraph?: (audio: HTMLAudioElement) => Promise<RealtimeAudioGraph>;
  onStatus: (status: LiveCaptionStatus) => void;
  onDelta: (delta: string) => void;
  onDone: (text?: string) => void;
  onError: (message: string) => void;
}

export class PodcastRealtimeCaptionController {
  // Implement constructor, start, pause, resume, stop, dispose.
}
```

Implementation requirements:

- `start()` sets `connecting`, opens the WebSocket, sends `session.update`, sends `createCommitAudioEvent(false)`, creates the audio graph, registers chunk handler, then sets `listening`.
- The chunk handler returns early when paused or the socket is not open.
- The chunk handler resamples to `VOXTRAL_TARGET_SAMPLE_RATE`, converts to PCM16, and sends `createAppendAudioEvent(pcm)`.
- `pause()` stops sending chunks and sets `paused`.
- `resume()` resumes sending chunks and sets `listening`.
- `stop()` sets `stopping`, sends `createCommitAudioEvent(true)` if the socket is open, then cleans up graph and socket.
- `dispose()` always cleans up without requiring a final server response.
- `onmessage` uses `parseVoxtralRealtimeEvent` and calls `onDelta`, `onDone`, or `onError`.
- `onerror` reports `Realtime caption server unavailable.`.

Default audio graph implementation:

```ts
async function createDefaultAudioGraph(
  audio: HTMLAudioElement,
): Promise<RealtimeAudioGraph> {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const audioContext = new AudioCtx();
  if (audioContext.state === "suspended") {
    await audioContext.resume();
  }

  const source = audioContext.createMediaElementSource(audio);
  const processor = audioContext.createScriptProcessor(4096, 1, 1);
  const silentGain = audioContext.createGain();
  silentGain.gain.value = 0;

  let handler: AudioChunkHandler | null = null;
  processor.onaudioprocess = (event) => {
    const input = event.inputBuffer.getChannelData(0);
    handler?.(input, audioContext.sampleRate);
  };

  source.connect(audioContext.destination);
  source.connect(processor);
  processor.connect(silentGain);
  silentGain.connect(audioContext.destination);

  return {
    sampleRate: audioContext.sampleRate,
    setAudioChunkHandler: (next) => {
      handler = next;
    },
    cleanup: async () => {
      processor.disconnect();
      silentGain.disconnect();
      source.disconnect();
      if (audioContext.state !== "closed") {
        await audioContext.close();
      }
    },
  };
}
```

If TypeScript complains about `webkitAudioContext`, add a local type cast instead of global type changes.

**Step 4: Run the test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- src/context/podcast/PodcastRealtimeCaptionController.test.ts`

Expected: PASS.

**Step 5: Commit**

```bash
git add apps/web/src/context/podcast/PodcastRealtimeCaptionController.ts apps/web/src/context/podcast/PodcastRealtimeCaptionController.test.ts
git commit -m "feat: stream podcast audio to realtime captions"
```

---

## Task 5: Wire Live Captions Into PodcastContext

**Files:**

- Modify: `apps/web/src/context/PodcastContext.tsx`
- Modify: `apps/web/src/views/player/podcastAudioSource.ts` if Task 2 did not export the needed type/helper cleanly

**Step 1: Add context-level type expectations**

There is no existing focused `PodcastContext` render test. Do not add a brittle provider integration test unless it stays small. Use the pure reducer and controller tests as regression coverage, then rely on typecheck for context integration.

**Step 2: Modify the context interface**

In `PodcastContext.tsx`, import:

```ts
import type { PodcastAudioUrlSource } from "../views/player/podcastAudioSource";
import { canUseRealtimeCaptionsForPodcastAudio } from "../views/player/podcastAudioSource";
import { PodcastRealtimeCaptionController } from "./podcast/PodcastRealtimeCaptionController";
import {
  createInitialLiveCaptionState,
  reduceLiveCaptionState,
  type LiveCaptionState,
} from "./podcast/realtimeCaptionState";
```

Extend `PodcastContextValue`:

```ts
liveCaptions: LiveCaptionState;
startLiveCaptions: () => Promise<void>;
stopLiveCaptions: () => Promise<void>;
clearLiveCaptions: () => void;
```

Add state/refs near playback state:

```ts
const [liveCaptions, setLiveCaptions] = useState(createInitialLiveCaptionState);
const realtimeCaptionControllerRef = useRef<PodcastRealtimeCaptionController | null>(null);
const currentAudioSourceRef = useRef<PodcastAudioUrlSource | null>(null);
const currentAudioUrlRef = useRef("");
```

**Step 3: Store resolved audio source during playback setup**

In `playEpisode`, after `resolvePodcastAudioSource`:

```ts
currentAudioSourceRef.current = resolvedSource.source;
currentAudioUrlRef.current = audioSrc;
setLiveCaptions((state) =>
  reduceLiveCaptionState(state, {
    type: "availability",
    isAvailable: canUseRealtimeCaptionsForPodcastAudio(
      resolvedSource.source,
      audioSrc,
    ),
  }),
);
```

Reset these refs on failed resolution and `stop()`.

**Step 4: Add live-caption actions**

Add these callbacks before the `value` object:

```ts
const clearLiveCaptions = useCallback(() => {
  setLiveCaptions((state) => reduceLiveCaptionState(state, { type: "clear" }));
}, []);

const stopLiveCaptions = useCallback(async () => {
  const controller = realtimeCaptionControllerRef.current;
  realtimeCaptionControllerRef.current = null;
  if (controller) {
    await controller.stop();
  }
  setLiveCaptions((state) =>
    reduceLiveCaptionState(state, { type: "status", status: "idle" }),
  );
}, []);

const startLiveCaptions = useCallback(async () => {
  const audio = audioRef.current;
  if (!audio || !currentEpisodeRef.current) return;

  const isAvailable = canUseRealtimeCaptionsForPodcastAudio(
    currentAudioSourceRef.current,
    currentAudioUrlRef.current,
  );
  if (!isAvailable) {
    addToast("Download episode first to use live captions.", "info");
    setLiveCaptions((state) =>
      reduceLiveCaptionState(state, { type: "availability", isAvailable: false }),
    );
    return;
  }

  if (realtimeCaptionControllerRef.current) return;

  const controller = new PodcastRealtimeCaptionController({
    audio,
    onStatus: (status) => {
      setLiveCaptions((state) => reduceLiveCaptionState(state, { type: "status", status }));
    },
    onDelta: (delta) => {
      setLiveCaptions((state) => reduceLiveCaptionState(state, { type: "delta", delta }));
    },
    onDone: (text) => {
      setLiveCaptions((state) => reduceLiveCaptionState(state, { type: "done", text }));
      realtimeCaptionControllerRef.current = null;
    },
    onError: (message) => {
      setLiveCaptions((state) => reduceLiveCaptionState(state, { type: "error", message }));
      realtimeCaptionControllerRef.current?.dispose();
      realtimeCaptionControllerRef.current = null;
    },
  });

  realtimeCaptionControllerRef.current = controller;
  try {
    await controller.start();
  } catch (error) {
    realtimeCaptionControllerRef.current = null;
    setLiveCaptions((state) =>
      reduceLiveCaptionState(state, {
        type: "error",
        message:
          error instanceof Error
            ? error.message
            : "Couldn't capture local playback audio.",
      }),
    );
  }
}, [addToast]);
```

**Step 5: Keep caption status aligned with playback**

In the audio element `play` listener, call `realtimeCaptionControllerRef.current?.resume()`.

In the audio element `pause` listener, call `realtimeCaptionControllerRef.current?.pause()` unless `isFinishingRef.current` is true.

In `seek`, after updating `currentTime`, clear partial text:

```ts
setLiveCaptions((state) => reduceLiveCaptionState(state, { type: "clear-partial" }));
```

In `playEpisode` before ending the previous session, stop/dispose the current realtime caption controller without sending misleading final data:

```ts
realtimeCaptionControllerRef.current?.dispose();
realtimeCaptionControllerRef.current = null;
setLiveCaptions(createInitialLiveCaptionState());
```

In `stop()`, also dispose the controller and reset caption state.

**Step 6: Expose values**

Add to the `value` object:

```ts
liveCaptions,
startLiveCaptions,
stopLiveCaptions,
clearLiveCaptions,
```

**Step 7: Run typecheck**

Run: `pnpm --filter @lumoralingo/web typecheck`

Expected: PASS.

**Step 8: Commit**

```bash
git add apps/web/src/context/PodcastContext.tsx
git commit -m "feat: expose podcast live captions"
```

---

## Task 6: Add PlayerBar Trigger And Caption Overlay

**Files:**

- Modify: `apps/web/src/components/podcast/PlayerBar.tsx`
- Create: `apps/web/src/components/podcast/PlayerBar.test.tsx`

**Step 1: Write the failing rendering tests**

Create `apps/web/src/components/podcast/PlayerBar.test.tsx`:

```tsx
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import PlayerBar from "./PlayerBar";
import { usePodcast } from "../../context/PodcastContext";

vi.mock("../../context/PodcastContext", () => ({
  usePodcast: vi.fn(),
}));

function mockPodcast(overrides = {}) {
  vi.mocked(usePodcast).mockReturnValue({
    currentEpisode: {
      id: 1,
      title: "Episode one",
      audio_url: "blob:episode-one",
      image_url: null,
    },
    currentFeed: { id: 10, title: "Feed", image_url: null },
    isPlaying: true,
    isLoading: false,
    currentTime: 12,
    duration: 120,
    playbackRate: 1,
    togglePlayPause: vi.fn(),
    skip: vi.fn(),
    seek: vi.fn(),
    stop: vi.fn(),
    setPlaybackRate: vi.fn(),
    liveCaptions: {
      status: "idle",
      partialText: "",
      finalText: "",
      isAvailable: true,
    },
    startLiveCaptions: vi.fn(),
    stopLiveCaptions: vi.fn(),
    clearLiveCaptions: vi.fn(),
    ...overrides,
  } as ReturnType<typeof usePodcast>);
}

describe("PlayerBar realtime captions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the Live CC control for an active podcast", () => {
    mockPodcast();

    const html = renderToString(
      <MemoryRouter initialEntries={["/podcast/feed/10"]}>
        <PlayerBar />
      </MemoryRouter>,
    );

    expect(html).toContain("Live CC");
  });

  it("renders partial live caption text", () => {
    mockPodcast({
      liveCaptions: {
        status: "listening",
        partialText: "this is live",
        finalText: "",
        isAvailable: true,
      },
    });

    const html = renderToString(
      <MemoryRouter initialEntries={["/podcast/feed/10"]}>
        <PlayerBar />
      </MemoryRouter>,
    );

    expect(html).toContain("this is live");
  });
});
```

Adjust the mocked return type if TypeScript complains about missing context fields after Task 5.

**Step 2: Run the test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- src/components/podcast/PlayerBar.test.tsx`

Expected: FAIL because the UI does not render `Live CC` yet.

**Step 3: Implement the desktop control**

In `PlayerBar.tsx`, destructure live-caption values from `usePodcast()`:

```ts
liveCaptions,
startLiveCaptions,
stopLiveCaptions,
clearLiveCaptions,
```

Add helpers inside the component:

```ts
const liveCaptionsActive = !["idle", "error"].includes(liveCaptions.status);
const liveCaptionButtonLabel = liveCaptionsActive ? "Stop CC" : "Live CC";
```

Add a button near the speed control:

```tsx
<button
  type="button"
  onClick={() => {
    if (liveCaptionsActive) {
      void stopLiveCaptions();
    } else {
      void startLiveCaptions();
    }
  }}
  className={`rounded-lg border px-2 py-1 text-xs font-mono transition-colors md:px-3 md:py-1.5 md:text-sm ${
    liveCaptionsActive
      ? "border-accent-primary/40 bg-accent-primary/10 text-accent-primary"
      : "border-border-default bg-bg-elevated text-text-primary hover:bg-bg-surface"
  }`}
  title={
    liveCaptions.isAvailable
      ? "Toggle realtime captions"
      : "Download episode first to use live captions"
  }
>
  {liveCaptionButtonLabel}
</button>
```

Do not hard-disable the button for unavailable sources; let `startLiveCaptions()` show the toast so the user gets feedback.

**Step 4: Add the caption panel**

Create a small internal component in `PlayerBar.tsx`:

```tsx
function LiveCaptionPanel({
  status,
  partialText,
  finalText,
  error,
  onStop,
  onClear,
}: {
  status: string;
  partialText: string;
  finalText: string;
  error?: string;
  onStop: () => void;
  onClear: () => void;
}) {
  const visible = status !== "idle" || partialText || finalText || error;
  if (!visible) return null;

  return (
    <div className="fixed bottom-[5.5rem] left-1/2 z-50 hidden w-[min(44rem,calc(100vw-2rem))] -translate-x-1/2 rounded-2xl border border-border-default bg-bg-surface/95 px-4 py-3 shadow-2xl backdrop-blur-xl lg:block">
      <div className="mb-2 flex items-center justify-between gap-3">
        <span className="text-[10px] font-mono uppercase tracking-[0.2em] text-accent-primary">
          Live captions · {status}
        </span>
        <div className="flex items-center gap-2">
          <button onClick={onClear} className="text-[10px] font-mono uppercase text-text-muted hover:text-text-primary">
            Clear
          </button>
          <button onClick={onStop} className="text-[10px] font-mono uppercase text-text-muted hover:text-semantic-danger">
            Stop
          </button>
        </div>
      </div>
      {error ? (
        <p className="text-sm text-semantic-danger">{error}</p>
      ) : (
        <>
          {finalText ? (
            <p className="line-clamp-2 whitespace-pre-wrap text-xs leading-5 text-text-muted">
              {finalText}
            </p>
          ) : null}
          <p className="mt-1 min-h-6 whitespace-pre-wrap text-base font-medium leading-7 text-text-primary">
            {partialText || "Listening for speech..."}
          </p>
        </>
      )}
    </div>
  );
}
```

Render it near the top-level fragment, before the desktop footer:

```tsx
<LiveCaptionPanel
  status={liveCaptions.status}
  partialText={liveCaptions.partialText}
  finalText={liveCaptions.finalText}
  error={liveCaptions.error}
  onStop={() => void stopLiveCaptions()}
  onClear={clearLiveCaptions}
/>
```

For mobile, add a compact caption text block inside the mobile player view below the title row when `liveCaptions.status !== "idle" || liveCaptions.partialText || liveCaptions.error`.

**Step 5: Run the test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- src/components/podcast/PlayerBar.test.tsx`

Expected: PASS.

**Step 6: Commit**

```bash
git add apps/web/src/components/podcast/PlayerBar.tsx apps/web/src/components/podcast/PlayerBar.test.tsx
git commit -m "feat: add podcast live caption controls"
```

---

## Task 7: Final Verification

**Files:**

- Verify all modified files from previous tasks.

**Step 1: Run targeted web tests**

Run:

```bash
pnpm --filter @lumoralingo/web test -- src/utils/voxtralRealtime.test.ts src/views/player/podcastAudioSource.test.ts src/context/podcast/realtimeCaptionState.test.ts src/context/podcast/PodcastRealtimeCaptionController.test.ts src/components/podcast/PlayerBar.test.tsx
```

Expected: PASS.

**Step 2: Run web typecheck**

Run:

```bash
pnpm --filter @lumoralingo/web typecheck
```

Expected: PASS.

**Step 3: Run focused build only if typecheck passes**

Run:

```bash
pnpm --filter @lumoralingo/web build
```

Expected: PASS.

**Step 4: Manual verification**

Use the manual checklist from `docs/plans/2026-05-02-podcast-realtime-captions-design.md`:

1. Start the Voxtral realtime server.
2. Download a podcast episode.
3. Play the episode in normal podcast mode.
4. Enable `CC Live`.
5. Confirm captions update while audio plays.
6. Pause, resume, seek, and stop playback.
7. Confirm the realtime caption session cleans up on episode close.

**Step 5: Commit any final fixes**

If verification required fixes:

```bash
git add <fixed-files>
git commit -m "fix: stabilize podcast live captions"
```

If no fixes were needed, do not create an empty commit.
