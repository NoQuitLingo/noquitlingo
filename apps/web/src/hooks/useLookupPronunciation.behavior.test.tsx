import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onlineManager } from "@tanstack/react-query";
import { useLookupPronunciation } from "./useLookupPronunciation";

const server = vi.hoisted(() => ({ play: vi.fn(), stop: vi.fn() }));
const client = vi.hoisted(() => ({
  play: vi.fn(),
  stop: vi.fn(),
  unlock: vi.fn(),
}));
vi.mock("../utils/ttsAudio", () => ({
  TtsPlaybackSession: class {
    play = server.play;
    stop = server.stop;
  },
}));
vi.mock("../services/NanoSpeechService", () => ({
  webNanoPreparation: {
    getStatus: () => "ready",
    subscribe: () => () => undefined,
    retry: vi.fn().mockResolvedValue(true),
  },
  NanoPlaybackSession: class {
    play = client.play;
    stop = client.stop;
    unlock = client.unlock;
  },
}));
vi.mock("../utils/actionFailureReporting", () => ({
  reportWebActionFailure: vi.fn(),
}));
const options = { text: " take care ", enabled: true, scopeKey: "scene-a" };
beforeEach(() => {
  vi.clearAllMocks();
  server.play.mockResolvedValue({ audio: { onended: null, onerror: null } });
  client.play.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("lookup pronunciation", () => {
  it("checks connectivity on each attempt, not for installed Nano", async () => {
    const online = vi.spyOn(onlineManager, "isOnline").mockReturnValue(false);
    const remote = renderHook(() =>
      useLookupPronunciation({ ...options, source: "server" }),
    );
    await act(async () => remote.result.current.play());
    expect(server.play).not.toHaveBeenCalled();
    expect(remote.result.current.failureDescriptor?.id).toBe(
      "errors:connection.message",
    );
    const local = renderHook(() => useLookupPronunciation(options));
    await act(async () => local.result.current.play());
    expect(client.play).toHaveBeenCalledOnce();
    online.mockReturnValue(true);
    await act(async () => remote.result.current.play());
    expect(server.play).toHaveBeenCalledOnce();
  });
  it.each(["default", "edge", "deepgram", "worker"] as const)(
    "requests server provider %s without Nano",
    async (serverProvider) => {
      const onStarted = vi.fn();
      const { result } = renderHook(() =>
        useLookupPronunciation({
          ...options,
          source: "server",
          serverProvider,
          onStarted,
        }),
      );
      await act(async () => result.current.play());
      expect(server.play).toHaveBeenCalledWith(
        "take care",
        undefined,
        serverProvider === "default"
          ? { language: "en" }
          : { provider: serverProvider, language: "en" },
      );
      expect(client.play).not.toHaveBeenCalled();
      expect(onStarted).toHaveBeenCalledWith("take care", "explicit");
      const handle = await server.play.mock.results[0].value;
      act(() => handle.audio.onended(new Event("ended")));
      expect(result.current.isPlaying).toBe(false);
    },
  );
  it("retires a pending server request when the synced source changes and ignores its late result", async () => {
    let release!: (value: unknown) => void;
    server.play.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const onStarted = vi.fn();
    const { result, rerender } = renderHook(
      (props) => useLookupPronunciation({ ...options, ...props, onStarted }),
      { initialProps: { source: "server" as "client" | "server" } },
    );
    await act(async () => result.current.play());
    rerender({ source: "client" });
    expect(server.stop).toHaveBeenCalled();
    await act(async () => release({ audio: { onended: null, onerror: null } }));
    expect(onStarted).not.toHaveBeenCalled();
    expect(result.current.isPlaying).toBe(false);
    await act(async () => result.current.play());
    expect(client.play).toHaveBeenCalledTimes(1);
  });
  it("keeps a failed server choice explicit rather than falling back to Nano", async () => {
    server.play.mockRejectedValueOnce(new Error("unavailable"));
    const { result } = renderHook(() =>
      useLookupPronunciation({ ...options, source: "server" }),
    );
    await act(async () => result.current.play());
    expect(result.current.failed).toBe(true);
    expect(client.play).not.toHaveBeenCalled();
  });
  it("keeps automatic quota denial quiet, explains explicit denial and allows a new attempt", async () => {
    const denied = Object.assign(new Error("AI unavailable"), {
      code: "usage.quota_exhausted",
      status: 429,
    });
    server.play.mockRejectedValueOnce(denied).mockRejectedValueOnce(denied);
    const { result } = renderHook(() =>
      useLookupPronunciation({ ...options, source: "server" }),
    );
    await act(async () => result.current.play("auto"));
    expect(result.current.failed).toBe(false);
    expect(result.current.failureDescriptor).toBeNull();
    await act(async () => result.current.play("auto"));
    expect(server.play).toHaveBeenCalledTimes(1);
    await act(async () => result.current.play());
    expect(result.current.failed).toBe(true);
    expect(result.current.failureDescriptor).toEqual({
      id: "errors:usage.quotaExhausted",
    });
    await act(async () => result.current.play());
    expect(result.current.isPlaying).toBe(true);
    expect(result.current.failureDescriptor).toBeNull();
  });
  it("speaks the whole phrase with Nano and observes start and completion", async () => {
    const onStarted = vi.fn();
    const { result } = renderHook(() =>
      useLookupPronunciation({ ...options, onStarted }),
    );
    await act(async () => result.current.play());
    expect(client.play).toHaveBeenCalledWith(
      "take care",
      "eleanor",
      expect.any(Function),
    );
    expect(result.current.isPlaying).toBe(true);
    expect(onStarted).toHaveBeenCalledWith("take care", "explicit");
    act(() => client.play.mock.calls[0][2]());
    expect(result.current.isPlaying).toBe(false);
  });
  it("cancels replay and scene replacement without accepting obsolete callbacks", async () => {
    const { result, rerender, unmount } = renderHook(
      (props) => useLookupPronunciation(props),
      { initialProps: options },
    );
    await act(async () => result.current.play());
    const staleEnd = client.play.mock.calls[0][2];
    await act(async () => result.current.play());
    act(() => staleEnd());
    expect(result.current.failed).toBe(false);
    expect(result.current.isPlaying).toBe(true);
    expect(client.stop).toHaveBeenCalledTimes(1);
    rerender({ ...options, scopeKey: "scene-b" });
    expect(result.current.isPlaying).toBe(false);
    expect(client.stop).toHaveBeenCalledTimes(2);
    await act(async () => result.current.play());
    unmount();
    expect(client.stop).toHaveBeenCalledTimes(3);
  });
  it("does not let an obsolete inspector cancel a newer inspector", async () => {
    const first = renderHook(() => useLookupPronunciation(options));
    await act(async () => first.result.current.play());
    const second = renderHook(() =>
      useLookupPronunciation({ ...options, text: "hello" }),
    );
    await act(async () => second.result.current.play());
    expect(client.stop).toHaveBeenCalledTimes(1);
    first.unmount();
    expect(client.stop).toHaveBeenCalledTimes(1);
    second.unmount();
    expect(client.stop).toHaveBeenCalledTimes(2);
  });
  it("reports local speech failure without attempting a server fallback", async () => {
    client.play.mockRejectedValueOnce(new Error("unavailable"));
    const { result } = renderHook(() => useLookupPronunciation(options));
    await act(async () => result.current.play());
    expect(result.current.failed).toBe(true);
    expect(result.current.isPlaying).toBe(false);
    expect(server.play).not.toHaveBeenCalled();
  });
  it("respects automatic pronunciation admission and distinguishes its trigger", async () => {
    const onStarted = vi.fn();
    const { result, rerender } = renderHook(
      (props) =>
        useLookupPronunciation({ ...props, autoPronounce: true, onStarted }),
      { initialProps: { ...options, enabled: false } },
    );
    expect(client.play).not.toHaveBeenCalled();
    rerender(options);
    await act(async () => undefined);
    expect(onStarted).toHaveBeenCalledWith("take care", "auto");
    client.play.mockRejectedValueOnce(new Error("unavailable"));
    await act(async () => result.current.play("auto"));
    expect(result.current.failed).toBe(false);
  });
});
