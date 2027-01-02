import React from "react";
import { File } from "expo-file-system";
import { ingestPodcastRecords } from "@noquitlingo/shared/local-data";
import { message } from "@noquitlingo/i18n";
import { act, renderHook } from "@testing-library/react-native/pure";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@noquitlingo/shared/client-cache";
import { useUnifiedPlayerContent } from "./useUnifiedPlayerContent";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../../test/localDataFixture";
import {
  registerAudioContent,
  rememberActiveAudio,
} from "../../../../../packages/shared/src/localData/features/audio";

let business: MobileLocalFixture;
let storage: ReturnType<typeof createMemoryCacheStorage>;
let removeAudioPreparation: (() => void) | undefined;

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  statusRequest: vi.fn(),
  playback: vi.fn(),
  downloadEpisode: vi.fn(),
  audiobookPlayback: vi.fn(),
  rssBook: vi.fn(),
  rssTrackPlayback: vi.fn(),
  audiobookDownloads: vi.fn(),
  transcribe: vi.fn(),
  choices: vi.fn(),
  selectTranscript: vi.fn(),
  cache: null as unknown as ClientReadCache,
  downloads: {} as Record<string, unknown>,
}));
vi.mock("@noquitlingo/api", async (original) => ({
  ...(await original<typeof import("@noquitlingo/api")>()),
  authFetch: (path: string, init: RequestInit) =>
    path === "/api/podcast/transcription-jobs/batch" ||
    path.includes("/transcription?")
      ? mocks.statusRequest(path, init)
      : mocks.request(path, init),
  audiobookApi: {
    ...(await original<typeof import("@noquitlingo/api")>()).audiobookApi,
    getMediaAccess: mocks.audiobookPlayback,
    getBookDetails: mocks.rssBook,
    getTrackMediaAccess: mocks.rssTrackPlayback,
    transcribe: mocks.transcribe,
    listTranscriptChoices: mocks.choices,
    selectTranscript: mocks.selectTranscript,
  },
  podcastApi: {
    ...(await original<typeof import("@noquitlingo/api")>()).podcastApi,
    getEpisode: mocks.playback,
  },
}));
vi.mock("../../services/AudiobookDownloadService", () => ({
  audiobookDownloadService: { list: mocks.audiobookDownloads },
  subscribeMobileAudiobookDownloads: () => () => {},
}));
vi.mock("../../services/AudiobookProgressService", () => ({
  audiobookProgressService: { load: async () => null },
}));
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mocks.cache,
}));
vi.mock("../../services/DownloadService", () => ({
  downloadService: { downloadEpisode: mocks.downloadEpisode },
}));
vi.mock("@noquitlingo/store", async (original) => {
  const getState = () => ({ downloads: mocks.downloads, activeDownloads: {} });
  return {
    ...(await original<typeof import("@noquitlingo/store")>()),
    useDownloadStore: Object.assign(
      (selector: (state: object) => unknown) => selector(getState()),
      { getState },
    ),
  };
});
vi.mock("@noquitlingo/i18n/react", () => ({
  useI18n: () => ({ locale: "en-US" }),
}));
let renderer:
  | { unmount: () => void; rerender: (props: { track?: number }) => void }
  | undefined;
