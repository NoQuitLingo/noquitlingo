// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClientReadQueryClient } from "@lumoralingo/shared";
import {
  ClientReadCache,
  CLIENT_CACHE_LIMITS,
  createMemoryCacheStorage,
  playerCoreResource,
} from "@lumoralingo/shared/client-cache";

import { usePodcastLiveCaptions } from "./usePodcastLiveCaptions";

import { authService } from "@lumoralingo/api";
import {
  bindClientPolicyAdmission,
  ensureClientCapabilities,
  refreshClientCapabilities,
} from "@lumoralingo/shared/client-policy";

let unbind: (() => void) | undefined;
vi.mock("../../hooks/useAiPermissions", () => ({
  useAiFeaturePermission: (_feature: string, active: boolean) => ({
    allowed: active,
    canUse: () => active && liveCaptionMocks.permission,
    request: liveCaptionMocks.confirm,
  }),
}));
const liveCaptionMocks = vi.hoisted(() => ({
  permission: true,
  confirm: vi.fn(async () => true),
  storage: null as unknown as ReturnType<typeof createMemoryCacheStorage>,
  cache: null as unknown as ClientReadCache,
  queries: null as unknown as ReturnType<typeof createClientReadQueryClient>,
  statusRequest: vi.fn(),
  request: vi.fn(),
  getContentPlayerBundle: vi.fn(),
  controllerConstructed: vi.fn(),
  controllerDispose: vi.fn(async () => undefined),
}));

vi.mock("../../api/auth", () => ({
  authFetch: (path: string, init: RequestInit) =>
    path === "/api/podcast/transcription-jobs/batch"
      ? liveCaptionMocks.statusRequest(path, init)
      : liveCaptionMocks.request(path, init),
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => liveCaptionMocks.cache,
  getWebClientReadQueryClient: () => liveCaptionMocks.queries.client,
}));

vi.mock("../../api/contentPlayer", () => ({
  getContentPlayerBundle: liveCaptionMocks.getContentPlayerBundle,
}));

vi.mock("./PodcastRealtimeCaptionController", () => ({
  PodcastRealtimeCaptionController: class {
    constructor(options: unknown) {
      liveCaptionMocks.controllerConstructed(options);
    }

    start = vi.fn(async () => undefined);
    stop = vi.fn(async () => undefined);
    dispose = liveCaptionMocks.controllerDispose;
    pause = vi.fn();
    resume = vi.fn();
  },
}));

