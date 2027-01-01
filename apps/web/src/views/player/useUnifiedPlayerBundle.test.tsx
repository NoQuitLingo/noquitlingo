// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createClientReadQueryClient,
  useAudioPlayer,
} from "@noquitlingo/shared";
import { audiobookApi, authService } from "@noquitlingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
  playerCoreResource,
} from "@noquitlingo/shared/client-cache";

const mocks = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  queries: null as unknown as ReturnType<typeof createClientReadQueryClient>,
  request: vi.fn(),
  statusRequest: vi.fn(),
  getContentPlayerBundle: vi.fn(),
  localBundle: vi.fn(),
  sharesActiveBackend: vi.fn(),
  getAudiobookProgress: vi.fn(),
  getLatestPosition: vi.fn(),
  getLocalPosition: vi.fn(),
  resolvePodcastAudioSource: vi.fn(),
  getEpisode: vi.fn(),
  getAudiobookMediaAccess: vi.fn(),
  listAudiobookDownloads: vi.fn(),
  getAudiobookOfflinePlaybackUrl: vi.fn(),
  getRssBookDetails: vi.fn(),
  getRssTrackTranscript: vi.fn(),
  getRssTrackMediaAccess: vi.fn(),
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => mocks.cache,
  getWebClientReadQueryClient: () => mocks.queries.client,
}));
vi.mock("../../api/auth", () => ({
  authFetch: (path: string, init: RequestInit) =>
    path === "/api/podcast/transcription-jobs/batch"
      ? mocks.statusRequest(path, init)
      : mocks.request(path, init),
}));
vi.mock("../../api/audiobook", () => ({
  getAudiobookProgress: mocks.getAudiobookProgress,
}));
vi.mock("../../api/contentPlayer", () => ({
  getContentPlayerBundle: mocks.getContentPlayerBundle,
}));
vi.mock("../../api/audiobookLocalContent", () => ({
  tryGetDesktopLocalAudiobookBundle: mocks.localBundle,
  desktopLocalAudiobookSharesActiveBackend: mocks.sharesActiveBackend,
}));
vi.mock("../../utils/audiobookDownloads", () => ({
  listAudiobookDownloads: mocks.listAudiobookDownloads,
  getAudiobookOfflinePlaybackUrl: mocks.getAudiobookOfflinePlaybackUrl,
  subscribeAudiobookDownloads: () => () => undefined,
}));
vi.mock("../../utils/localProgress", () => ({
  getLatestPosition: mocks.getLatestPosition,
  getLocalPosition: mocks.getLocalPosition,
}));
vi.mock("./podcastAudioSource", () => ({
  resolvePodcastAudioSource: mocks.resolvePodcastAudioSource,
}));
vi.mock("@noquitlingo/api", async (original) => {
  const actual = await original<typeof import("@noquitlingo/api")>();
  return {
    ...actual,
    audiobookApi: {
      ...actual.audiobookApi,
      getMediaAccess: mocks.getAudiobookMediaAccess,
      getBookDetails: mocks.getRssBookDetails,
      getTrackTranscript: mocks.getRssTrackTranscript,
      getTrackMediaAccess: mocks.getRssTrackMediaAccess,
    },
    podcastApi: { getEpisode: mocks.getEpisode },
  };
});
import {
  getDesktopExportedAudioRecord,
  setDesktopExportedAudioPath,
} from "../../utils/desktopAudioLibrary";
import { useUnifiedPlayerBundle } from "./useUnifiedPlayerBundle";
import { useUnifiedPlayerCore } from "./useUnifiedPlayerCore";
import {
  bindLocalDataRuntime,
  registerAudioContent,
  rememberActiveAudio,
} from "@noquitlingo/shared/local-data";
import { createLocalSqliteFixture } from "../../../../../packages/shared/src/localData/testing/sqliteFixture";

let disposePreparation: (() => void) | undefined;

const podcast = {
  id: "podcast:7",
  source_type: "podcast",
  title: "Ready transcript",
  audio_url: "https://example.test/audio?signature=secret",
  metadata: {
    episode_id: 7,
    position_seconds: 12,
    transcript_revision: "legacy",
  },
  blocks: [
    { type: "audio_segment", text: "Listen.", start_time: 0, end_time: 3 },
  ],
};
const book = {
  id: "audiobook:Book:3",
  source_type: "audiobook",
  title: "Local audiobook",
  audio_url: "http://127.0.0.1:8000/api/content/audiobook/Book/audio?track=3",
  metadata: { book_id: "Book", track_index: 3 },
  blocks: [],
};
const options = {
  sourceType: "podcast",
  contentId: "7",
  audiobookTrackIndex: 0,
};
const resource = () =>
  playerCoreResource(mocks.request, {
    sourceType: "podcast",
    contentId: "7",
    locale: "en-US",
  });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.cache = new ClientReadCache(createMemoryCacheStorage(), {
    now: () => Date.now(),
  });
  mocks.cache.setScope("backend-a/account-a");
  mocks.queries = createClientReadQueryClient(mocks.cache);
  mocks.request.mockImplementation(async () => Response.json(podcast));
  mocks.statusRequest.mockImplementation(async () =>
    Response.json({
      jobs: {},
      transcripts: { 7: { revision: "legacy", available: true } },
    }),
  );
  mocks.getLatestPosition.mockResolvedValue({
    position: 88,
    isFinished: false,
  });
  mocks.getLocalPosition.mockResolvedValue(null);
  mocks.getAudiobookProgress.mockResolvedValue({
    track_index: 3,
    position_seconds: 91,
  });
  mocks.localBundle.mockResolvedValue(null);
  mocks.sharesActiveBackend.mockResolvedValue(false);
  mocks.listAudiobookDownloads.mockResolvedValue([]);
  mocks.getAudiobookOfflinePlaybackUrl.mockResolvedValue(null);
  mocks.getEpisode.mockResolvedValue({ id: 7, audio_url: podcast.audio_url });
  mocks.getAudiobookMediaAccess.mockResolvedValue({
    audio_url: "/api/content/audiobook/Book/media?track=3&token=signed",
    expires_at: "2026-09-18T12:00:00Z",
  });
  mocks.resolvePodcastAudioSource.mockImplementation(
    async (_id: number, audioUrl: string) => ({ audioUrl, source: "remote" }),
  );
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  disposePreparation?.();
  disposePreparation = undefined;
  mocks.queries.dispose();
  mocks.cache.dispose();
  authService.setSessionScope(null);
  vi.restoreAllMocks();
});