let client: QueryClient;
let model: ReturnType<typeof useUnifiedPlayerContent>;
let sourceType: string;
let downloadScope: string | null;
const bundle = {
  id: "podcast:7",
  source_type: "podcast",
  title: "Saved transcript",
  audio_url: "https://media.test/audio?token=secret",
  metadata: {
    position_seconds: 99,
    transcript_revision: "legacy",
    local_content_revision: "a".repeat(64),
  },
  blocks: [
    {
      type: "audio_segment",
      text: "Listen.",
      start_time: 1,
      end_time: 4,
      timed_spans: [
        { text_start: 0, text_end: 6, start_ms: 1100, end_ms: 1800 },
      ],
    },
  ],
};
function retainedCore(value: {
  id: string;
  metadata: { local_content_revision: string; [key: string]: unknown };
  [key: string]: unknown;
}) {
  const revision = value.metadata.local_content_revision;
  return Response.json(value, {
    headers: {
      "Cache-Control": "private, max-age=0",
      "X-NoQuitLingo-Local-Retention": "v1",
      "X-NoQuitLingo-Content-Key": `player-core/${encodeURIComponent(value.id)}/v1`,
      "X-NoQuitLingo-Content-Revision": revision,
      ETag: `"${revision}"`,
    },
  });
}
async function flush() {
  await act(async () => {
    for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(1);
  });
}
async function mount(track?: number, contentId = "7") {
  renderer = renderHook(
    ({ track }: { track?: number }) => {
      model = useUnifiedPlayerContent({
        sourceType,
        contentId,
        subtitleOffsetSeconds: 0.5,
        podcastScopeKey: downloadScope,
        audiobookTrackIndex: track,
      });
      return model;
    },
    {
      initialProps: { track },
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  await flush();
}
function audiobookBundle(track: number, text = `Chapter ${track}.`) {
  return {
    ...bundle,
    id: `audiobook:7:${track}`,
    source_type: "audiobook",
    title: `Chapter ${track}`,
    metadata: { subtitle_revision: "a".repeat(64), track_index: track },
    blocks: [{ type: "audio_segment", text, start_time: 1, end_time: 4 }],
  };
}
function setupAudiobook() {
  sourceType = "audiobook";
  mocks.request.mockImplementation(async (path: string) =>
    Response.json(
      audiobookBundle(
        Number(new URL(path, "https://api.test").searchParams.get("track")),
      ),
    ),
  );
  mocks.statusRequest.mockImplementation(async () =>
    Response.json({ subtitle_revision: "a".repeat(64), job: null }),
  );
  mocks.audiobookPlayback.mockImplementation(
    async (_bookId: string, track: number) => ({
      audio_url: `https://media.test/chapter-${track}?playback_token=signed`,
    }),
  );
  mocks.transcribe.mockResolvedValue({ status: "queued" });
}
async function seed() {
  const remove = registerAudioContent(
    business.runtime,
    mocks.cache,
    mocks.request,
  );
  await rememberActiveAudio(mocks.cache, {
    sourceType: "podcast",
    contentId: "7",
    locale: "en-US",
  });
  business.runtime.setAvailable(true);
  await vi.advanceTimersByTimeAsync(260);
  const context = await business.runtime.context();
  expect((await context.checkpoint("audio:active"))?.coverage).toBe("complete");
  remove();
  mocks.cache.dispose();
  mocks.cache = new ClientReadCache(storage);
  mocks.cache.setScope(createCacheScope("https://backend-a.test", "account-a"));
  await business.reopen(mocks.cache);
}
async function prepareMissingAudio(savedTarget: string | null = "7") {
  mocks.request.mockImplementation(
    async () => new Response(null, { status: 400 }),
  );
  mocks.statusRequest.mockImplementation(
    async (_path: string, init: RequestInit) =>
      Response.json({
        jobs: {},
        transcripts: Object.fromEntries(
          (JSON.parse(String(init.body)).episode_ids as number[]).map((id) => [
            id,
            { revision: "missing", available: false },
          ]),
        ),
      }),
  );
  removeAudioPreparation = registerAudioContent(
    business.runtime,
    mocks.cache,
    (path, init) =>
      path === "/api/podcast/transcription-jobs/batch"
        ? mocks.statusRequest(path, init)
        : mocks.request(path, init),
  );
  if (savedTarget)
    await rememberActiveAudio(mocks.cache, {
      sourceType: "podcast",
      contentId: savedTarget,
      locale: "en-US",
    });
  business.runtime.setAvailable(true);
  await act(async () => vi.advanceTimersByTimeAsync(300));
  if (savedTarget)
    expect(
      await (await business.runtime.context()).checkpoint("audio:active"),
    ).toMatchObject({ cursor: { transcript: "missing" }, coverage: "partial" });
  mocks.request.mockClear();
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  vi.resetAllMocks();
  vi.spyOn(File.prototype, "exists", "get").mockReturnValue(true);
  storage = createMemoryCacheStorage();
  mocks.cache = new ClientReadCache(storage);
  mocks.cache.setScope(createCacheScope("https://backend-a.test", "account-a"));
  business = await createMobileLocalFixture(mocks.cache);
  mocks.request.mockImplementation(async () => retainedCore(bundle));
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
  mocks.audiobookDownloads.mockResolvedValue([]);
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
  removeAudioPreparation?.();
  removeAudioPreparation = undefined;
  business.dispose();
  mocks.cache.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
describe("mobile player durable content and live playback", () => {
  it.each([0, 600])(
    "issues one core request per Retry with active preparation and a %sms missing response",
    async (responseDelay) => {
      await prepareMissingAudio();
      await mount();
      expect(model.error).toBeTruthy();
      expect(mocks.request).toHaveBeenCalledTimes(1);
      mocks.request.mockImplementation(async () => {
        if (responseDelay)
          await new Promise((resolve) => setTimeout(resolve, responseDelay));
        return new Response(null, { status: 400 });
      });
      let retry!: Promise<void>;
      await act(async () => {
        retry = model.retry();
      });
      await act(async () => vi.advanceTimersByTimeAsync(responseDelay + 350));
      await act(async () => retry);
      await flush();
      expect(model.error).toBeTruthy();
      expect(mocks.request.mock.calls.map(([path]) => path)).toEqual([
        "/api/content/player/podcast/7?core=true",
        "/api/content/player/podcast/7?core=true",
      ]);
      expect(
        await (await business.runtime.context()).checkpoint("audio:active"),
      ).toMatchObject({
        cursor: { transcript: "missing" },
        coverage: "partial",
      });
      await act(async () => vi.advanceTimersByTimeAsync(75_001));
      expect(mocks.request).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["8", null])(
    "binds Retry to the current episode with saved target %s",
    async (savedTarget) => {
      await prepareMissingAudio(savedTarget);
      await mount();
      await act(async () => model.retry());
      await act(async () => vi.advanceTimersByTimeAsync(350));
      expect(mocks.request.mock.calls.map(([path]) => path)).toEqual([
        "/api/content/player/podcast/7?core=true",
        "/api/content/player/podcast/7?core=true",
      ]);
      const context = await business.runtime.context();
      expect(
        (
          await context.query({
            collection: "open-targets",
            ids: ["audio:active"],
            limit: 1,
          })
        ).records[0]?.value,
      ).toEqual({ sourceType: "podcast", contentId: "7", trackIndex: 0 });
      expect(await context.checkpoint("audio:active")).toMatchObject({
        cursor: { transcript: "missing" },
        coverage: "partial",
      });
    },
  );

  it("reuses one successful Retry for the player and preparation after subtitle publication", async () => {
    await prepareMissingAudio();
    await mount();
    mocks.request.mockImplementation(async () => retainedCore(bundle));
    mocks.statusRequest.mockImplementation(async () =>
      Response.json({
        jobs: {},
        transcripts: { 7: { revision: "legacy", available: true } },
      }),
    );
    await act(async () => model.retry());
    await act(async () => vi.advanceTimersByTimeAsync(350));
    await flush();
    expect(model.error).toBeNull();
    expect(model.segments[0].text).toBe("Listen.");
    expect(model.segments[0].timedSpans).toEqual(bundle.blocks[0].timed_spans);
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(
      await (await business.runtime.context()).checkpoint("audio:active"),
    ).toMatchObject({ cursor: null, coverage: "complete" });
  });

  it("selects subtitles in the actual Intensive owner without refreshing playback or progress, and retains healthy content on failure", async () => {
    setupAudiobook();
    const before = "a".repeat(64),
      after = "b".repeat(64);
    let revision = before;
    let source = "recording-a";
    let failRefresh = false;
    mocks.request.mockImplementation(async () => {
      if (failRefresh) throw new Error("private provider/path");
      return Response.json({
        ...audiobookBundle(
          2,
          revision === before ? "Original" : "Selected text",
        ),
        metadata: {
          track_id: "stable-track",
          track_index: 2,
          managed: true,
          source_revision: source,
          subtitle_revision: revision,
        },
      });
    });
    mocks.statusRequest.mockImplementation(async () =>
      Response.json({ subtitle_revision: revision, job: null }),
    );
    const selected = {
      publication_id: "choice",
      transcript_revision: after,
      language: "und",
      segment_count: 1,
      created_at: "2026-09-10T00:00:00Z",
    };
    mocks.choices.mockResolvedValue({
      book_id: "7",
      track_id: "stable-track",
      source_revision: source,
      selected_publication_id: null,
      default_publication_id: "imported",
      items: [selected],
      next_cursor: null,
    });
    mocks.selectTranscript.mockImplementation(async () => {
      revision = after;
      return {
        book_id: "7",
        track_id: "stable-track",
        source_revision: source,
        selected,
      };
    });
    await mount(2);
    const audioUrl = model.playbackUrl;
    const audioSession = model.playbackSessionKey;
    expect(model.transcriptChoices.data.available).toBe(true);
    expect(mocks.choices).not.toHaveBeenCalled();
    await act(async () => model.transcriptChoices.actions.open());
    await act(async () => model.transcriptChoices.actions.choose("choice"));
    await flush();
    expect(model.segments[0].text).toBe("Selected text");
    expect(model.playbackUrl).toBe(audioUrl);
    expect(model.playbackSessionKey).toBe(audioSession);
    expect(mocks.audiobookPlayback).toHaveBeenCalledTimes(1);
    expect(mocks.transcribe).not.toHaveBeenCalled();
    expect(
      mocks.selectTranscript.mock.calls[0][2].expected_publication_id,
    ).toBeNull();
    expect(model.transcriptChoices.data.open).toBe(false);

    await act(async () => model.transcriptChoices.actions.open());
    failRefresh = true;
    await act(async () => model.transcriptChoices.actions.choose("choice"));
    await flush();
    expect(model.transcriptChoices.data.error).toBe("refresh");
    expect(model.segments[0].text).toBe("Selected text");
    expect(model.playbackUrl).toBe(audioUrl);
    expect(model.playbackSessionKey).toBe(audioSession);
    expect(model.error).toBeNull();
    expect(mocks.audiobookPlayback).toHaveBeenCalledTimes(1);

    failRefresh = false;
    source = "recording-b";
    await act(async () => model.retry());
    await flush();
    expect(mocks.audiobookPlayback).toHaveBeenCalledTimes(2);
    expect(model.playbackSessionKey).not.toBe(audioSession);
  });

  it("does not fall back to track zero or start HTTP audio in intensive listening", async () => {
    sourceType = "audiobook";
    const bookId = "rss-fixture";
    const trackId = "unsupported-track";
    mocks.rssBook.mockResolvedValue({
      id: bookId,
      title: "RSS",
      chapters: [
        { track_index: 2, track_id: trackId, availability: "available" },
      ],
    });
    mocks.statusRequest.mockResolvedValue(
      Response.json({ track_id: trackId, status: "missing", segments: [] }),
    );
    mocks.rssTrackPlayback.mockResolvedValue({
      audio_url: "http://publisher.test/chapter.mp3",
    });
    await mount(2, bookId);
    expect(model).toMatchObject({
      insecureAudio: true,
      playbackUrl: null,
      playbackAccessPending: false,
      loading: false,
      audiobookTrackId: trackId,
    });
    expect(model.restrictionError).toBeTruthy();
  });

  it.each(["missing", "unavailable", "different revision"])(
    "plays the exact retained RSS chapter when the remote transcript is %s",
    async (status) => {
      sourceType = "audiobook";
      const bookId = "rss-fixture";
      const trackId = "retained-track";
      const storageRef = "file:///retained-chapter.mp3";
      const sourceRevision = "a".repeat(64);
      const mediaRevision = "b".repeat(64);
      mocks.audiobookDownloads.mockResolvedValue([
        {
          parentId: bookId,
          resourceId: trackId,
          chapterIndex: 2,
          parentTitle: "Retained book",
          title: "Saved chapter",
          storageRef,
          durationSeconds: 163,
          sourceRevision,
          mediaRevision,
        },
      ]);
      if (status === "unavailable") {
        mocks.rssBook.mockRejectedValue(new Error("No connection"));
        mocks.request.mockRejectedValue(new Error("No connection"));
      } else {
        mocks.rssBook.mockResolvedValue({
          id: bookId,
          chapters: [
            { track_index: 2, track_id: trackId, availability: "available" },
          ],
        });
        mocks.statusRequest.mockResolvedValue(
          Response.json(
            status === "missing"
              ? { track_id: trackId, status: "missing", segments: [] }
              : {
                  track_id: trackId,
                  status: "ready",
                  source_revision: "c".repeat(64),
                  transcript_revision: "d".repeat(64),
                  segments: [
                    {
                      start_time: 1,
                      end_time: 2,
                      text: "Different recording.",
                    },
                  ],
                },
          ),
        );
      }
      await mount(2, bookId);
      expect(model).toMatchObject({
        title: "Saved chapter",
        audiobookTrackId: trackId,
        audiobookMediaRevision: mediaRevision,
        transcriptionStatus: "missing",
        playbackUrl: storageRef,
        segments: [],
        loading: false,
        error: null,
      });
      expect(mocks.rssTrackPlayback).not.toHaveBeenCalled();
    },
  );

  it("uses the selected nonzero chapter for core, live transcription, playback and ASR", async () => {
    setupAudiobook();
    await mount(2);
    expect(model.segments[0].text).toBe("Chapter 2.");
    expect(model.playbackUrl).toBe(
      "https://media.test/chapter-2?playback_token=signed",
    );
    expect(mocks.request).toHaveBeenCalledWith(
      "/api/content/player/audiobook/7?track=2&core=true",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(mocks.statusRequest).toHaveBeenCalledWith(
      "/api/content/audiobook/7/transcription?track=2",
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        cache: "no-store",
      }),
    );
    expect(mocks.audiobookPlayback).toHaveBeenCalledWith("7", 2, {
      signal: expect.any(AbortSignal),
    });
    await act(async () => {
      await model.transcribeCurrentAudiobook();
    });
    await flush();
    expect(mocks.transcribe).toHaveBeenCalledWith("7", 2, true);
    expect(
      mocks.statusRequest.mock.calls.every(([path]) =>
        path.endsWith("?track=2"),
      ),
    ).toBe(true);
    expect(model.refreshError).toBeNull();
  });

  it("withdraws old chapter data on selection and rejects late previous-chapter core and status", async () => {
    setupAudiobook();
    await mount(2);
    expect(model.segments[0].text).toBe("Chapter 2.");
    let finishCore!: (response: Response) => void;
    let finishStatus!: (response: Response) => void;
    mocks.request.mockImplementation((path: string) =>
      new URL(path, "https://backend-a.test").searchParams.get("track") === "3"
        ? new Promise<Response>((resolve) => {
            finishCore = resolve;
          })
        : Promise.resolve(Response.json(audiobookBundle(4))),
    );
    mocks.statusRequest.mockImplementation((path: string) =>
      path.endsWith("?track=3")
        ? new Promise<Response>((resolve) => {
            finishStatus = resolve;
          })
        : Promise.resolve(
            Response.json({ subtitle_revision: "a".repeat(64), job: null }),
          ),
    );
    renderer!.rerender({ track: 3 });
    await flush();
    expect(finishCore).toBeTypeOf("function");
    expect(finishStatus).toBeTypeOf("function");
    expect(model.title).toBeUndefined();
    expect(model.segments).toEqual([]);
    expect(model.playbackUrl).toBeNull();

    renderer!.rerender({ track: 4 });
    await flush();
    expect(model.title).toBe("Chapter 4");
    expect(model.segments[0].text).toBe("Chapter 4.");
    expect(model.playbackUrl).toBe(
      "https://media.test/chapter-4?playback_token=signed",
    );
    const coreRequests = mocks.request.mock.calls.length;
    await act(async () => {
      finishCore(Response.json(audiobookBundle(3, "Late chapter 3.")));
      finishStatus(
        Response.json({
          subtitle_revision: "b".repeat(64),
          job: { id: "old-job", status: "running" },
        }),
      );
    });
    await flush();
    expect(model.title).toBe("Chapter 4");
    expect(model.segments[0].text).toBe("Chapter 4.");
    expect(model.transcriptionStatus).toBeUndefined();
    expect(model.playbackUrl).toBe(
      "https://media.test/chapter-4?playback_token=signed",
    );
    expect(mocks.request).toHaveBeenCalledTimes(coreRequests);
    await act(async () => {
      await model.transcribeCurrentAudiobook();
    });
    expect(mocks.transcribe).toHaveBeenCalledWith("7", 4, true);
  });

  it("does not change Podcast requests or identity when an audiobook track option changes", async () => {
    await mount(2);
    const keys = client
      .getQueryCache()
      .getAll()
      .map((query) => query.queryKey);
    renderer!.rerender({ track: 4 });
    await flush();
    expect(
      client
        .getQueryCache()
        .getAll()
        .map((query) => query.queryKey),
    ).toEqual(keys);
    expect(model.segments[0].text).toBe("Listen.");
    expect(model.playbackUrl).toBe(bundle.audio_url);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(mocks.request).toHaveBeenCalledWith(
      "/api/content/player/podcast/7?core=true",
      expect.anything(),
    );
    expect(mocks.statusRequest).toHaveBeenCalledTimes(1);
    expect(mocks.statusRequest).toHaveBeenCalledWith(
      "/api/podcast/transcription-jobs/batch",
      expect.objectContaining({ body: JSON.stringify({ episode_ids: [7] }) }),
    );
    expect(mocks.playback).toHaveBeenCalledTimes(1);
  });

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
        retainedCore({
          ...bundle,
          metadata: {
            transcript_revision: "b".repeat(64),
            local_content_revision: "b".repeat(64),
          },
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
  it("plays a saved publisher while the separate download waits for current media", async () => {
    await seed();
    const saved = "https://media.test/episode-7.mp3";
    await ingestPodcastRecords(await business.runtime.context(), [
      {
        episode: {
          id: 7,
          title: "Episode",
          audio_url: saved,
          guid: "episode-7",
          position_seconds: 12,
          position_updated_at_ms: 1234,
          is_finished: true,
        },
        feed: { id: 3, title: "Channel" },
      },
    ]);
    let release!: (episode: { id: number; audio_url: string }) => void;
    mocks.playback.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    await mount();
    expect(model.playbackUrl).toBe(saved);
    expect(model.podcastResume).toMatchObject({
      position_seconds: 12,
      is_finished: true,
    });
    expect(mocks.downloadEpisode).not.toHaveBeenCalled();
    await act(async () => release({ id: 7, audio_url: bundle.audio_url }));
    await flush();
    expect(mocks.downloadEpisode).toHaveBeenCalledWith(
      expect.objectContaining({ audio_url: bundle.audio_url }),
      false,
      "download-a",
    );
    expect(model.playbackUrl).toBe(saved);
  });

  it("shows the restored transcript while live playback access is still pending", async () => {
    await seed();
    let release!: (value: { id: number; audio_url: string }) => void;
    mocks.playback.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await mount();

    expect(model.segments[0].text).toBe("Listen.");
    expect(model.loading).toBe(false);
    expect(model.playbackUrl).toBeNull();
    expect(model.playbackAccessPending).toBe(true);

    await act(async () => release({ id: 7, audio_url: bundle.audio_url }));
    await flush();
    expect(model.playbackUrl).toBe(bundle.audio_url);
    expect(model.playbackAccessPending).toBe(false);
  });

  it("saves a ready lesson once without replacing the stream when its file arrives", async () => {
    await mount();
    const session = model.playbackSessionKey;
    expect(model.playbackUrl).toBe(bundle.audio_url);
    expect(mocks.downloadEpisode).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 7,
        audio_url: bundle.audio_url,
        transcript_status: "completed",
      }),
      false,
      "download-a",
    );
    mocks.downloads = {
      owned: {
        scopeId: "download-a",
        episode: { id: 7 },
        localPath: "file:///owned/7.mp3",
        downloadedAt: 1,
      },
    };
    await act(async () => renderer!.rerender({}));
    expect(model.downloadedPodcastAudioPath).toBe("file:///owned/7.mp3");
    expect(model.playbackUrl).toBe(bundle.audio_url);
    expect(model.playbackSessionKey).toBe(session);
    expect(mocks.downloadEpisode).toHaveBeenCalledOnce();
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
    expect(mocks.downloadEpisode).not.toHaveBeenCalled();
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
  it("starts a new player session when a download is replaced at the same URI", async () => {
    const download = {
      scopeId: "download-a",
      episode: { id: 7 },
      localPath: "file:///owned/7.mp3",
      downloadedAt: 1,
    };
    mocks.downloads = { owned: download };
    await mount();
    const originalSession = model.playbackSessionKey;
    expect(model.playbackUrl).toBe(download.localPath);

    mocks.downloads = { owned: { ...download, downloadedAt: 2 } };
    await act(async () => renderer!.rerender({}));
    expect(model.playbackUrl).toBe(download.localPath);
    expect(model.playbackSessionKey).not.toBe(originalSession);
  });

  it("re-resolves media when the owned file has disappeared", async () => {
    vi.spyOn(File.prototype, "exists", "get").mockReturnValue(false);
    mocks.downloads = {
      owned: {
        scopeId: "download-a",
        episode: { id: 7, audio_url: "https://old.test/expired" },
        localPath: "file:///gone/7.mp3",
      },
    };
    await mount();
    expect(model.downloadedPodcastAudioPath).toBeNull();
    expect(model.playbackUrl).toBe(bundle.audio_url);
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
    await act(async () =>
      mocks.cache.setScope(
        createCacheScope("https://backend-b.test", "account-a"),
      ),
    );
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
