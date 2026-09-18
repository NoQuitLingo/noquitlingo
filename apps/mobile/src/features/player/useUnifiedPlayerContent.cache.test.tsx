import React from "react";
import { message } from "@lumoralingo/i18n";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  playerCoreResource,
} from "@lumoralingo/shared/client-cache";
import { useUnifiedPlayerContent } from "./useUnifiedPlayerContent";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  statusRequest: vi.fn(),
  playback: vi.fn(),
  audiobookPlayback: vi.fn(),
  cache: null as unknown as ClientReadCache,
  downloads: {} as Record<string, unknown>,
}));
vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  authFetch: (path: string, init: RequestInit) =>
    path === "/api/podcast/transcription-jobs/batch"
      ? mocks.statusRequest(path, init)
      : mocks.request(path, init),
  audiobookApi: { getMediaAccess: mocks.audiobookPlayback },
  podcastApi: { getEpisode: mocks.playback },
}));
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mocks.cache,
}));
vi.mock("@lumoralingo/store", () => ({
  useDownloadStore: (selector: (state: object) => unknown) =>
    selector({ downloads: mocks.downloads }),
}));
vi.mock("@lumoralingo/i18n/react", () => ({
  useI18n: () => ({ locale: "en-US" }),
}));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let renderer: ReactTestRenderer | undefined;
let client: QueryClient;
let model: ReturnType<typeof useUnifiedPlayerContent>;
let sourceType: string;
let downloadScope: string | null;
const bundle = {
  id: "podcast:7",
  source_type: "podcast",
  title: "Saved transcript",
  audio_url: "https://media.test/audio?token=secret",
  metadata: { position_seconds: 99, transcript_revision: "legacy" },
  blocks: [
    { type: "audio_segment", text: "Listen.", start_time: 1, end_time: 4 },
  ],
};
async function flush() {
  await act(async () => {
    for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(1);
  });
}
async function mount() {
  function View() {
    model = useUnifiedPlayerContent({
      sourceType,
      contentId: "7",
      subtitleOffsetSeconds: 0.5,
      podcastScopeKey: downloadScope,
    });
    return <>{model.title ?? "empty"}</>;
  }
  await act(async () => {
    renderer = create(
      <QueryClientProvider client={client}>
        <View />
      </QueryClientProvider>,
    );
  });
  await flush();
}
async function seed() {
  await mocks.cache.read(
    playerCoreResource(mocks.request, {
      sourceType: "podcast",
      contentId: "7",
      locale: "en-US",
    }),
  );
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  vi.resetAllMocks();
  mocks.cache = new ClientReadCache(createMemoryCacheStorage());
  mocks.cache.setScope("backend-a/account-a");
  mocks.request.mockImplementation(async () => Response.json(bundle));
  mocks.statusRequest.mockImplementation(async () =>
    Response.json({
      jobs: {},
      transcripts: { 7: { revision: "legacy", available: true } },
    }),
  );
  mocks.playback.mockResolvedValue({ id: 7, audio_url: bundle.audio_url });
  mocks.audiobookPlayback.mockResolvedValue({
    audio_url: "/api/content/audiobook/7/audio?track=0&playback_token=signed",
    expires_in: 43_200,
  });
  mocks.downloads = {};
  sourceType = "podcast";
  downloadScope = "download-a";
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  client.clear();
  mocks.cache.dispose();
  vi.useRealTimers();
});
describe("mobile player durable content and live playback", () => {
  it("refreshes a changed published revision after restart while retaining the saved subtitles and audio", async () => {
    await seed();
    let finish!: (value: Response) => void;
    mocks.request.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    mocks.statusRequest.mockImplementation(async () =>
      Response.json({
        jobs: {},
        transcripts: { 7: { revision: "b".repeat(64), available: true } },
      }),
    );
    await mount();
    expect(model.segments[0].text).toBe("Listen.");
    expect(model.playbackUrl).toBe(bundle.audio_url);
    expect(mocks.request).toHaveBeenCalledTimes(2);
    await act(async () =>
      finish(
        Response.json({
          ...bundle,
          metadata: { transcript_revision: "b".repeat(64) },
          blocks: [
            {
              type: "audio_segment",
              text: "Published while away.",
              start_time: 1,
              end_time: 4,
            },
          ],
        }),
      ),
    );
    await flush();
    expect(model.segments[0].text).toBe("Published while away.");
    expect(model.playbackUrl).toBe(bundle.audio_url);
    expect(mocks.playback).toHaveBeenCalledTimes(1);
  });
  it("restores fresh subtitles without re-fetching the large bundle, but resolves signed media live", async () => {
    await seed();
    await mount();
    expect(model.title).toBe("Saved transcript");
    expect(model.segments[0].text).toBe("Listen.");
    expect(model.adjustedSegments[0]).toMatchObject({
      startTime: 1.5,
      endTime: 4.5,
    });
    expect(model.playbackUrl).toBe(bundle.audio_url);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(mocks.playback).toHaveBeenCalledTimes(1);
  });
  it("shows downloaded audio and subtitles before a hung stale-validation request", async () => {
    await seed();
    await vi.advanceTimersByTimeAsync(3_600_001);
    mocks.request.mockReturnValue(new Promise(() => undefined));
    mocks.downloads = {
      owned: {
        scopeId: "download-a",
        episode: { id: 7 },
        localPath: "file:///owned/7.mp3",
      },
    };
    await mount();
    expect(model.loading).toBe(false);
    expect(model.title).toBe("Saved transcript");
    expect(model.playbackUrl).toBe("file:///owned/7.mp3");
    expect(mocks.playback).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_001);
    });
    await flush();
    expect(model.error).toBeNull();
    expect(model.refreshError).toEqual(
      message("player:errors.refreshContentMessage"),
    );
    expect(model.segments).toHaveLength(1);
  });
  it("does not use another account's explicit download", async () => {
    mocks.downloads = {
      foreign: {
        scopeId: "download-b",
        episode: { id: 7 },
        localPath: "file:///foreign/7.mp3",
      },
    };
    await mount();
    expect(model.downloadedPodcastAudioPath).toBeNull();
    expect(model.playbackUrl).toBe(bundle.audio_url);
  });
  it("keeps subtitles on a transient playback failure with a retryable warning", async () => {
    await seed();
    mocks.playback.mockRejectedValue(new Error("private provider detail"));
    await mount();
    expect(model.title).toBe("Saved transcript");
    expect(model.error).toBeNull();
    expect(model.refreshError).toEqual(
      message("player:errors.audioUnavailableMessage"),
    );
    expect(model.playbackUrl).toBeNull();
    mocks.playback.mockResolvedValue({ id: 7, audio_url: bundle.audio_url });
    await act(async () => {
      await model.retry();
    });
    await flush();
    expect(model.playbackUrl).toBe(bundle.audio_url);
    expect(model.refreshError).toBeNull();
  });
  it("retries subtitle updates without refreshing healthy playback", async () => {
    await seed();
    mocks.statusRequest.mockImplementation(
      async () => new Response(null, { status: 503 }),
    );
    await mount();
    expect(model.refreshError).toEqual(
      message("player:errors.refreshContentMessage"),
    );
    expect(model.playbackUrl).toBe(bundle.audio_url);
    expect(model.segments[0].text).toBe("Listen.");
    mocks.statusRequest.mockImplementation(async () =>
      Response.json({
        jobs: {},
        transcripts: { 7: { revision: "legacy", available: true } },
      }),
    );
    await act(async () => {
      await model.retry();
    });
    await flush();
    expect(model.refreshError).toBeNull();
    expect(model.playbackUrl).toBe(bundle.audio_url);
    expect(mocks.playback).toHaveBeenCalledTimes(1);
  });
  it("a live playback denial retires a fresh transcript without an automatic request loop", async () => {
    await seed();
    mocks.playback.mockRejectedValue(
      Object.assign(new Error("Forbidden"), { status: 403 }),
    );
    await mount();
    expect(model.title).toBeUndefined();
    expect(model.playbackUrl).toBeNull();
    expect(model.error).toBeTruthy();
    await flush();
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(mocks.playback).toHaveBeenCalledTimes(1);
  });
  it("also isolates audiobook content by actual backend/account scope", async () => {
    sourceType = "audiobook";
    mocks.request.mockImplementation(async () =>
      Response.json({
        ...bundle,
        id: "audiobook:7:0",
        source_type: "audiobook",
        audio_url: "/api/content/audiobook/7/audio?track=0",
      }),
    );
    await mount();
    expect(model.title).toBe("Saved transcript");
    expect(model.playbackUrl).toContain("playback_token=signed");
    expect(mocks.audiobookPlayback).toHaveBeenCalledWith("7", 0, {
      signal: expect.any(AbortSignal),
    });
    mocks.request.mockReturnValue(new Promise(() => undefined));
    await act(async () => mocks.cache.setScope("backend-b/account-a"));
    await flush();
    expect(model.title).toBeUndefined();
    expect(model.playbackUrl).toBeNull();
    expect(model.segments).toEqual([]);
  });
  it("waits for a bound download scope before podcast loading starts", async () => {
    downloadScope = null;
    await mount();
    expect(model.loading).toBe(true);
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.playback).not.toHaveBeenCalled();
    expect(model.playbackUrl).toBeNull();
  });
});