describe("private Desktop podcast playback", () => {
  const owner = "backend-a/account-a";
  const file = {
    path: "D:/podcasts/7.mp3",
    sourceTitle: "Downloaded episode",
    size: 4096,
    mtimeMs: 1234,
  };
  const mediaUrl = "noquitlingo-media://local-audio/owned/7.mp3";
  const segment = {
    text: "Private speech.",
    start_time: 12.5,
    end_time: 14,
    timed_spans: [
      { text_start: 0, text_end: 7, start_ms: 12500, end_ms: 13100 },
    ],
  };
  const transcript = {
    text: segment.text,
    segments: [segment],
    durationMs: 42000,
    revision: "device-only",
    audioSha256: "a".repeat(64),
  };
  const read = vi.fn();
  beforeEach(async () => {
    authService.setSessionScope(owner);
    vi.spyOn(authService, "getVerifiedLocalSubject").mockResolvedValue(
      "account-a",
    );
    await setDesktopExportedAudioPath(7, file.path, file);
    read.mockResolvedValue({
      ...transcript,
      updatedAt: getDesktopExportedAudioRecord(7)!.updatedAt,
    });
    vi.stubGlobal("noQuitLingoDesktop", {
      podcastTranscription: { read },
      statPath: async () => ({ ...file, exists: true, isDirectory: false }),
      createLocalMediaUrl: async (path: string) =>
        path === file.path ? mediaUrl : null,
    });
    const actual = await vi.importActual<typeof import("./podcastAudioSource")>(
      "./podcastAudioSource",
    );
    mocks.resolvePodcastAudioSource.mockImplementation(
      actual.resolvePodcastAudioSource,
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("opens a cold download with word timings and local progress without models or a remote bundle", async () => {
    mocks.request.mockRejectedValue(new Error("offline"));
    mocks.getLatestPosition.mockReturnValue(new Promise(() => undefined));
    mocks.getLocalPosition.mockResolvedValue({ position: 13 });
    const { result } = renderHook(() => useUnifiedPlayerBundle(options));
    await waitFor(() =>
      expect(result.current.bundle?.metadata?.position_seconds).toBe(13),
    );
    expect(read).toHaveBeenCalledExactlyOnceWith(owner, 7);
    expect(result.current).toMatchObject({
      isPrivatePodcast: true,
      loading: false,
      error: null,
      audioUrl: mediaUrl,
      podcastAudioSource: "desktop-file",
      bundle: {
        title: file.sourceTitle,
        metadata: { episode_id: 7, duration_seconds: 42 },
        full_text: segment.text,
        blocks: [
          { ...segment, type: "audio_segment", sentences: [segment.text] },
        ],
      },
    });
    expect(
      result.current.bundle?.metadata?.transcript_revision,
    ).toBeUndefined();
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.statusRequest).not.toHaveBeenCalled();
    expect(mocks.getEpisode).not.toHaveBeenCalled();
    expect((await mocks.cache.usage()).entries).toBe(0);
  });

  it("waits ahead of a warm shared transcript and rejects a receipt for another download", async () => {
    await mocks.cache.read(resource());
    const pending = deferred<unknown>();
    read.mockReturnValue(pending.promise);
    const { result } = renderHook(() => useUnifiedPlayerBundle(options));
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    expect(result.current.bundle).toBeNull();
    await act(async () =>
      pending.resolve({ ...transcript, updatedAt: "old-copy" }),
    );
    await waitFor(() =>
      expect(result.current.bundle?.metadata?.transcript_revision).toBe(
        "legacy",
      ),
    );
    expect(result.current.isPrivatePodcast).toBe(false);
    expect(result.current.audioUrl).toBe(mediaUrl);
  });

  it("discards a late private read across a batched account change back to the same scope", async () => {
    const pending = deferred<unknown>();
    const updatedAt = getDesktopExportedAudioRecord(7)!.updatedAt;
    read.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(null);
    const { result } = renderHook(() => useUnifiedPlayerBundle(options));
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    act(() => {
      authService.setSessionScope("backend-a/account-b");
      mocks.cache.setScope("backend-a/account-b");
      authService.setSessionScope(owner);
      mocks.cache.setScope(owner);
    });
    await waitFor(() =>
      expect(result.current.bundle?.title).toBe(podcast.title),
    );
    await act(async () => pending.resolve({ ...transcript, updatedAt }));
    expect(result.current.isPrivatePodcast).toBe(false);
    expect(result.current.bundle?.blocks[0].text).toBe("Listen.");
  });

  it("withdraws private text on a same-episode retry that falls back to the publisher", async () => {
    const { result } = renderHook(() => useUnifiedPlayerBundle(options));
    await waitFor(() => expect(result.current.isPrivatePodcast).toBe(true));
    const publisher = deferred<unknown>();
    mocks.getEpisode.mockReturnValue(publisher.promise);
    mocks.resolvePodcastAudioSource.mockImplementation(
      async (_id: number, audioUrl: string) => ({ audioUrl, source: "remote" }),
    );
    act(() => result.current.retryPodcastAudio());
    expect(result.current.bundle).toBeNull();
    await waitFor(() =>
      expect(result.current.bundle?.blocks[0].text).toBe("Listen."),
    );
    expect(result.current.audioSourcePending).toBe(true);
    await act(async () =>
      publisher.resolve({ id: 7, audio_url: podcast.audio_url }),
    );
    await waitFor(() =>
      expect(result.current.audioUrl).toBe(podcast.audio_url),
    );
    expect(result.current.isPrivatePodcast).toBe(false);
    expect(result.current.bundle?.metadata?.transcript_revision).toBe("legacy");
    expect(read).toHaveBeenCalledOnce();
  });
});

describe("retained RSS Intensive playback", () => {
  const rssOptions = {
    sourceType: "audiobook",
    contentId: "rss-story",
    audiobookTrackIndex: 2,
    audiobookOrigin: "remote" as const,
    reloadVersion: 0,
  };
  const ownerScope = "backend-a/account-a";
  const download = {
    sourceType: "audiobook",
    ownerScope,
    parentId: rssOptions.contentId,
    parentTitle: "Admitted book",
    title: "Chapter three",
    resourceId: "track-three",
    chapterIndex: 2,
    mediaRevision: "retained-audio-hash",
    sourceRevision: "recording-v1",
    storageRef: "noquitlingo-audiobook://download/retained-track",
    transcript: null,
  };

  beforeEach(() => {
    authService.setSessionScope(ownerScope);
    mocks.listAudiobookDownloads.mockResolvedValue([download]);
    mocks.getAudiobookOfflinePlaybackUrl.mockResolvedValue(download.storageRef);
  });

  it("keeps timed text but never publishes an HTTP enclosure to Intensive", async () => {
    mocks.listAudiobookDownloads.mockResolvedValue([]);
    mocks.getRssBookDetails.mockResolvedValue({
      title: "RSS",
      chapters: [
        {
          track_id: "track-three",
          track_index: 2,
          media_revision: "recording-v1",
        },
      ],
    });
    const media = deferred<unknown>();
    mocks.getRssTrackMediaAccess.mockReturnValue(media.promise);
    mocks.getRssTrackTranscript.mockResolvedValue({
      status: "ready",
      source_revision: "recording-v1",
      transcript_revision: "text-v1",
      segments: [{ start_time: 0, end_time: 1, text: "Timed text." }],
    });
    const { result } = renderHook(() => useUnifiedPlayerBundle(rssOptions));
    await waitFor(() =>
      expect(result.current.audiobookTranscriptReady).toBe(true),
    );
    await act(async () =>
      media.resolve({
        source_revision: "recording-v1",
        audio_url: "http://publisher.test/track.mp3",
      }),
    );
    expect(result.current.audioUrl).toBe("");
    expect(result.current.restrictionError).toContain("HTTPS");
    expect(result.current.retryable).toBe(false);
    expect(result.current.bundle?.blocks[0].text).toBe("Timed text.");
  });

  it("resolves the admitted file but does not admit Intensive without a transcript", async () => {
    const details = deferred<unknown>();
    mocks.getRssBookDetails.mockReturnValue(details.promise);
    const { result } = renderHook(() => useUnifiedPlayerCore(rssOptions));
    await waitFor(() =>
      expect(result.current.bundle?.audio_url).toBe(download.storageRef),
    );
    expect(result.current.bundle?.metadata).toMatchObject({
      track_id: "track-three",
      track_index: 2,
      transcript_status: "missing",
      capabilities: { has_audio: true, has_segments: false },
    });
    expect(result.current.audiobookTranscriptReady).toBe(false);
    expect(result.current.loading).toBe(true);

    await act(async () =>
      details.resolve({
        title: "Refreshed book",
        chapters: [
          {
            track_id: "another-track",
            track_index: 2,
            media_revision: "recording-v2",
          },
        ],
      }),
    );
    expect(result.current.bundle?.audio_url).toBe(download.storageRef);
    expect(result.current.bundle?.metadata?.track_id).toBe("track-three");
    expect(result.current.loading).toBe(false);
    expect(result.current.audiobookTranscriptReady).toBe(false);
    expect(mocks.getRssTrackMediaAccess).not.toHaveBeenCalled();
    expect(mocks.getRssTrackTranscript).not.toHaveBeenCalled();
  });

  it("does not use a different downloaded or online chapter when the requested index is missing", async () => {
    mocks.getRssBookDetails.mockResolvedValue({
      chapters: [
        { track_id: "track-three", track_index: 2, availability: "available" },
      ],
    });
    const { result } = renderHook(() =>
      useUnifiedPlayerCore({ ...rssOptions, audiobookTrackIndex: 1 }),
    );
    await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));
    expect(result.current.bundle).toBeUndefined();
    expect(mocks.getAudiobookOfflinePlaybackUrl).not.toHaveBeenCalled();
    expect(mocks.getRssTrackMediaAccess).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "only adds transcript text to retained audio for the same recording (matches: %s)",
    async (matches) => {
      const transcript = deferred<unknown>();
      mocks.getRssBookDetails.mockResolvedValue({
        title: "Admitted book",
        chapters: [
          {
            track_id: "track-three",
            track_index: 2,
            media_revision: "recording-v1",
          },
        ],
      });
      mocks.getRssTrackTranscript
        .mockResolvedValueOnce({ status: "missing", segments: [] })
        .mockReturnValueOnce(transcript.promise);
      const { result } = renderHook(() => useUnifiedPlayerCore(rssOptions));
      await waitFor(() =>
        expect(mocks.getRssTrackTranscript).toHaveBeenLastCalledWith(
          rssOptions.contentId,
          download.resourceId,
          expect.objectContaining({ refresh: true }),
        ),
      );
      expect(result.current.bundle?.blocks).toEqual([]);
      expect(result.current.loading).toBe(true);

      await act(async () =>
        transcript.resolve({
          status: "ready",
          source_revision: matches ? "recording-v1" : "recording-v2",
          transcript_revision: "subtitles-v1",
          segments: [{ start_time: 0, end_time: 4, text: "The same chapter." }],
        }),
      );
      expect(result.current.bundle?.audio_url).toBe(download.storageRef);
      expect(result.current.bundle?.metadata?.media_revision).toBe(
        download.mediaRevision,
      );
      expect(result.current.bundle?.blocks.map((block) => block.text)).toEqual(
        matches ? ["The same chapter."] : [],
      );
      expect(result.current.audiobookTranscriptReady).toBe(matches);
      expect(mocks.getRssTrackMediaAccess).not.toHaveBeenCalled();
    },
  );
});

describe("unified player cached core and live owners", () => {
  it("keeps a known podcast policy failure visible without retrying the same source", async () => {
    mocks.resolvePodcastAudioSource.mockRejectedValue({
      code: "insecure_audio_source",
    });
    const { result } = renderHook(() => useUnifiedPlayerBundle(options));
    await waitFor(() =>
      expect(result.current.restrictionError).toBe(
        "This episode uses an unencrypted audio connection, which this app doesn't support. Choose another episode.",
      ),
    );
    expect(result.current.retryable).toBe(false);
    const reads = mocks.resolvePodcastAudioSource.mock.calls.length;
    await act(async () => result.current.retry());
    expect(mocks.resolvePodcastAudioSource).toHaveBeenCalledTimes(reads);
  });

  it("retries the current missing podcast once without acquiring the saved older episode", async () => {
    mocks.cache.setScope(
      createCacheScope("https://backend-a.test", "account-a"),
    );
    const database = await createLocalSqliteFixture();
    const runtime = bindLocalDataRuntime(
      mocks.cache,
      async () => database.storage,
    );
    runtime.setAvailable(false);
    const registration = vi.spyOn(runtime, "registerRecipe");
    mocks.request.mockImplementation(
      async () => new Response(null, { status: 400 }),
    );
    mocks.statusRequest.mockImplementation(
      async (_path: string, init: RequestInit) =>
        Response.json({
          jobs: {},
          transcripts: Object.fromEntries(
            (JSON.parse(String(init.body)).episode_ids as number[]).map(
              (id) => [id, { revision: "missing", available: false }],
            ),
          ),
        }),
    );
    const remove = registerAudioContent(runtime, mocks.cache, (path, init) =>
      path === "/api/podcast/transcription-jobs/batch"
        ? mocks.statusRequest(path, init)
        : mocks.request(path, init),
    );
    disposePreparation = () => {
      remove();
      runtime.dispose();
      database.close();
    };
    const recipe = registration.mock.calls[0][0];
    const context = await runtime.context();
    await rememberActiveAudio(mocks.cache, {
      sourceType: "podcast",
      contentId: "8",
      locale: "en-US",
    });
    await recipe.run(context);
    mocks.request.mockClear();
    const { result } = renderHook(() =>
      useUnifiedPlayerCore({
        ...options,
        audiobookOrigin: "remote",
        reloadVersion: 0,
      }),
    );
    await waitFor(() => expect(result.current.error).toBeTruthy());
    await act(async () => {
      await result.current.refresh();
    });
    await recipe.run(context);
    expect(mocks.request.mock.calls.map(([path]) => path)).toEqual([
      "/api/content/player/podcast/7?core=true",
      "/api/content/player/podcast/7?core=true",
    ]);
    expect(await context.checkpoint("audio:active")).toMatchObject({
      cursor: { transcript: "missing" },
      coverage: "partial",
    });
    expect(
      (
        await context.query({
          collection: "open-targets",
          ids: ["audio:active"],
          limit: 1,
        })
      ).records[0]?.value,
    ).toEqual({ sourceType: "podcast", contentId: "7", trackIndex: 0 });
  });

  it("selects managed subtitles in the actual reader owner without renewing or resetting healthy audio", async () => {
    const before = "a".repeat(64),
      after = "b".repeat(64);
    let revision = before;
    let source = "recording-a";
    let failRefresh = false;
    const currentBook = () => ({
      ...book,
      metadata: {
        ...book.metadata,
        managed: true,
        track_id: "stable-track",
        source_revision: source,
        subtitle_revision: revision,
      },
      blocks: [
        {
          type: "audio_segment",
          text: revision === before ? "Original" : "Selected text",
          start_time: 0,
          end_time: 5,
        },
      ],
    });
    mocks.request.mockImplementation(async (path: string) => {
      if (path.includes("/transcription?"))
        return Response.json({ subtitle_revision: revision, job: null });
      if (failRefresh) throw new Error("private provider/path");
      return Response.json(currentBook());
    });
    const chosen = {
      publication_id: "choice",
      transcript_revision: after,
      language: "und",
      segment_count: 1,
      created_at: "2026-09-10T00:00:00Z",
    };
    const list = vi
      .spyOn(audiobookApi, "listTranscriptChoices")
      .mockResolvedValue({
        book_id: "Book",
        track_id: "stable-track",
        source_revision: source,
        selected_publication_id: null,
        default_publication_id: "imported",
        items: [chosen],
        next_cursor: null,
      });
    const select = vi
      .spyOn(audiobookApi, "selectTranscript")
      .mockImplementation(async () => {
        revision = after;
        return {
          book_id: "Book",
          track_id: "stable-track",
          source_revision: source,
          selected: chosen,
        };
      });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      this.dispatchEvent(new Event("play"));
      return Promise.resolve();
    });
    const pause = vi
      .spyOn(HTMLMediaElement.prototype, "pause")
      .mockImplementation(() => {});
    const { result } = renderHook(() => {
      const reader = useUnifiedPlayerBundle({
        sourceType: "audiobook",
        contentId: "Book",
        audiobookTrackIndex: 3,
        audiobookOrigin: "remote",
      });
      const audio = useAudioPlayer({ audioUrl: reader.audioUrl });
      return { reader, audio };
    });
    await waitFor(() =>
      expect(result.current.reader.transcriptChoices.data.available).toBe(true),
    );
    await waitFor(() =>
      expect(result.current.reader.audioUrl).toContain("token=signed"),
    );
    const audio = result.current.audio.audioRef.current!;
    await act(async () => {
      Object.defineProperty(audio, "duration", {
        value: 120,
        configurable: true,
      });
      audio.dispatchEvent(new Event("loadedmetadata"));
      await result.current.audio.actions.play();
      audio.currentTime = 47;
      audio.dispatchEvent(new Event("timeupdate"));
    });
    const originalSrc = audio.src;
    const pauses = pause.mock.calls.length;
    expect(list).not.toHaveBeenCalled();
    await act(async () =>
      result.current.reader.transcriptChoices.actions.open(),
    );
    await act(() =>
      result.current.reader.transcriptChoices.actions.choose("choice"),
    );
    await waitFor(() =>
      expect(result.current.reader.bundle?.blocks[0].text).toBe(
        "Selected text",
      ),
    );
    expect(result.current.audio.audioRef.current).toBe(audio);
    expect(audio.src).toBe(originalSrc);
    expect(result.current.audio.state.currentTime).toBe(47);
    expect(result.current.audio.state.isPlaying).toBe(true);
    expect(pause).toHaveBeenCalledTimes(pauses);
    expect(mocks.getAudiobookMediaAccess).toHaveBeenCalledTimes(1);
    expect(mocks.getAudiobookProgress).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledTimes(1);

    // Failed optional update still retains the admitted text and media.
    await act(async () =>
      result.current.reader.transcriptChoices.actions.open(),
    );
    failRefresh = true;
    await act(() =>
      result.current.reader.transcriptChoices.actions.choose("choice"),
    );
    expect(result.current.reader.transcriptChoices.data.error).toBe("refresh");
    expect(result.current.reader.bundle?.blocks[0].text).toBe("Selected text");
    expect(audio.src).toBe(originalSrc);
    expect(audio.currentTime).toBe(47);
    expect(result.current.reader.error).toBeNull();

    // A genuinely changed recording remains a playback identity change.
    failRefresh = false;
    source = "recording-b";
    mocks.getAudiobookMediaAccess.mockResolvedValue({
      audio_url: "/changed-recording",
      expires_in: 10,
    });
    await act(async () => result.current.reader.retry());
    await waitFor(() =>
      expect(result.current.reader.audioUrl).toContain("changed-recording"),
    );
    expect(mocks.getAudiobookMediaAccess).toHaveBeenCalledTimes(2);
  });

  it("coalesces repeated Retry and publication discovery into the same pending core acquisition", async () => {
    const before = "a".repeat(64),
      after = "b".repeat(64);
    const saved = {
      ...podcast,
      metadata: { ...podcast.metadata, transcript_revision: before },
    };
    mocks.request.mockImplementation(async () => Response.json(saved));
    await mocks.cache.prefetch(resource(), {
      signal: new AbortController().signal,
    });
    mocks.statusRequest.mockResolvedValue(
      Response.json({
        jobs: {},
        transcripts: { 7: { revision: before, available: true } },
      }),
    );
    const { result } = renderHook(() => useUnifiedPlayerBundle(options));
    await waitFor(() =>
      expect(result.current.audioUrl).toBe(podcast.audio_url),
    );
    const pending = deferred<Response>();
    let signal: AbortSignal | undefined;
    mocks.request.mockImplementation((_path: string, init: RequestInit) => {
      signal = init.signal as AbortSignal;
      return pending.promise;
    });
    mocks.statusRequest.mockImplementation(async () =>
      Response.json({
        jobs: {},
        transcripts: { 7: { revision: after, available: true } },
      }),
    );
    act(() => {
      result.current.retry();
      result.current.retry();
    });
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
    expect(signal?.aborted).toBe(false);
    expect(result.current.bundle?.blocks[0].text).toBe("Listen.");
    await act(async () =>
      pending.resolve(
        Response.json({
          ...saved,
          title: "New publication",
          metadata: { ...saved.metadata, transcript_revision: after },
        }),
      ),
    );
    await waitFor(() =>
      expect(result.current.bundle?.title).toBe("New publication"),
    );
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(mocks.getEpisode).toHaveBeenCalledTimes(1);
    expect(mocks.getLatestPosition).toHaveBeenCalledTimes(1);
  });

  it("publishes audiobook text and its exact revision before live media credentials are available", async () => {
    const revision = "a".repeat(64);
    mocks.request.mockImplementation(async (path: string) =>
      Response.json(
        path.includes("/transcription?")
          ? { subtitle_revision: revision, job: null }
          : {
              ...book,
              metadata: { ...book.metadata, subtitle_revision: revision },
              blocks: [
                {
                  type: "audio_segment",
                  text: "Readable without a stream",
                  start_time: 0,
                  end_time: 3,
                },
              ],
            },
      ),
    );
    const media = deferred<{ audio_url: string; expires_in: number }>();
    mocks.getAudiobookMediaAccess.mockReturnValue(media.promise);
    const { result } = renderHook(() =>
      useUnifiedPlayerBundle({
        sourceType: "audiobook",
        contentId: "Book",
        audiobookTrackIndex: 3,
        audiobookOrigin: "remote",
      }),
    );
    await waitFor(() =>
      expect(result.current.bundle?.blocks[0].text).toBe(
        "Readable without a stream",
      ),
    );
    expect(result.current.loading).toBe(false);
    expect(result.current.audioUrl).toBe("");
    expect(
      mocks.request.mock.calls.filter(([path]) =>
        String(path).includes("/player/"),
      ),
    ).toHaveLength(1);
    await act(async () =>
      media.resolve({ audio_url: "/live-audio", expires_in: 30 }),
    );
    await waitFor(() =>
      expect(result.current.audioUrl).toContain("/live-audio"),
    );
    expect(mocks.getAudiobookMediaAccess).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    "retries failed audiobook media with unchanged text (progress failure: %s)",
    async (progressFailed) => {
      const revision = "a".repeat(64);
      const saved = {
        ...book,
        metadata: {
          ...book.metadata,
          source_revision: "same-recording",
          subtitle_revision: revision,
        },
        blocks: [
          {
            type: "audio_segment",
            text: "Retained text",
            start_time: 0,
            end_time: 3,
          },
        ],
      };
      mocks.request.mockImplementation(async (path: string) =>
        Response.json(
          path.includes("/transcription?")
            ? { subtitle_revision: revision, job: null }
            : saved,
        ),
      );
      mocks.getAudiobookMediaAccess
        .mockRejectedValueOnce(new Error("private playback URL unavailable"))
        .mockRejectedValueOnce(new Error("still unavailable"))
        .mockResolvedValue({ audio_url: "/recovered-audio", expires_in: 30 });
      if (progressFailed)
        mocks.getAudiobookProgress.mockRejectedValueOnce(new Error("offline"));

      const { result } = renderHook(() =>
        useUnifiedPlayerBundle({
          sourceType: "audiobook",
          contentId: "Book",
          audiobookTrackIndex: 3,
          audiobookOrigin: "remote",
        }),
      );
      await waitFor(() => expect(result.current.restrictionError).toBeTruthy());
      expect(result.current.bundle?.blocks[0].text).toBe("Retained text");
      expect(result.current.audioUrl).toBe("");
      expect(result.current.restrictionError).not.toContain("private playback");

      act(() => {
        result.current.retry();
        result.current.retry();
      });
      await waitFor(() => {
        expect(mocks.getAudiobookMediaAccess).toHaveBeenCalledTimes(2);
        expect(result.current.restrictionError).toBeTruthy();
      });
      expect(result.current.bundle?.blocks[0].text).toBe("Retained text");
      expect(result.current.audioUrl).toBe("");

      await act(async () => result.current.retry());
      await waitFor(() =>
        expect(result.current.audioUrl).toContain("/recovered-audio"),
      );
      expect(result.current.restrictionError).toBeNull();
      expect(result.current.bundle?.metadata?.current_position).toBe(91);
      expect(mocks.getAudiobookMediaAccess).toHaveBeenCalledTimes(3);
      const progressReads = mocks.getAudiobookProgress.mock.calls.length;
      await act(async () => result.current.retry());
      expect(mocks.getAudiobookMediaAccess).toHaveBeenCalledTimes(3);
      expect(mocks.getAudiobookProgress).toHaveBeenCalledTimes(progressReads);
    },
  );

  it("keeps admitted bundle metadata stable across unrelated reader renders", async () => {
    const metadata = {
      ...book.metadata,
      managed: true,
      track_id: "stable-track",
      source_revision: "recording-a",
      subtitle_revision: "a".repeat(64),
    };
    mocks.request.mockImplementation(async (path: string) =>
      Response.json(
        path.includes("/transcription?")
          ? { subtitle_revision: metadata.subtitle_revision, job: null }
          : { ...book, metadata },
      ),
    );
    const { result, rerender } = renderHook(() =>
      useUnifiedPlayerBundle({
        sourceType: "audiobook",
        contentId: "Book",
        audiobookTrackIndex: 3,
        audiobookOrigin: "remote",
      }),
    );
    await waitFor(() => {
      expect(result.current.audioUrl).toContain("token=signed");
      expect(result.current.bundle?.metadata?.current_position).toBe(91);
    });
    const admitted = result.current.bundle;
    rerender();
    expect(result.current.bundle).toBe(admitted);
    expect(result.current.bundle?.metadata).toBe(admitted?.metadata);
    expect(mocks.getAudiobookMediaAccess).toHaveBeenCalledTimes(1);
    expect(mocks.getAudiobookProgress).toHaveBeenCalledTimes(1);
  });

  it("does not admit a subtitled Desktop fallback chapter for another track", async () => {
    mocks.getContentPlayerBundle.mockResolvedValue({
      ...book,
      id: "audiobook:Book:0",
      metadata: { ...book.metadata, track_index: 0 },
      blocks: podcast.blocks,
    });
    const { result } = renderHook(() =>
      useUnifiedPlayerBundle({
        sourceType: "audiobook",
        contentId: "Book",
        audiobookTrackIndex: 3,
        audiobookOrigin: "local",
      }),
    );
    await waitFor(() =>
      expect(result.current.bundle?.id).toBe("audiobook:Book:0"),
    );
    expect(result.current.audiobookTranscriptReady).toBe(false);
  });

  it("hides choices for distinct Desktop device content even when it is managed with the same book ID", async () => {
    mocks.localBundle.mockResolvedValue({
      ...book,
      metadata: { ...book.metadata, managed: true, track_id: "track" },
    });
    const list = vi.spyOn(audiobookApi, "listTranscriptChoices");
    const { result } = renderHook(() =>
      useUnifiedPlayerBundle({
        sourceType: "audiobook",
        contentId: "Book",
        audiobookTrackIndex: 3,
        audiobookOrigin: "auto",
      }),
    );
    await waitFor(() => expect(result.current.bundle).not.toBeNull());
    expect(result.current.transcriptChoices.data.available).toBe(false);
    await act(async () => result.current.transcriptChoices.actions.open());
    expect(list).not.toHaveBeenCalled();
  });

  it("replaces a managed audiobook core URL with live signed media access", async () => {
    mocks.request.mockImplementation(async () =>
      Response.json({
        ...book,
        audio_url: "/api/content/audiobook/Book/audio?track=3#chapter=2",
      }),
    );

    const { result } = renderHook(() =>
      useUnifiedPlayerBundle({
        sourceType: "audiobook",
        contentId: "Book",
        audiobookTrackIndex: 3,
        audiobookOrigin: "remote",
      }),
    );

    await waitFor(() =>
      expect(result.current.audioUrl).toContain("token=signed"),
    );
    expect(mocks.getAudiobookMediaAccess).toHaveBeenCalledWith("Book", 3, {
      signal: expect.any(AbortSignal),
    });
  });

  it("refreshes a changed audiobook revision without clearing its readable cached core", async () => {
    const saved = {
      ...book,
      audio_url: "/api/content/audiobook/Book/audio?track=3",
      metadata: { ...book.metadata, subtitle_revision: "a".repeat(64) },
    };
    mocks.request.mockResolvedValue(Response.json(saved));
    await mocks.cache.read(
      playerCoreResource(mocks.request, {
        sourceType: "audiobook",
        contentId: "Book",
        trackIndex: 3,
        locale: "en-US",
      }),
    );
    const pending = deferred<Response>();
    mocks.request.mockImplementation((path: string) =>
      path.includes("/transcription?")
        ? Promise.resolve(
            Response.json({
              subtitle_revision: "b".repeat(64),
              job: { id: "job", status: "completed" },
            }),
          )
        : pending.promise,
    );
    const { result } = renderHook(() =>
      useUnifiedPlayerBundle({
        sourceType: "audiobook",
        contentId: "Book",
        audiobookTrackIndex: 3,
        audiobookOrigin: "remote",
      }),
    );
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(3));
    expect(result.current.bundle?.title).toBe("Local audiobook");
    await act(async () =>
      pending.resolve(
        Response.json({
          ...saved,
          title: "Updated book",
          metadata: { ...saved.metadata, subtitle_revision: "b".repeat(64) },
        }),
      ),
    );
    await waitFor(() =>
      expect(result.current.bundle?.title).toBe("Updated book"),
    );
    expect(mocks.request).toHaveBeenCalledTimes(3);
  });
  it("reports a refresh error instead of treating a retained empty transcript as confirmed missing", async () => {
    mocks.request.mockResolvedValue(
      Response.json({
        ...book,
        metadata: { ...book.metadata, subtitle_revision: "missing" },
      }),
    );
    await mocks.cache.read(
      playerCoreResource(mocks.request, {
        sourceType: "audiobook",
        contentId: "Book",
        trackIndex: 3,
        locale: "en-US",
      }),
    );
    const pending = deferred<Response>();
    mocks.request.mockImplementation((path: string) =>
      path.includes("/transcription?")
        ? Promise.resolve(
            Response.json({ subtitle_revision: "a".repeat(64), job: null }),
          )
        : pending.promise,
    );
    const { result } = renderHook(() =>
      useUnifiedPlayerBundle({
        sourceType: "audiobook",
        contentId: "Book",
        audiobookTrackIndex: 3,
        audiobookOrigin: "remote",
      }),
    );
    await waitFor(() => {
      expect(result.current.bundle?.blocks).toEqual([]);
      expect(result.current.loading).toBe(true);
    });
    await act(async () => pending.resolve(new Response(null, { status: 503 })));
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.bundle?.blocks).toEqual([]);
    expect(result.current.loading).toBe(false);
    expect(result.current.audiobookTranscriptReady).toBe(false);
    expect(result.current.retryable).toBe(true);
  });

  it("refreshes Local-Only subtitles through the local content owner after a completed task", async () => {
    const saved = {
      ...book,
      metadata: { ...book.metadata, subtitle_revision: "a".repeat(64) },
    };
    mocks.sharesActiveBackend.mockResolvedValue(true);
    const pendingLocal = deferred<typeof saved>();
    mocks.localBundle
      .mockResolvedValueOnce(saved)
      .mockReturnValue(pendingLocal.promise);
    const updated = {
      ...saved,
      title: "Local new subtitles",
      metadata: { ...saved.metadata, subtitle_revision: "b".repeat(64) },
    };
    mocks.request.mockResolvedValue(
      Response.json({ subtitle_revision: "b".repeat(64), job: null }),
    );
    const { result } = renderHook(() =>
      useUnifiedPlayerBundle({
        sourceType: "audiobook",
        contentId: "Book",
        audiobookTrackIndex: 3,
        audiobookOrigin: "auto",
      }),
    );
    await waitFor(() => expect(mocks.localBundle).toHaveBeenCalledTimes(2));
    expect(result.current.bundle?.title).toBe("Local audiobook");
    await act(async () => pendingLocal.resolve(updated));
    await waitFor(() =>
      expect(result.current.bundle?.title).toBe("Local new subtitles"),
    );
    expect(mocks.localBundle).toHaveBeenCalledTimes(2);
    expect(
      mocks.request.mock.calls.every(([path]) =>
        String(path).includes("/transcription?"),
      ),
    ).toBe(true);
  });
  it("retires a fresh transcript when the independent playback endpoint denies access", async () => {
    await mocks.cache.read(resource());
    mocks.getEpisode.mockRejectedValue(
      Object.assign(new Error("Forbidden"), { status: 403 }),
    );
    const { result } = renderHook(() => useUnifiedPlayerBundle(options));
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.bundle).toBeNull();
    expect(result.current.audioUrl).toBe("");
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(mocks.getEpisode).toHaveBeenCalledTimes(1);
  });
  it("releases an owned Blob even when disposed during its local cursor lookup", async () => {
    const revoke = vi.fn();
    vi.stubGlobal(
      "URL",
      class extends URL {
        static revokeObjectURL = revoke;
      },
    );
    mocks.resolvePodcastAudioSource.mockResolvedValue({
      audioUrl: "blob:owned",
      source: "cache",
      ownedObjectUrl: "blob:owned",
    });
    mocks.getLocalPosition.mockReturnValue(new Promise(() => undefined));
    const { unmount } = renderHook(() => useUnifiedPlayerBundle(options));
    await waitFor(() => expect(mocks.getLocalPosition).toHaveBeenCalled());
    unmount();
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:owned");
    vi.unstubAllGlobals();
  });
  it("loads resume through the Local-Only position owner, not cached metadata", async () => {
    const { result } = renderHook(() =>
      useUnifiedPlayerBundle({ ...options, desktopLocal: true }),
    );
    await waitFor(() =>
      expect(result.current.bundle?.metadata?.position_seconds).toBe(88),
    );
    expect(mocks.getLatestPosition).toHaveBeenCalledWith(7, {
      desktopLocal: true,
      signal: expect.any(AbortSignal),
    });
    expect(result.current.bundle?.audio_url).toBeUndefined();
    await waitFor(() =>
      expect(result.current.audioUrl).toBe(podcast.audio_url),
    );
  });
  it("shows subtitles before position and audio resolution; unknown is not zero", async () => {
    const position = deferred<{ position: number; isFinished: boolean }>();
    const audio = deferred<{ audioUrl: string; source: string }>();
    mocks.getLatestPosition.mockReturnValue(position.promise);
    mocks.resolvePodcastAudioSource.mockReturnValue(audio.promise);
    const { result } = renderHook(() => useUnifiedPlayerBundle(options));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.bundle?.title).toBe("Ready transcript");
    expect(result.current.bundle?.metadata?.position_seconds).toBeUndefined();
    expect(result.current.audioSourcePending).toBe(true);
    await act(async () => {
      position.resolve({ position: 30, isFinished: false });
      audio.resolve({
        audioUrl: "noquitlingo-media://local-audio/owned/audio.mp3",
        source: "desktop-file",
      });
    });
    await waitFor(() => expect(result.current.audioSourcePending).toBe(false));
    expect(result.current.bundle?.metadata?.position_seconds).toBe(30);
    expect(mocks.getEpisode).not.toHaveBeenCalled();
  });
  it("restores subtitles and owned audio while a stale content validation is hanging", async () => {
    await mocks.cache.read(resource());
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 3_600_001);
    const pending = deferred<Response>();
    mocks.request.mockReturnValue(pending.promise);
    mocks.getLatestPosition.mockReturnValue(new Promise(() => undefined));
    mocks.getLocalPosition.mockResolvedValue({ position: 25 });
    mocks.resolvePodcastAudioSource.mockResolvedValue({
      audioUrl: "noquitlingo-media://local-audio/owned/audio.mp3",
      source: "desktop-file",
    });
    const { result } = renderHook(() => useUnifiedPlayerBundle(options));
    await waitFor(() =>
      expect(result.current.audioUrl).toContain("local-audio/owned"),
    );
    expect(result.current.bundle?.blocks[0].text).toBe("Listen.");
    expect(result.current.bundle?.metadata?.position_seconds).toBe(25);
    expect(mocks.getEpisode).not.toHaveBeenCalled();
    await act(async () => pending.resolve(new Response(null, { status: 503 })));
    await waitFor(() => expect(result.current.refreshFailed).toBe(true));
    expect(result.current.restrictionError).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.bundle?.title).toBe("Ready transcript");
    const audioReads = mocks.resolvePodcastAudioSource.mock.calls.length;
    const positionReads = mocks.getLatestPosition.mock.calls.length;
    mocks.request.mockImplementation(async () => Response.json(podcast));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.refreshFailed).toBe(false));
    expect(result.current.audioUrl).toContain("local-audio/owned");
    expect(mocks.resolvePodcastAudioSource).toHaveBeenCalledTimes(audioReads);
    expect(mocks.getLatestPosition).toHaveBeenCalledTimes(positionReads);
  });
  it("starts local audiobook content before remote progress resolves", async () => {
    const pending = deferred<{
      track_index: number;
      position_seconds: number;
    }>();
    mocks.getAudiobookProgress.mockReturnValue(pending.promise);
    mocks.getContentPlayerBundle.mockResolvedValue(book);
    const { result } = renderHook(() =>
      useUnifiedPlayerBundle({
        sourceType: "audiobook",
        contentId: "Book",
        audiobookTrackIndex: 3,
        audiobookOrigin: "local",
      }),
    );
    await waitFor(() => expect(result.current.audioUrl).toBe(book.audio_url));
    expect(result.current.bundle?.metadata?.current_position).toBeUndefined();
    expect(mocks.request).not.toHaveBeenCalled();
    await act(async () =>
      pending.resolve({ track_index: 3, position_seconds: 91 }),
    );
    await waitFor(() =>
      expect(result.current.bundle?.metadata?.current_position).toBe(91),
    );
  });
  it("probes local audiobook before showing a same-ID remote cache entry", async () => {
    mocks.request.mockResolvedValue(
      Response.json({
        ...book,
        title: "Remote audiobook",
        audio_url: "/api/content/audiobook/Book/audio?track=3",
      }),
    );
    await mocks.cache.read(
      playerCoreResource(mocks.request, {
        sourceType: "audiobook",
        contentId: "Book",
        trackIndex: 3,
        locale: "en-US",
      }),
    );
    const local = deferred<typeof book | null>();
    mocks.localBundle.mockReturnValue(local.promise);
    const { result } = renderHook(() =>
      useUnifiedPlayerBundle({
        sourceType: "audiobook",
        contentId: "Book",
        audiobookTrackIndex: 3,
      }),
    );
    expect(result.current.bundle).toBeNull();
    await act(async () => local.resolve(book));
    await waitFor(() =>
      expect(result.current.bundle?.title).toBe("Local audiobook"),
    );
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });
  it("hides private failures and retries an online-only legacy bundle", async () => {
    mocks.getContentPlayerBundle
      .mockRejectedValueOnce(new Error("https://private.test?token=secret"))
      .mockResolvedValueOnce({
        id: "book-1",
        source_type: "epub",
        title: "Recovered book",
        blocks: [],
      });
    const { result } = renderHook(() =>
      useUnifiedPlayerBundle({
        sourceType: "epub",
        contentId: "book-1",
        audiobookTrackIndex: 0,
      }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe("Content unavailable");
    act(() => result.current.retry());
    await waitFor(() =>
      expect(result.current.bundle?.title).toBe("Recovered book"),
    );
    expect(result.current.error).toBeNull();
  });
  it("aborts core and live metadata requests when disposed", async () => {
    let coreSignal: AbortSignal | undefined;
    let playbackSignal: AbortSignal | undefined;
    mocks.request.mockImplementation((_path: string, init: RequestInit) => {
      coreSignal = init.signal as AbortSignal;
      return new Promise(() => undefined);
    });
    mocks.getEpisode.mockImplementation((_id: number, init: RequestInit) => {
      playbackSignal = init.signal as AbortSignal;
      return new Promise(() => undefined);
    });
    const { unmount } = renderHook(() => useUnifiedPlayerBundle(options));
    await waitFor(() => expect(coreSignal && playbackSignal).toBeDefined());
    unmount();
    expect(coreSignal?.aborted).toBe(true);
    expect(playbackSignal?.aborted).toBe(true);
  });
  it("hides the previous account synchronously and discards its late position", async () => {
    const pending = deferred<{ position: number; isFinished: boolean }>();
    mocks.getLatestPosition.mockReturnValueOnce(pending.promise);
    const { result } = renderHook(() => useUnifiedPlayerBundle(options));
    await waitFor(() =>
      expect(result.current.bundle?.title).toBe("Ready transcript"),
    );
    mocks.request.mockReturnValue(new Promise(() => undefined));
    await act(async () => mocks.cache.setScope("backend-b/account-a"));
    expect(result.current.bundle).toBeNull();
    expect(result.current.audioUrl).toBe("");
    await act(async () =>
      pending.resolve({ position: 200, isFinished: false }),
    );
    expect(result.current.bundle).toBeNull();
  });
  it("clears protected subtitles when content revalidation denies access", async () => {
    await mocks.cache.read(resource());
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3_600_001);
    const pending = deferred<Response>();
    mocks.request.mockReturnValue(pending.promise);
    const { result } = renderHook(() => useUnifiedPlayerBundle(options));
    await waitFor(() =>
      expect(result.current.bundle?.title).toBe("Ready transcript"),
    );
    await act(async () => pending.resolve(new Response(null, { status: 403 })));
    await waitFor(() => expect(result.current.bundle).toBeNull());
    expect(result.current.audioUrl).toBe("");
    expect(result.current.error).toBeTruthy();
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });
});
