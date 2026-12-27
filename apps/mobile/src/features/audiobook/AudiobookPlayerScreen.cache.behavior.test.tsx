import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getBookDetails: vi.fn(),
  list: vi.fn(),
  createOfflineBook: vi.fn(),
  loadProgress: vi.fn(),
  playBook: vi.fn(),
}));

vi.mock("@noquitlingo/api", () => ({
  audiobookApi: { getBookDetails: mocks.getBookDetails },
}));
vi.mock("@noquitlingo/shared", () => ({
  createOfflineAudiobookBook: mocks.createOfflineBook,
}));
vi.mock("../../services/AudiobookDownloadService", () => ({
  audiobookDownloadService: { list: mocks.list },
}));
vi.mock("../../services/AudiobookProgressService", () => ({
  audiobookProgressService: { load: mocks.loadProgress },
}));
vi.mock("../../services/AudiobookPlaybackService", () => ({
  audiobookPlaybackService: { playBook: mocks.playBook },
}));

import { startAudiobookListening } from "./startAudiobookListening";

const book = {
  id: "book",
  chapters: [
    {
      track_id: "unavailable-chapter",
      track_index: 0,
      display_order: -1,
      availability: "unavailable",
    },
    {
      track_id: "chapter-b",
      track_index: 7,
      display_order: 1,
      availability: "available",
    },
    {
      track_id: "chapter-a",
      track_index: 3,
      display_order: 0,
      availability: "available",
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.list.mockResolvedValue([]);
  mocks.createOfflineBook.mockReturnValue(null);
  mocks.getBookDetails.mockResolvedValue(book);
  mocks.loadProgress.mockResolvedValue(null);
  mocks.playBook.mockResolvedValue(undefined);
});

describe("starting audiobook listening", () => {
  it.each([
    null,
    { trackId: null, trackIndex: 0, updatedAt: null, positionSeconds: 0 },
  ])(
    "starts the first playable chapter at zero without saved progress",
    async (progress) => {
      mocks.loadProgress.mockResolvedValue(progress);

      await startAudiobookListening({ bookId: "book", playbackRate: 1 });

      expect(mocks.playBook).toHaveBeenCalledWith({
        book,
        currentTrackId: "chapter-a",
        startPositionSeconds: 0,
        playbackRate: 1,
      });
    },
  );

  it("resumes a saved legacy cursor that only identifies the local chapter by index", async () => {
    mocks.loadProgress.mockResolvedValue({
      trackId: null,
      trackIndex: 7,
      positionSeconds: 24,
      updatedAt: "2026-01-01T12:00:00Z",
    });

    await startAudiobookListening({ bookId: "book", playbackRate: 1 });

    expect(mocks.playBook).toHaveBeenCalledWith({
      book,
      currentTrackId: "chapter-b",
      startPositionSeconds: 24,
      playbackRate: 1,
    });
  });

  it("resumes an offline book from its saved chapter and position", async () => {
    const retainedChapter = { parentId: "book", resourceId: "chapter-b" };
    const otherChapter = { parentId: "other", resourceId: "other-chapter" };
    mocks.list.mockResolvedValue([otherChapter, retainedChapter]);
    mocks.createOfflineBook.mockReturnValue(book);
    mocks.getBookDetails.mockRejectedValue(new Error("offline"));
    mocks.loadProgress.mockResolvedValue({
      trackId: "chapter-b",
      trackIndex: 3,
      positionSeconds: 24,
    });

    expect(
      await startAudiobookListening({ bookId: "book", playbackRate: 1.25 }),
    ).toBe(true);
    expect(mocks.createOfflineBook).toHaveBeenCalledWith("book", [
      retainedChapter,
    ]);
    expect(mocks.playBook).toHaveBeenCalledWith({
      book,
      currentTrackId: "chapter-b",
      playbackRate: 1.25,
      startPositionSeconds: 24,
    });
  });

  it("chooses a requested chapter by track index and honors an explicit restart", async () => {
    mocks.loadProgress.mockResolvedValue({
      trackId: "chapter-b",
      positionSeconds: 24,
    });

    await startAudiobookListening({
      bookId: "book",
      playbackRate: 1,
      trackIndex: 3,
      startAt: 0,
    });
    expect(mocks.playBook).toHaveBeenCalledWith({
      book,
      currentTrackId: "chapter-a",
      playbackRate: 1,
      startPositionSeconds: 0,
    });
  });

  it("starts at zero when the saved progress has a conflict", async () => {
    mocks.loadProgress.mockResolvedValue({
      trackId: "chapter-b",
      positionSeconds: 24,
      conflict: { positionSeconds: 12 },
    });

    await startAudiobookListening({ bookId: "book", playbackRate: 1 });
    expect(mocks.playBook).toHaveBeenCalledWith(
      expect.objectContaining({
        currentTrackId: "chapter-b",
        startPositionSeconds: 0,
      }),
    );
  });

  it("does not start playback after the initiating account is retired", async () => {
    let current = true;
    mocks.list.mockImplementation(async () => {
      current = false;
      return [];
    });

    expect(
      await startAudiobookListening({
        bookId: "book",
        playbackRate: 1,
        isCurrent: () => current,
      }),
    ).toBe(false);
    expect(mocks.getBookDetails).not.toHaveBeenCalled();
    expect(mocks.playBook).not.toHaveBeenCalled();
  });
});