describe("usePodcastLiveCaptions", () => {
  beforeEach(() => {
    liveCaptionMocks.permission = true;
    liveCaptionMocks.storage = createMemoryCacheStorage();
    liveCaptionMocks.cache = new ClientReadCache(liveCaptionMocks.storage, {
      now: () => Date.now(),
    });
    liveCaptionMocks.cache.setScope("backend-a/account-a");
    liveCaptionMocks.queries = createClientReadQueryClient(
      liveCaptionMocks.cache,
    );
    liveCaptionMocks.statusRequest.mockReset();
    liveCaptionMocks.statusRequest.mockImplementation(async () =>
      Response.json({
        jobs: {},
        transcripts: { 1: { revision: "legacy", available: true } },
      }),
    );
    liveCaptionMocks.request.mockReset();
    liveCaptionMocks.request.mockImplementation(
      async (_path: string, options: RequestInit) =>
        Response.json(
          await liveCaptionMocks.getContentPlayerBundle(
            "podcast",
            "1",
            undefined,
            options,
          ),
        ),
    );
    liveCaptionMocks.getContentPlayerBundle.mockReset();
    liveCaptionMocks.controllerConstructed.mockReset();
    liveCaptionMocks.controllerDispose.mockReset();
    liveCaptionMocks.controllerDispose.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    unbind?.();
    unbind = undefined;
    authService.setSessionScope(null);
    liveCaptionMocks.queries.dispose();
    liveCaptionMocks.cache.dispose();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const bundle = (text: string) => ({
    id: "podcast:1",
    source_type: "podcast",
    title: "Episode",
    metadata: { transcript_revision: "legacy" },
    blocks: [{ type: "audio_segment", text, start_time: 0, end_time: 5 }],
  });

  it.each(["permission", "offer", "pending start"])(
    "honors %s withdrawal without stopping active audio on expiry",
    async (withdrawal) => {
      const streaming = {
        state: "available",
        mode: "streaming",
        max_seconds: 60,
      };
      vi.useFakeTimers();
      authService.setSessionScope(liveCaptionMocks.cache.getScope());
      const response = (features: object) =>
        Response.json({
          schema_version: 1,
          backend_version: null,
          features,
        });
      const read = vi
        .spyOn(authService, "authFetch")
        .mockResolvedValueOnce(response({ captions: streaming }))
        .mockRejectedValue(new TypeError("offline"));
      unbind = bindClientPolicyAdmission(liveCaptionMocks.cache);
      await ensureClientCapabilities();
      const audioRef = {
        current: { currentTime: 1, paused: false } as HTMLAudioElement,
      };
      const { result } = renderHook(() =>
        usePodcastLiveCaptions({ audioRef, addToast: vi.fn() }),
      );
      await act(async () => {
        await result.current.actions.prepareForEpisode(1);
        result.current.actions.setAudioSource("cache", "blob:downloaded-audio");
      });
      if (withdrawal === "pending start") {
        liveCaptionMocks.confirm.mockImplementationOnce(async () => {
          read
            .mockResolvedValueOnce(response({}))
            .mockResolvedValueOnce(response({ captions: streaming }));
          await refreshClientCapabilities();
          await refreshClientCapabilities();
          return true;
        });
        await act(() => result.current.actions.start());
        expect(liveCaptionMocks.controllerConstructed).not.toHaveBeenCalled();
        expect(result.current.data.liveCaptions.status).toBe("idle");
        return;
      }
      await act(() => result.current.actions.start());
      expect(result.current.data.liveCaptions.source).toBe("realtime");
      read.mockResolvedValueOnce(
        response({ captions: { state: "available" } }),
      );
      await act(async () => {
        await refreshClientCapabilities();
      });
      await act(() => vi.advanceTimersByTimeAsync(300_000));
      expect(liveCaptionMocks.controllerDispose).not.toHaveBeenCalled();
      expect(result.current.data.liveCaptions.isAvailable).toBe(true);
      expect(
        liveCaptionMocks.controllerConstructed.mock.calls[0][0].canUse(),
      ).toBe(true);
      if (withdrawal === "permission") {
        act(() => {
          liveCaptionMocks.permission = false;
          liveCaptionMocks.queries.client.setQueryData(["consent"], false);
          liveCaptionMocks.permission = true;
          liveCaptionMocks.queries.client.setQueryData(["consent"], true);
        });
        expect(liveCaptionMocks.controllerDispose).toHaveBeenCalledOnce();
        return;
      }
      read.mockResolvedValueOnce(
        response({
          dictation: streaming,
          captions: { ...streaming, state: "locked" },
        }),
      );
      await act(async () => {
        await refreshClientCapabilities();
      });
      expect(liveCaptionMocks.controllerDispose).toHaveBeenCalledOnce();
      expect(result.current.data.liveCaptions).toMatchObject({
        isAvailable: false,
        requiresDownload: false,
        source: null,
      });
      await act(() => result.current.actions.start());
      expect(liveCaptionMocks.controllerConstructed).toHaveBeenCalledOnce();
    },
  );

  it("expires displayed captions on schedule even when validation remains pending", async () => {
    vi.useFakeTimers();
    const savedAt = Date.now();
    liveCaptionMocks.getContentPlayerBundle.mockResolvedValue(
      bundle("Expiring caption"),
    );
    await liveCaptionMocks.cache.read(
      playerCoreResource(liveCaptionMocks.request, {
        sourceType: "podcast",
        contentId: "1",
        locale: "en-US",
      }),
    );
    vi.setSystemTime(
      savedAt + CLIENT_CACHE_LIMITS.domains["player-core"].displayMs - 100,
    );
    liveCaptionMocks.getContentPlayerBundle.mockImplementation(
      () => new Promise(() => {}),
    );
    const audioRef = {
      current: { currentTime: 1, paused: false } as HTMLAudioElement,
    };
    const { result } = renderHook(() =>
      usePodcastLiveCaptions({ audioRef, addToast: vi.fn() }),
    );
    await act(async () => {
      await result.current.actions.prepareForEpisode(1);
      result.current.actions.setAudioSource(
        "desktop-file",
        "lumoralingo-media://local-audio/episode-1.mp3",
      );
    });
    let pending!: Promise<void>;
    await act(async () => {
      pending = result.current.actions.start();
    });
    expect(result.current.data.liveCaptions.partialText).toBe(
      "Expiring caption",
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(101);
      await pending;
    });
    expect(result.current.data.liveCaptions).toMatchObject({
      source: null,
      partialText: "",
      isAvailable: true,
    });
    expect(liveCaptionMocks.controllerConstructed).not.toHaveBeenCalled();
  });

  it("restores captions before a hung refresh, updates in place, and clears on a same-ID account switch", async () => {
    liveCaptionMocks.getContentPlayerBundle.mockResolvedValue(
      bundle("Saved caption"),
    );
    await liveCaptionMocks.cache.read(
      playerCoreResource(liveCaptionMocks.request, {
        sourceType: "podcast",
        contentId: "1",
        locale: "en-US",
      }),
    );
    liveCaptionMocks.queries.dispose();
    liveCaptionMocks.cache.dispose();
    liveCaptionMocks.cache = new ClientReadCache(liveCaptionMocks.storage);
    liveCaptionMocks.queries = createClientReadQueryClient(
      liveCaptionMocks.cache,
    );
    liveCaptionMocks.cache.setScope("backend-a/account-a");
    let resolve!: (value: unknown) => void;
    liveCaptionMocks.getContentPlayerBundle.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const audioRef = {
      current: { currentTime: 1, paused: false } as HTMLAudioElement,
    };
    const { result } = renderHook(() =>
      usePodcastLiveCaptions({ audioRef, addToast: vi.fn() }),
    );
    await act(async () => {
      await result.current.actions.prepareForEpisode(1);
      result.current.actions.setAudioSource(
        "desktop-file",
        "lumoralingo-media://local-audio/episode-1.mp3",
      );
    });
    let pending!: Promise<void>;
    await act(async () => {
      pending = result.current.actions.start();
    });
    await waitFor(() =>
      expect(result.current.data.liveCaptions.partialText).toBe(
        "Saved caption",
      ),
    );
    expect(liveCaptionMocks.controllerConstructed).not.toHaveBeenCalled();
    await act(async () => {
      resolve(bundle("Updated caption"));
      await pending;
    });
    expect(result.current.data.liveCaptions.partialText).toBe(
      "Updated caption",
    );
    await act(async () =>
      liveCaptionMocks.cache.setScope("backend-b/account-a"),
    );
    expect(result.current.data.liveCaptions.partialText).toBe("");
    expect(result.current.data.liveCaptions.source).toBeNull();
  });

  it("refreshes active prepared captions on terminal invalidation and retains them on temporary failure", async () => {
    liveCaptionMocks.getContentPlayerBundle.mockResolvedValue(
      bundle("Saved caption"),
    );
    const audioRef = {
      current: { currentTime: 1, paused: false } as HTMLAudioElement,
    };
    const { result } = renderHook(() =>
      usePodcastLiveCaptions({ audioRef, addToast: vi.fn() }),
    );
    await act(async () => {
      await result.current.actions.prepareForEpisode(1);
      result.current.actions.setAudioSource(
        "desktop-file",
        "lumoralingo-media://local-audio/episode-1.mp3",
      );
      await result.current.actions.start();
    });
    let resolve!: (value: unknown) => void;
    liveCaptionMocks.getContentPlayerBundle.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await act(async () => liveCaptionMocks.cache.invalidate(["player-core"]));
    expect(result.current.data.liveCaptions.partialText).toBe("Saved caption");
    await waitFor(() =>
      expect(liveCaptionMocks.request).toHaveBeenCalledTimes(2),
    );
    await act(async () => resolve(bundle("Completed caption")));
    await waitFor(() =>
      expect(result.current.data.liveCaptions.partialText).toBe(
        "Completed caption",
      ),
    );
    liveCaptionMocks.getContentPlayerBundle.mockRejectedValueOnce(
      new Error("temporary"),
    );
    await act(async () => liveCaptionMocks.cache.invalidate(["player-core"]));
    await waitFor(() =>
      expect(liveCaptionMocks.request).toHaveBeenCalledTimes(3),
    );
    expect(result.current.data.liveCaptions.partialText).toBe(
      "Completed caption",
    );
    liveCaptionMocks.request.mockResolvedValueOnce(
      new Response(null, { status: 403 }),
    );
    await act(async () => liveCaptionMocks.cache.invalidate(["player-core"]));
    await waitFor(() =>
      expect(result.current.data.liveCaptions.source).toBeNull(),
    );
    expect(liveCaptionMocks.controllerConstructed).not.toHaveBeenCalled();
  });

  it("reacts to refresh completion without waiting for a media-clock update", async () => {
    // A paused media clock must not be the mechanism that refreshes hook inputs.
    const setInterval = window.setInterval.bind(window);
    vi.spyOn(window, "setInterval").mockImplementation(
      (handler, timeout, ...args) =>
        // jsdom returns browser IDs; Vitest's spy uses the Node overload.
        setInterval(
          timeout === 200 ? () => {} : handler,
          timeout,
          ...args,
        ) as unknown as ReturnType<typeof window.setInterval>,
    );
    const publishedRevision = "a".repeat(64);
    liveCaptionMocks.statusRequest.mockResolvedValue(
      Response.json({
        jobs: {},
        transcripts: { 1: { revision: publishedRevision, available: true } },
      }),
    );
    liveCaptionMocks.getContentPlayerBundle.mockResolvedValue(
      bundle("Saved caption"),
    );
    await liveCaptionMocks.cache.read(
      playerCoreResource(liveCaptionMocks.request, {
        sourceType: "podcast",
        contentId: "1",
        locale: "en-US",
      }),
    );
    let resolveValidation!: (value: unknown) => void;
    liveCaptionMocks.getContentPlayerBundle
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveValidation = resolve;
          }),
      )
      .mockResolvedValue({
        ...bundle("Published caption"),
        metadata: { transcript_revision: publishedRevision },
      });
    const refreshCatalog = vi.spyOn(liveCaptionMocks.cache, "refreshScope");
    const audioRef = {
      current: { currentTime: 1, paused: true } as HTMLAudioElement,
    };
    const { result } = renderHook(() =>
      usePodcastLiveCaptions({ audioRef, addToast: vi.fn() }),
    );
    await act(async () => {
      await result.current.actions.prepareForEpisode(1);
      result.current.actions.setAudioSource(
        "desktop-file",
        "lumoralingo-media://local-audio/episode-1.mp3",
      );
    });
    let starting!: Promise<void>;
    await act(async () => {
      starting = result.current.actions.start();
    });
    await waitFor(() => expect(refreshCatalog).toHaveBeenCalled());
    expect(result.current.data.liveCaptions.partialText).toBe("Saved caption");
    expect(liveCaptionMocks.request).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveValidation(bundle("Saved caption"));
      await starting;
    });
    await waitFor(() =>
      expect(result.current.data.liveCaptions.partialText).toBe(
        "Published caption",
      ),
    );
    expect(liveCaptionMocks.request).toHaveBeenCalledTimes(3);
    expect(liveCaptionMocks.controllerConstructed).not.toHaveBeenCalled();
  });

  it("discards a prepared-caption load after the active episode changes", async () => {
    let resolveBundle!: (value: unknown) => void;
    liveCaptionMocks.getContentPlayerBundle.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveBundle = resolve;
        }),
    );
    const audioRef = {
      current: {
        currentTime: 0,
        paused: false,
      } as HTMLAudioElement,
    };
    const addToast = vi.fn();
    const { result } = renderHook(() =>
      usePodcastLiveCaptions({
        audioRef,
        addToast,
      }),
    );

    await act(async () => {
      await result.current.actions.prepareForEpisode(1);
      result.current.actions.setAudioSource(
        "desktop-file",
        "lumoralingo-media://local-audio/episode-1.mp3",
      );
    });

    let firstStart!: Promise<void>;
    await act(async () => {
      firstStart = result.current.actions.start();
      await Promise.resolve();
    });
    const requestSignal =
      liveCaptionMocks.getContentPlayerBundle.mock.calls[0]?.at(3)
        ?.signal as AbortSignal;

    await act(async () => {
      await result.current.actions.prepareForEpisode(2);
    });
    expect(requestSignal.aborted).toBe(true);

    await act(async () => {
      resolveBundle({
        blocks: [
          {
            type: "audio_segment",
            text: "Stale caption",
            start_time: 0,
            end_time: 5,
          },
        ],
      });
      await firstStart;
    });

    expect(liveCaptionMocks.controllerConstructed).not.toHaveBeenCalled();
    expect(result.current.data.liveCaptions).toMatchObject({
      source: null,
      status: "idle",
      partialText: "",
    });
  });
});
