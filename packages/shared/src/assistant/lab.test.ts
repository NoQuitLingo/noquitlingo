import { afterEach, expect, it, vi } from "vitest";
import * as api from "@noquitlingo/api";
import {
  canUseLiveAssistant,
  createAssistantSession,
  labCallControls,
} from "./lab";
import type { MediaPort } from "./controller";
import type { Outcome } from "./domain";
import { AssistantLesson } from "./lesson";
import {
  liveAssistantFeature,
  type AssistantModel,
} from "./useLiveAssistantModels";

const remote = "https://learning.example";
function session(
  mode: "lab" | "product" = "lab",
  origin = "http://localhost",
  cameraAvailable = true,
  media: Partial<MediaPort> = {},
) {
  vi.spyOn(api.authService, "getBaseUrl").mockReturnValue(origin);
  vi.spyOn(api.authService, "getSessionScope").mockReturnValue("profile");
  return createAssistantSession({
    mode,
    platform: "web",
    origin,
    currentOrigin: () => origin,
    getToken: vi.fn(),
    cameraAvailable,
    lesson: new AssistantLesson("web", () => "en-US"),
    liveAudio: {
      prepare: vi.fn(),
      capture: vi.fn(),
      releaseCapture: vi.fn(),
      output: vi.fn(),
      beginPlaybackItem: vi.fn(),
      interruptPlayback: () => [],
      flush: vi.fn(),
      silence: vi.fn(),
      close: vi.fn(),
      ...media,
    },
    notice: vi.fn(),
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("rejects the entire offer instead of auto-selecting the remaining valid model", () => {
  const valid = { id: "gemini-4-live", provider: "gemini", name: "Gemini 4" };
  const second = {
    id: "gpt-live-1.1",
    provider: "openai_live",
    name: "GPT-Live 1.1",
  };
  const feature = (models: unknown) =>
    liveAssistantFeature({
      schema_version: 1,
      backend_version: null,
      features: {
        live_assistant: {
          state: "available",
          surface: "api",
          models: models as AssistantModel[],
        },
      },
    });
  expect(feature([])?.models).toEqual([]);
  const liveModels = [
    second,
    { ...second, id: "gpt-live-1.2", name: "GPT-Live 1.2" },
  ];
  expect(feature(liveModels)?.models).toEqual(liveModels);
  for (const bad of [
    null,
    valid,
    { ...second, provider: "constructor" },
    { ...second, provider: "openai" },
    { ...second, id: "unapproved" },
    { ...second, supports_text: "false" },
    { ...second, name: 1 },
    { ...second, name: " " },
  ]) {
    expect(feature([valid, bad])).toBeNull();
  }
  expect(feature({})).toBeNull();
});

it("only sends manual server checks to the advertised surface, without a model or socket", async () => {
  const post = vi
    .spyOn(api, "apiPost")
    .mockResolvedValue({ status: "denied", code: "not_available" });
  const controller = session();
  const action = {
    name: "find_highlight",
    query: "word",
    learning_language: "en",
  } as const;
  expect(await controller.runLocally(action)).toEqual({
    status: "denied",
    code: "not_admitted",
  });
  await controller.runLocally(action, "fixture");
  await controller.runLocally(action, "api");
  expect(post.mock.calls.map(([path]) => path)).toEqual([
    "/api/_fixture/assistant/v2/query",
    "/api/assistant/v2/query",
  ]);
});

it("requires a usable product offer and confines fixture targets to local servers", () => {
  const model = {
    id: "gemini-4-live",
    provider: "gemini",
    name: "Gemini",
  } as const;
  const baseUrl = vi.spyOn(api.authService, "getBaseUrl");
  const offered = (
    surface: "api" | "fixture",
    origin: string,
    models: AssistantModel[] = [model],
  ) => {
    baseUrl.mockReturnValue(origin);
    return canUseLiveAssistant(
      {
        schema_version: 1,
        backend_version: null,
        features: { live_assistant: { state: "available", surface, models } },
      },
      origin,
    );
  };

  expect(offered("api", remote)).toBe(true);
  expect(offered("api", remote, [])).toBe(false);
  expect(offered("fixture", remote)).toBe(false);
  expect(offered("fixture", "http://192.168.1.5:8000")).toBe(true);
  for (const origin of [
    "http://learning.example",
    "https://user@learning.example",
    remote + "/path",
    remote + "?redirect=1",
  ]) {
    expect(offered("api", origin)).toBe(false);
  }
});

it("does not retrieve credentials for a remote Lab, a remote fixture or a retired account", async () => {
  const token = vi
    .spyOn(api.authService, "getStoredAccessTokenProjection")
    .mockResolvedValue(null);
  const target = {
    modelId: "gemini-4-live",
    provider: "gemini",
    surface: "api",
  } as const;
  await session("lab", remote).start(target);
  await session("product", remote).start({ ...target, surface: "fixture" });
  const product = session("product", remote);
  vi.mocked(api.authService.getSessionScope).mockReturnValue("other-profile");
  await product.start(target);
  expect(token).not.toHaveBeenCalled();
});

it.each(["credentials", "open"] as const)(
  "cancels a new call when the offer expires during %s",
  async (phase) => {
    const controller = session("product", remote);
    let offered = true;
    vi.spyOn(
      api.authService,
      "getStoredAccessTokenProjection",
    ).mockImplementation(async () => {
      if (phase === "credentials") offered = false;
      return { accessToken: "test", expiresAt: Date.now() + 180_000 };
    });
    const send = vi.fn();
    const sockets: { onopen: () => void }[] = [];
    vi.stubGlobal(
      "WebSocket",
      class {
        send = send;
        close = vi.fn();
        onopen!: () => void;
        constructor() {
          sockets.push(this);
        }
      },
    );
    await controller.start({
      surface: "api",
      modelId: "gemini-4-live",
      provider: "gemini",
      canStart: () => offered,
    });
    expect(sockets).toHaveLength(phase === "open" ? 1 : 0);
    offered = false;
    sockets[0]?.onopen();
    expect(send).not.toHaveBeenCalled();
  },
);

function mockSockets() {
  vi.useFakeTimers();
  const sockets: Socket[] = [];
  class Socket extends EventTarget {
    readyState = 1;
    send = vi.fn();
    close = vi.fn();
    onopen!: () => void;
    onmessage!: (event: { data: string | ArrayBuffer }) => void;
    onclose!: (event: { code: number; reason: string }) => void;
    constructor(
      readonly url: string,
      readonly protocols: string[],
    ) {
      super();
      sockets.push(this);
    }
    open() {
      this.onopen();
      return JSON.parse(this.send.mock.calls[0][0]);
    }
    sent(type: string) {
      return this.send.mock.calls
        .map(([value]) => JSON.parse(value))
        .filter((msg) => msg.type === type);
    }
    receive(message: Record<string, unknown>) {
      const { session_id, generation } = this.sent("session.start")[0];
      this.onmessage({
        data: JSON.stringify({
          protocol_version: 2,
          session_id,
          generation,
          event_id: "server",
          ...message,
        }),
      });
    }
    disconnect(code: number, reason = "") {
      this.readyState = 3;
      this.dispatchEvent(new Event("close"));
      this.onclose({ code, reason });
    }
  }
  vi.stubGlobal("WebSocket", Socket);
  vi.spyOn(
    api.authService,
    "getStoredAccessTokenProjection",
  ).mockImplementation(async () => ({
    accessToken: "test",
    expiresAt: Date.now() + 180_000,
  }));
  vi.spyOn(api.authService, "refreshAccessToken").mockResolvedValue(true);
  return sockets;
}

it.each(["api", "fixture"] as const)(
  "pins the %s surface, model, provider grant and camera negotiation through reattachment",
  async (surface) => {
    const sockets = mockSockets();
    const renew = vi
      .spyOn(api.liveAssistantApi, "renewLabAccess")
      .mockResolvedValue(180_000);
    const onUnavailable = vi.fn();
    const fixture = surface === "fixture";
    const controller = fixture
      ? session("lab", "http://localhost", false)
      : session("product", remote);
    await controller.start({
      surface,
      modelId: "gpt-realtime-2.1-mini",
      provider: "openai",
      onUnavailable,
    });
    const first = sockets[0];
    expect(first.url).toBe(
      fixture
        ? "ws://localhost/_fixture/assistant/v2/live"
        : "wss://learning.example/api/assistant/v2/ws",
    );
    expect(first.protocols).toEqual(
      fixture
        ? [
            "noquitlingo-assistant-lab-v2",
            "noquitlingo-assistant-v2",
            "bearer.test",
          ]
        : ["noquitlingo-assistant-v2", "bearer.test"],
    );
    const start = first.open();
    expect(start).toMatchObject({
      type: "session.start",
      model_id: "gpt-realtime-2.1-mini",
      provider: "openai",
      permission: "allow_openai_realtime_for_session",
      resume: false,
    });
    expect(start.camera_version).toBe(fixture ? undefined : 2);
    first.receive({
      type: "session.ready",
      profile: {
        conversation_mode: "turn_based",
        tool_mode: "native",
        playback_mode: "tracked_items",
        supports_camera: true,
        supports_recovery: true,
      },
      reconcile: [],
      camera: { max_edge: 640, max_bytes: 98304, min_interval_ms: 1000 },
    });
    expect(controller.get().state).toBe("ready");
    expect(labCallControls(controller.get()).input.supportsText).toBe(true);
    expect(controller.sendText("Hello")).toBe(true);
    expect(!!controller.get().cameraLimits).toBe(!fixture);
    expect(controller.get().camera).toBeNull();
    controller.cameraOn();
    expect(first.sent("camera.start")).toHaveLength(0);
    if (fixture) {
      expect(controller.get().camera).toBeNull();
    } else {
      // Only the preview callback after explicit Share and device permission grants input.
      controller.get().camera!.attach(vi.fn());
      expect(first.sent("camera.start")).toContainEqual(
        expect.objectContaining({
          type: "camera.start",
          permission: "share_camera_with_openai_realtime_for_session",
        }),
      );
      controller.cameraOff();
    }
    await vi.advanceTimersByTimeAsync(90_000);
    expect(renew).toHaveBeenCalledTimes(fixture ? 1 : 0);
    first.disconnect(1006);
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets[1].url).toBe(first.url);
    expect(sockets[1].open()).toEqual({
      ...start,
      resume: true,
      event_id: expect.any(String),
    });
    sockets[1].disconnect(4404, "provider_unavailable");
    expect(onUnavailable).toHaveBeenCalledOnce();
    expect(controller.get().state).toBe("idle");
    expect(sockets).toHaveLength(2);
  },
);

const duplexReady = {
  type: "session.ready",
  profile: {
    conversation_mode: "full_duplex",
    tool_mode: "native",
    playback_mode: "continuous",
    supports_text: false,
    camera_mode: "continuous",
    supports_camera: true,
    supports_recovery: false,
  },
  reconcile: [],
  camera: { max_edge: 640, max_bytes: 98304, min_interval_ms: 1000 },
};

async function duplexSession() {
  const sockets = mockSockets();
  const output = vi.fn();
  const controller = session("product", remote, true, { output });
  await controller.start({
    surface: "api",
    modelId: "gemini-live-duplex-1",
    provider: "gemini",
    withMicrophone: true,
  });
  const first = sockets[0];
  const start = first.open();
  first.receive(duplexReady);
  await vi.advanceTimersByTimeAsync(0);
  return { controller, first, sockets, start, output };
}

it("keeps overlapping Duplex captions and reconciles a pending native tool without replaying it or reopening the mic", async () => {
  const pending = Promise.withResolvers<Outcome>();
  const execute = vi
    .spyOn(AssistantLesson.prototype, "executeTool")
    .mockReturnValue(pending.promise);
  const { controller, first, sockets, start, output } = await duplexSession();
  expect(start).toMatchObject({
    model_id: "gemini-live-duplex-1",
    provider: "gemini",
    permission: "allow_google_live_for_session",
    resume: false,
  });
  expect(controller.get().mic).toBe(true);
  expect(labCallControls(controller.get()).input).toMatchObject({
    supportsText: false,
    canInterrupt: false,
    mute: { muted: false },
  });
  expect(controller.sendText("don't send")).toBe(false);
  expect(first.sent("input.text")).toHaveLength(0);
  const pcm = new ArrayBuffer(16);
  first.onmessage({ data: pcm });
  expect(output).toHaveBeenCalledWith(pcm, true);
  controller.toggleOutputMute();
  first.onmessage({ data: pcm });
  expect(output).toHaveBeenCalledOnce();
  const caption = {
    type: "transcript.delta",
    role: "assistant",
    utterance_id: "one",
  };
  first.receive({ ...caption, text: "Looking" });
  first.receive({ ...caption, role: "user", text: "When?" });
  first.receive({
    type: "tool.call",
    call_id: "clock",
    turn_id: "request",
    tool_version: 1,
    deadline_ms: Date.now() + 10000,
    action: { name: "device_context" },
  });
  await vi.advanceTimersByTimeAsync(0);
  first.disconnect(1006);
  await vi.advanceTimersByTimeAsync(0);
  const resumed = sockets[1];
  expect(resumed.open()).toEqual({
    ...start,
    resume: true,
    event_id: expect.any(String),
  });
  resumed.receive({ ...duplexReady, reconcile: ["clock"] });
  const result: Outcome = {
    status: "succeeded",
    data: {
      name: "device_context",
      platform: "web",
      timezone: "UTC",
      language: "en-US",
      local_time: "12:00",
    },
  };
  pending.resolve(result);
  await vi.advanceTimersByTimeAsync(0);
  resumed.receive({ ...caption, text: " now." });
  expect(execute).toHaveBeenCalledOnce();
  expect(resumed.sent("tool.result")).toMatchObject([
    { call_id: "clock", result },
  ]);
  expect(controller.get()).toMatchObject({
    state: "ready",
    mic: false,
    outputMuted: true,
    textPending: false,
    timeline: [
      { kind: "message", role: "assistant", text: "Looking now." },
      { kind: "message", role: "user", text: "When?" },
      { kind: "tool", id: "clock", output: result },
    ],
  });
  controller.stop();
});

it("sends unchanged camera frames during silence only after sharing, at most once a second and one receipt at a time", async () => {
  const { controller, first, sockets } = await duplexSession();
  controller.micOff();
  expect(controller.get().camera).toBeNull();
  controller.cameraOn();
  await vi.advanceTimersByTimeAsync(1000);
  expect(first.sent("camera.start")).toHaveLength(0);
  const sample = vi.fn(async () => ({
    capturedAt: performance.now(),
    width: 640,
    height: 480,
    thumbnail: new Uint8Array(16 * 12 * 4),
    jpeg: () => "YWJj",
  }));
  controller.get().camera!.attach(sample, { startOnProviderEdge: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(first.sent("camera.start")).toMatchObject([
    { permission: "share_camera_with_google_for_session" },
  ]);
  const images = () => first.sent("input.image");
  first.receive({
    type: "camera.receipt",
    frame_id: images()[0].event_id,
    status: "accepted",
  });
  await vi.advanceTimersByTimeAsync(999);
  expect(images()).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(images()).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(2000);
  expect(sample).toHaveBeenCalledTimes(2);
  first.receive({
    type: "camera.receipt",
    frame_id: images()[1].event_id,
    status: "rate_limited",
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(images()).toHaveLength(3);
  first.disconnect(1006);
  await vi.advanceTimersByTimeAsync(0);
  sockets[1].open();
  sockets[1].receive(duplexReady);
  await vi.advanceTimersByTimeAsync(2000);
  expect(controller.get()).toMatchObject({
    state: "ready",
    camera: null,
    cameraSharing: false,
  });
  expect(sample).toHaveBeenCalledTimes(3);
  expect(sockets[1].sent("camera.start")).toHaveLength(0);
  const group = controller.get().timeline[0];
  expect(
    group.kind === "camera" && group.frames.every((frame) => !frame.preview),
  ).toBe(true);
  controller.stop();
});
