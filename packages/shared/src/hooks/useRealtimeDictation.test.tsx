import { createI18nRuntime } from "@noquitlingo/i18n";
import { I18nProvider } from "@noquitlingo/i18n/react";
import React from "react";
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "@noquitlingo/api";
import {
  bindClientPolicyAdmission,
  ensureClientCapabilities,
} from "../client-policy";

import {
  ProviderNeutralRealtimeCaptionClient,
  type CaptionCompletedEvent,
  type CaptionSessionReadyEvent,
  type RealtimeCaptionClientCallbacks,
  type RealtimeCaptionMode,
  type RealtimeCaptionSocket,
} from "../voice/realtimeCaption";
import {
  useRealtimeDictationViewModel,
  type RealtimeDictationCaptureAdapter,
  type RealtimeDictationClient,
  type RealtimeDictationViewModel,
} from "./useRealtimeDictation";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReturnType<typeof create>;
let unbind: () => void;
beforeEach(async () => {
  const scope = "lookup-account";
  authService.setSessionScope(scope);
  vi.spyOn(authService, "authFetch")
    .mockResolvedValueOnce(
      Response.json({
        schema_version: 1,
        backend_version: null,
        features: {
          dictation: { state: "available", mode: "streaming", max_seconds: 60 },
        },
      }),
    )
    .mockRejectedValue(new TypeError("blocked"));
  unbind = bindClientPolicyAdmission({
    getAdmission: () => ({ scope, epoch: 1 }),
    subscribe: () => () => {},
  });
  await ensureClientCapabilities();
});
afterEach(() => {
  act(() => root?.unmount());
  unbind();
  authService.setSessionScope(null);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

class FakeCaptionClient implements RealtimeDictationClient {
  readonly connectionState = "ready";
  constructor(
    readonly callbacks: RealtimeCaptionClientCallbacks,
    private readonly order: string[],
  ) {}

  async connect(mode: RealtimeCaptionMode): Promise<CaptionSessionReadyEvent> {
    this.order.push("connect");
    return {
      type: "session.ready",
      protocol_version: 1,
      session_id: "caption-session",
      mode,
      input_audio: {
        encoding: "pcm_s16le",
        sample_rate_hz: 16_000,
        channels: 1,
      },
      limits: { max_seconds: 60 },
    };
  }

  disconnect(): void {}

  async finishInput(): Promise<CaptionCompletedEvent> {
    this.order.push("input.end");
    const completed: CaptionCompletedEvent = {
      type: "session.completed",
      text: "I want a pizza",
      reason: "client_stop",
    };
    this.callbacks.onCompleted?.(completed);
    return completed;
  }

  sendAudio(): void {
    this.order.push("audio");
  }
}

function Harness({
  capture,
  createClient,
  onChange,
  onValue,
}: {
  capture: RealtimeDictationCaptureAdapter;
  createClient: (
    callbacks: RealtimeCaptionClientCallbacks,
  ) => RealtimeDictationClient;
  onChange: (value: string) => void;
  onValue: (value: RealtimeDictationViewModel) => void;
}) {
  onValue(
    useRealtimeDictationViewModel({
      capture,
      createClient,
      feature: "dictation",
      maxChars: 1_000,
      onChange,
      sessionKey: "lookup-session",
      value: "Please explain",
    }),
  );
  return null;
}

describe("useRealtimeDictationViewModel", () => {
  it("uses AI permissions feedback when the server rejects dictation consent", async () => {
    const capture: RealtimeDictationCaptureAdapter = {
      available: true,
      start: vi.fn(async () => undefined),
      stop: async () => undefined,
    };
    const socket: RealtimeCaptionSocket = {
      readyState: 1,
      onclose: null,
      onerror: null,
      onmessage: null,
      onopen: null,
      close: () => undefined,
      send: () => {
        socket.onmessage?.({
          data: JSON.stringify({
            type: "error",
            code: "ai.consent.required",
            message: "raw service detail",
          }),
        });
      },
    };
    const createClient = (callbacks: RealtimeCaptionClientCallbacks) =>
      new ProviderNeutralRealtimeCaptionClient(callbacks, {
        resolveUrl: async () => "ws://fixture.invalid",
        createWebSocket: () => {
          queueMicrotask(() => socket.onopen?.());
          return socket;
        },
      });
    let viewModel!: RealtimeDictationViewModel;
    const onChange = vi.fn();
    const runtime = await createI18nRuntime({ locale: "en-US" });
    await act(async () => {
      root = create(
        <I18nProvider runtime={runtime}>
          <Harness
            capture={capture}
            createClient={createClient}
            onChange={onChange}
            onValue={(value) => (viewModel = value)}
          />
        </I18nProvider>,
      );
    });

    await act(() => viewModel.actions.start());

    expect(viewModel.data.error).toBe("Enable in Settings → AI permissions.");
    expect(capture.start).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("retains an admitted stream during capture startup but rejects a captured restart after expiry", async () => {
    const order: string[] = [];
    let finish!: () => void;
    const capture: RealtimeDictationCaptureAdapter = {
      available: true,
      start: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      stop: async () => undefined,
    };
    const createClient = vi.fn(
      (callbacks: RealtimeCaptionClientCallbacks) =>
        new FakeCaptionClient(callbacks, order),
    );
    let view!: RealtimeDictationViewModel;
    await act(async () => {
      root = create(
        <Harness
          capture={capture}
          createClient={createClient}
          onChange={vi.fn()}
          onValue={(next) => {
            view = next;
          }}
        />,
      );
    });
    const start = view.actions.start;
    let pending!: Promise<void>;
    await act(async () => {
      pending = start();
    });
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 300_001);
    await act(async () => {
      await ensureClientCapabilities();
      finish();
      await pending;
    });
    expect(view.data.phase).toBe("listening");
    await act(() => view.actions.stop());
    await act(() => start());
    expect(view.data.available).toBe(false);
    expect(createClient).toHaveBeenCalledOnce();
  });

  it("discards late audio and transcript callbacks but finishes submitted input on cancel", async () => {
    const order: string[] = [];
    const onChange = vi.fn();
    let view!: RealtimeDictationViewModel;
    let audio!: (buffer: ArrayBuffer) => void;
    const capture: RealtimeDictationCaptureAdapter = {
      available: true,
      start: async (sink) => {
        audio = sink;
      },
      stop: async ({ flush }) => {
        order.push(flush ? "flush" : "discard");
      },
    };
    await act(async () => {
      root = create(
        <Harness
          capture={capture}
          onChange={onChange}
          createClient={(callbacks) => new FakeCaptionClient(callbacks, order)}
          onValue={(value) => (view = value)}
        />,
      );
    });
    await act(() => view.actions.start());
    order.length = 0;
    await act(async () => {
      audio(new ArrayBuffer(2));
      view.actions.cancel();
      audio(new ArrayBuffer(2));
    });
    expect(order).toEqual(["audio", "discard", "input.end"]);
    expect(onChange).not.toHaveBeenCalled();
    expect(view.data.phase).toBe("idle");
  });

  it("replaces revised hypotheses and flushes captured audio before input.end", async () => {
    const order: string[] = [];
    let audioSink: ((audio: ArrayBuffer) => void) | null = null;
    let client!: FakeCaptionClient;
    let viewModel!: RealtimeDictationViewModel;
    const onChange = vi.fn();
    const capture: RealtimeDictationCaptureAdapter = {
      available: true,
      prepare: vi.fn(async () => {
        order.push("permission.prepare");
      }),
      start: vi.fn(async (sink) => {
        order.push("capture.start");
        audioSink = sink;
      }),
      stop: vi.fn(async ({ flush }) => {
        order.push(flush ? "capture.flush" : "capture.discard");
        if (flush) audioSink?.(new ArrayBuffer(2));
      }),
    };
    const createClient = (callbacks: RealtimeCaptionClientCallbacks) => {
      client = new FakeCaptionClient(callbacks, order);
      return client;
    };

    await act(async () => {
      root = create(
        <Harness
          capture={capture}
          createClient={createClient}
          onChange={onChange}
          onValue={(value) => (viewModel = value)}
        />,
      );
    });
    expect(viewModel.data.available).toBe(true);
    order.length = 0;

    await act(async () => {
      await viewModel.actions.start();
    });
    expect(viewModel.data.phase).toBe("listening");
    expect(order.slice(0, 3)).toEqual([
      "permission.prepare",
      "connect",
      "capture.start",
    ]);

    act(() => {
      client.callbacks.onPartial?.({
        type: "transcript.partial",
        segment_id: 1,
        revision: 1,
        text: "I want pizza",
      });
      client.callbacks.onPartial?.({
        type: "transcript.partial",
        segment_id: 1,
        revision: 2,
        text: "I want a pizza",
      });
    });
    expect(onChange).toHaveBeenLastCalledWith("Please explain I want a pizza");

    await act(async () => {
      await viewModel.actions.stop();
    });
    expect(order.slice(-4)).toEqual([
      "capture.flush",
      "audio",
      "input.end",
      "capture.discard",
    ]);
    expect(viewModel.data.phase).toBe("idle");
  });
});
