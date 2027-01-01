// @vitest-environment jsdom

import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AudiobookBook } from "@noquitlingo/api";
import type { LocalAudiobookProgressRecord } from "@noquitlingo/shared";

const mocks = vi.hoisted(() => ({
  sessionScope: "scope-a",
  sessionGeneration: 0,
  getTrackMediaAccess: vi.fn(),
  stageProgress: vi.fn(),
  readProgress: vi.fn(),
  syncProgress: vi.fn(),
}));

vi.mock("@noquitlingo/api", () => ({
  audiobookApi: {
    getTrackMediaAccess: mocks.getTrackMediaAccess,
    getMediaAccess: vi.fn(),
  },
  authService: {
    captureRuntimeGuard: () => () => true,
    captureLocalAdmissionGuard: () => {
      const scope = mocks.sessionScope;
      const generation = mocks.sessionGeneration;
      return () =>
        mocks.sessionScope === scope && mocks.sessionGeneration === generation;
    },
    getSessionScope: () => mocks.sessionScope,
    subscribeAccessToken: () => () => undefined,
  },
}));

vi.mock("../api/audiobook", () => ({
  getAudiobookChapterMediaAccess: (
    book: AudiobookBook,
    chapter: { track_id: string },
    origin: string,
    options: unknown,
  ) => mocks.getTrackMediaAccess(book.id, chapter.track_id, options, origin),
}));

vi.mock("@noquitlingo/shared", () => ({
  notifyContentProgressChanged: vi.fn(),
}));

vi.mock("../utils/audiobookDownloads", () => ({
  getAudiobookDownload: vi.fn().mockResolvedValue(null),
  getAudiobookOfflinePlaybackUrl: vi.fn(),
  getLocalAudiobookProgress: mocks.readProgress,
}));

vi.mock("../utils/audiobookProgressPersistence", () => ({
  stageAudiobookProgress: mocks.stageProgress,
  syncLocalAudiobookProgress: mocks.syncProgress,
}));

vi.mock("../utils/actionFailureReporting", () => ({
  reportWebActionFailure: vi.fn(),
}));

import {
  AudiobookPlaybackProvider,
  useAudiobookPlayback,
} from "./AudiobookPlaybackContext";
import { webAudioOwnership } from "../services/WebAudioOwnership";

const revision = "a".repeat(64);
const book: AudiobookBook = {
  id: "rss-book",
  source_kind: "rss",
  title: "Persistent Book",
  author: "Author",
  chapters: [
    {
      track_id: "track-one",
      track_index: 0,
      display_order: 0,
      title: "One",
      duration_seconds: 60,
      start_time_seconds: 30,
      end_time_seconds: 90,
      file_size_bytes: 100,
      mime_type: "audio/mpeg",
      availability: "available",
      transcript_status: "ready",
      media_revision: revision,
    },
    {
      track_id: "track-two",
      track_index: 1,
      display_order: 1,
      title: "Two",
      duration_seconds: 50,
      start_time_seconds: 0,
      end_time_seconds: 50,
      file_size_bytes: 100,
      mime_type: "audio/mpeg",
      availability: "available",
      transcript_status: "ready",
      media_revision: revision,
    },
  ],
};

function Snapshot() {
  const playback = useAudiobookPlayback();
  return (
    <output data-testid="snapshot">
      {JSON.stringify({
        book: playback.book?.id,
        track: playback.chapter?.track_id,
        chapterTitle: playback.chapter?.title,
        playing: playback.isPlaying,
        errorCode: playback.errorCode,
        loading: playback.isLoading,
        position: playback.positionSeconds,
        duration: playback.durationSeconds,
      })}
    </output>
  );
}

function Harness({ onHandoff }: { onHandoff?: (ready: boolean) => void }) {
  const [route, setRoute] = useState<"book" | "library">("book");
  const playback = useAudiobookPlayback();
  return (
    <>
      {route === "book" ? (
        <button
          type="button"
          onClick={() =>
            void playback.playChapter(book, book.chapters[0], {
              contentOrigin: "remote",
              startPositionSeconds: 12,
            })
          }
        >
          Start
        </button>
      ) : (
        <p>Library route</p>
      )}
      <button type="button" onClick={() => setRoute("library")}>
        Leave route
      </button>
      <button type="button" onClick={playback.pause}>
        Pause
      </button>
      {onHandoff ? (
        <button
          type="button"
          onClick={() => void playback.pauseForIntensive().then(onHandoff)}
        >
          Open transcript
        </button>
      ) : null}
      <button
        type="button"
        onClick={() =>
          playback.replaceBook(
            {
              ...book,
              chapters: book.chapters.map((chapter) => ({
                ...chapter,
                title: "Prepared chapter",
                transcript_status: "ready",
              })),
            },
            "remote",
          )
        }
      >
        Refresh transcript metadata
      </button>
      <Snapshot />
    </>
  );
}

describe("AudiobookPlaybackProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    webAudioOwnership.retireActive();
    mocks.getTrackMediaAccess.mockImplementation(
      async (_bookId: string, trackId: string) => ({
        book_id: book.id,
        track_id: trackId,
        track_index: trackId === "track-one" ? 0 : 1,
        source_revision: revision,
        audio_url: `https://publisher.test/audio/${trackId}`,
        download_source_url: `/api/content/audiobook/books/${book.id}/chapters/${trackId}/download-source?media_token=signed`,
        relay_url: null,
        content_length: 100,
        content_type: "audio/mpeg",
        expires_in: 600,
      }),
    );
    mocks.stageProgress.mockResolvedValue({
      ownerScope: "scope-a",
      bookId: book.id,
      origin: "remote",
      trackIndex: 0,
      trackId: "track-one",
      mediaRevision: revision,
      positionSeconds: 12,
      durationSeconds: 60,
      isFinished: false,
      lastMode: "listen",
      pending: null,
      conflict: null,
    });
    mocks.readProgress.mockResolvedValue(null);
    mocks.syncProgress.mockImplementation(async (record) => record);

    Object.defineProperty(HTMLMediaElement.prototype, "duration", {
      configurable: true,
      get: () => 120,
    });
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      queueMicrotask(() => {
        this.dispatchEvent(new Event("loadedmetadata"));
        this.dispatchEvent(new Event("canplay"));
      });
    });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      this.dispatchEvent(new Event("play"));
      this.dispatchEvent(new Event("playing"));
      return Promise.resolve();
    });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      this.dispatchEvent(new Event("pause"));
    });
  });

  afterEach(() => {
    cleanup();
    webAudioOwnership.retireActive();
    vi.restoreAllMocks();
  });

  it("retries the active book's durable event on reconnect while paused without creating a new event", async () => {
    const pending: LocalAudiobookProgressRecord = {
      schema: 1,
      ownerScope: "scope-a",
      bookId: book.id,
      origin: "remote",
      trackIndex: 0,
      trackId: "track-one",
      mediaRevision: revision,
      positionSeconds: 12,
      durationSeconds: 60,
      isFinished: false,
      lastMode: "listen",
      updatedAt: null,
      localSequence: 1,
      localUpdatedAt: 1,
      pending: { eventId: "pause-1", sequence: 1, basisUpdatedAt: null },
      conflict: null,
    };
    mocks.stageProgress.mockResolvedValue(pending);
    render(
      <AudiobookPlaybackProvider>
        <Harness />
      </AudiobookPlaybackProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() =>
      expect(
        JSON.parse(screen.getByTestId("snapshot").textContent!).playing,
      ).toBe(true),
    );
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    await waitFor(() => expect(mocks.syncProgress).toHaveBeenCalledTimes(1));
    mocks.readProgress.mockResolvedValue(pending);

    fireEvent(window, new Event("online"));
    await waitFor(() => expect(mocks.syncProgress).toHaveBeenCalledTimes(2));
    expect(mocks.readProgress).toHaveBeenCalledWith(
      book.id,
      "remote",
      "scope-a",
    );
    expect(mocks.syncProgress).toHaveBeenLastCalledWith(
      pending,
      expect.any(Function),
    );
    expect(mocks.stageProgress).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(screen.getByTestId("snapshot").textContent!).playing,
    ).toBe(false);
  });

  it("waits for the already staged chapter-relative bookmark, not its network acknowledgement", async () => {
    const staged = Promise.withResolvers<{ ownerScope: string }>();
    const onHandoff = vi.fn();
    mocks.stageProgress.mockReturnValueOnce(staged.promise);
    mocks.syncProgress.mockReturnValueOnce(new Promise(() => undefined));
    render(
      <AudiobookPlaybackProvider>
        <Harness onHandoff={onHandoff} />
      </AudiobookPlaybackProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() =>
      expect(
        JSON.parse(screen.getByTestId("snapshot").textContent!).playing,
      ).toBe(true),
    );
    const audio = screen.getByTestId("app-audiobook-audio") as HTMLAudioElement;
    audio.currentTime = 51;
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    fireEvent.click(screen.getByRole("button", { name: "Open transcript" }));
    expect(mocks.stageProgress).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        ownerScope: "scope-a",
        snapshot: expect.objectContaining({
          trackId: "track-one",
          positionSeconds: 21,
        }),
      }),
    );
    expect(onHandoff).not.toHaveBeenCalled();
    await act(async () => staged.resolve({ ownerScope: "scope-a" }));
    await waitFor(() =>
      expect(onHandoff).toHaveBeenCalledExactlyOnceWith(true),
    );
    expect(mocks.syncProgress).toHaveBeenCalledOnce();
  });

  it("refuses an HTTP RSS chapter without playing or resuming a previous source", async () => {
    render(
      <AudiobookPlaybackProvider>
        <Harness />
      </AudiobookPlaybackProvider>,
    );
    const start = screen.getByRole("button", { name: "Start" });
    fireEvent.click(start);
    await waitFor(() =>
      expect(HTMLMediaElement.prototype.play).toHaveBeenCalledOnce(),
    );
    mocks.getTrackMediaAccess.mockResolvedValueOnce({
      audio_url: "http://publisher.test/unsupported.mp3",
    });
    fireEvent.click(start);
    const audio = screen.getByTestId("app-audiobook-audio");
    const snapshot = () =>
      JSON.parse(screen.getByTestId("snapshot").textContent || "{}");
    await waitFor(() =>
      expect(snapshot().errorCode).toBe("insecure_audio_source"),
    );
    fireEvent.error(audio);
    fireEvent.waiting(audio);
    fireEvent.ended(audio);
    expect(snapshot()).toMatchObject({
      playing: false,
      loading: false,
      track: "track-one",
      errorCode: "insecure_audio_source",
    });
    expect(audio.hasAttribute("src")).toBe(false);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledOnce();
  });

  it("keeps the app-lived owner playing after the initiating route unmounts", async () => {
    render(
      <AudiobookPlaybackProvider>
        <Harness />
      </AudiobookPlaybackProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() =>
      expect(
        JSON.parse(screen.getByTestId("snapshot").textContent || "{}"),
      ).toEqual(
        expect.objectContaining({
          book: "rss-book",
          track: "track-one",
          playing: true,
          position: 12,
          duration: 60,
        }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Leave route" }));
    expect(screen.getByText("Library route")).toBeTruthy();
    expect(
      JSON.parse(screen.getByTestId("snapshot").textContent || "{}"),
    ).toEqual(expect.objectContaining({ track: "track-one", playing: true }));
  });

  it("refreshes transcript metadata without restarting audio or resetting its cursor", async () => {
    render(
      <AudiobookPlaybackProvider>
        <Harness />
      </AudiobookPlaybackProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() =>
      expect(
        JSON.parse(screen.getByTestId("snapshot").textContent || "{}").playing,
      ).toBe(true),
    );
    const audio = screen.getByTestId("app-audiobook-audio");
    const ownership = webAudioOwnership.getSnapshot().generation;
    const plays = vi.mocked(HTMLMediaElement.prototype.play).mock.calls.length;
    const pauses = vi.mocked(HTMLMediaElement.prototype.pause).mock.calls
      .length;
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh transcript metadata" }),
    );
    expect(
      JSON.parse(screen.getByTestId("snapshot").textContent || "{}"),
    ).toEqual(
      expect.objectContaining({
        track: "track-one",
        chapterTitle: "Prepared chapter",
        playing: true,
        position: 12,
      }),
    );
    expect(screen.getByTestId("app-audiobook-audio")).toBe(audio);
    expect(webAudioOwnership.getSnapshot().generation).toBe(ownership);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(plays);
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(pauses);
    expect(mocks.getTrackMediaAccess).toHaveBeenCalledTimes(1);
  });

  it("auto-advances by stable chapter identity", async () => {
    render(
      <AudiobookPlaybackProvider>
        <Harness />
      </AudiobookPlaybackProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() =>
      expect(
        JSON.parse(screen.getByTestId("snapshot").textContent || "{}").track,
      ).toBe("track-one"),
    );

    const audio = screen.getByTestId("app-audiobook-audio");
    await act(async () => {
      audio.dispatchEvent(new Event("ended"));
    });

    await waitFor(() =>
      expect(
        JSON.parse(screen.getByTestId("snapshot").textContent || "{}").track,
      ).toBe("track-two"),
    );
    expect(mocks.getTrackMediaAccess).toHaveBeenLastCalledWith(
      "rss-book",
      "track-two",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      "remote",
    );
  });
});
