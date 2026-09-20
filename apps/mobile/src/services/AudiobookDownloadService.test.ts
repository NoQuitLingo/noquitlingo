import { beforeEach, describe, expect, it, vi } from "vitest";
import { bytesToHex } from "@noble/hashes/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";

const mocks = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  generation: 0,
  prepareTrackDownload: vi.fn(),
  getTrackTranscript: vi.fn(),
  getActiveMobilePersistenceScope: vi.fn(),
  getFreeDiskStorageAsync: vi.fn(),
  createDownloadResumable: vi.fn(),
  deleteAsync: vi.fn(),
  makeDirectoryAsync: vi.fn(),
  moveAsync: vi.fn(),
  readAsStringAsync: vi.fn(),
  writeAsStringAsync: vi.fn(),
}));

function bytes(value: string) {
  return new TextEncoder().encode(value);
}

vi.mock("expo-file-system", () => ({
  FileMode: { ReadOnly: "read" },
  File: class MockFile {
    uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    open() {
      const body = mocks.files.get(this.uri) ?? new Uint8Array();
      let offset = 0;
      return {
        size: body.byteLength,
        readBytes(length: number) {
          const result = body.slice(offset, offset + length);
          offset += result.byteLength;
          return result;
        },
        close: vi.fn(),
      };
    }
  },
}));

vi.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///documents/",
  EncodingType: { UTF8: "utf8" },
  getFreeDiskStorageAsync: mocks.getFreeDiskStorageAsync,
  getInfoAsync: vi.fn(async (uri: string) => {
    const body = mocks.files.get(uri);
    return body
      ? { exists: true, isDirectory: false, size: body.byteLength }
      : { exists: false, isDirectory: false };
  }),
  makeDirectoryAsync: mocks.makeDirectoryAsync,
  deleteAsync: mocks.deleteAsync,
  downloadAsync: vi.fn(),
  createDownloadResumable: mocks.createDownloadResumable,
  moveAsync: mocks.moveAsync,
  readAsStringAsync: mocks.readAsStringAsync,
  writeAsStringAsync: mocks.writeAsStringAsync,
}));

vi.mock("@lumoralingo/api", () => ({
  audiobookApi: {
    prepareTrackDownload: mocks.prepareTrackDownload,
    getTrackTranscript: mocks.getTrackTranscript,
  },
  authService: {
    getAccessToken: vi.fn().mockResolvedValue(null),
    captureRuntimeGuard: () => {
      const generation = mocks.generation;
      return () => mocks.generation === generation;
    },
  },
}));

vi.mock("../lib/persistenceScope", () => ({
  getActiveMobilePersistenceScope: mocks.getActiveMobilePersistenceScope,
}));

vi.mock("../lib/platform-init", () => ({
  getApiBaseUrl: () => "https://api.example.test",
}));

vi.mock("../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: vi.fn(),
}));

import { audiobookDownloadService } from "./AudiobookDownloadService";

const audio = bytes("verified audiobook bytes");
const revision = bytesToHex(sha256(audio));
const book = {
  id: "rss-book",
  source_kind: "rss",
  title: "Fixture Book",
  author: "Fixture Author",
  description: null,
  cover_image_url: null,
  language: "en",
  provenance_label: "Fixture RSS",
  subscribed: true,
  feed_id: 1,
  chapters: [],
} as any;
const chapter = {
  track_index: 0,
  track_id: "atrk_fixture",
  display_order: 0,
  title: "Chapter One",
  duration_seconds: 12,
  published_at: null,
  availability: "available",
  file_size_bytes: audio.byteLength,
  mime_type: "audio/mpeg",
  media_revision: "source-revision",
  transcript_status: "ready",
  transcript_job_id: null,
  transcript_error_code: null,
  transcript_retryable: false,
  progress: null,
} as any;
book.chapters = [chapter];

function decode(uri: string) {
  const value = mocks.files.get(uri);
  if (!value) throw new Error(`Missing ${uri}`);
  return new TextDecoder().decode(value);
}

function installMemoryFilesystem() {
  mocks.deleteAsync.mockImplementation(async (uri: string) => {
    mocks.files.delete(uri);
  });
  mocks.writeAsStringAsync.mockImplementation(
    async (uri: string, value: string) => {
      mocks.files.set(uri, bytes(value));
    },
  );
  mocks.readAsStringAsync.mockImplementation(async (uri: string) => {
    const value = mocks.files.get(uri);
    if (!value) throw new Error("ENOENT");
    return new TextDecoder().decode(value);
  });
  mocks.moveAsync.mockImplementation(
    async ({ from, to }: { from: string; to: string }) => {
      const value = mocks.files.get(from);
      if (!value) throw new Error(`ENOENT: ${from}`);
      mocks.files.set(to, value);
      mocks.files.delete(from);
    },
  );
  mocks.createDownloadResumable.mockImplementation(
    (_url: string, destination: string) => ({
      downloadAsync: async () => {
        mocks.files.set(destination, audio);
        return { uri: destination, status: 200, headers: {} };
      },
      cancelAsync: vi.fn().mockResolvedValue(undefined),
    }),
  );
}

describe("AudiobookDownloadService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.generation = 0;
    mocks.files.clear();
    installMemoryFilesystem();
    mocks.getActiveMobilePersistenceScope.mockResolvedValue({
      scopeId: "https://api.example.test/account-a",
    });
    mocks.getFreeDiskStorageAsync.mockResolvedValue(10_000_000);
    mocks.prepareTrackDownload.mockResolvedValue({
      download_url: "/api/audiobook/media/download",
      media_revision: revision,
      content_length: audio.byteLength,
      content_type: "audio/mpeg",
    });
    mocks.getTrackTranscript.mockResolvedValue({
      status: "ready",
      media_revision: revision,
      transcript_revision: "transcript-v1",
      segments: [{ start_time: 0, end_time: 1, text: "Hello" }],
    });
  });

  it("publishes a ready record only after exact length and SHA-256 verification", async () => {
    const states: string[] = [];
    const record = await audiobookDownloadService.downloadChapter({
      book,
      chapter,
      onProgress: (state) => states.push(state.status),
    });

    expect(record.mediaRevision).toBe(revision);
    expect(record.byteSize).toBe(audio.byteLength);
    expect(record.transcript).toEqual([
      { startTime: 0, endTime: 1, text: "Hello" },
    ]);
    expect(states[0]).toBe("preparing");
    expect(await audiobookDownloadService.list()).toEqual([record]);
    expect(decode(record.storageRef)).toBe("verified audiobook bytes");
  });

  it("deletes an unverified partial and never writes a ready record", async () => {
    mocks.prepareTrackDownload.mockResolvedValueOnce({
      download_url: "/api/audiobook/media/download",
      media_revision: "0".repeat(64),
      content_length: audio.byteLength,
      content_type: "audio/mpeg",
    });

    await expect(
      audiobookDownloadService.downloadChapter({ book, chapter }),
    ).rejects.toMatchObject({ code: "download_verification_failed" });

    expect(await audiobookDownloadService.list()).toEqual([]);
    expect(
      [...mocks.files.keys()].some((uri) => uri.endsWith(".partial")),
    ).toBe(false);
  });

  it("fails closed when the active account changes before publication", async () => {
    mocks.getActiveMobilePersistenceScope
      .mockResolvedValueOnce({ scopeId: "account-a" })
      .mockResolvedValueOnce({ scopeId: "account-a" })
      .mockResolvedValueOnce({ scopeId: "account-b" });

    await expect(
      audiobookDownloadService.downloadChapter({ book, chapter }),
    ).rejects.toMatchObject({ name: "AbortError", code: "account_changed" });
    expect(await audiobookDownloadService.list("account-a")).toEqual([]);
  });

  it.each(["prepare", "transcript", "index"])(
    "rejects cancelled work during %s, including returning to the same account",
    async (phase) => {
      const started = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const apiMock =
        phase === "prepare"
          ? mocks.prepareTrackDownload
          : mocks.getTrackTranscript;
      if (phase !== "index") {
        const result = await apiMock();
        apiMock.mockImplementationOnce(async () => {
          started.resolve();
          await resume.promise;
          return result;
        });
      } else {
        let blocked = false;
        mocks.writeAsStringAsync.mockImplementation(
          async (uri: string, value: string) => {
            mocks.files.set(uri, bytes(value));
            if (!blocked && uri.includes("index-v1.json.")) {
              blocked = true;
              started.resolve();
              await resume.promise;
            }
          },
        );
      }
      const pending = audiobookDownloadService.downloadChapter({
        book,
        chapter,
      });
      const rejected = expect(pending).rejects.toMatchObject({
        name: "AbortError",
      });
      await started.promise;
      const retiring = audiobookDownloadService.cancelScope(
        "https://api.example.test/account-a",
      );
      mocks.generation += 2; // A → B → A still retires the original operation.
      resume.resolve();
      await rejected;
      await retiring;
      expect(await audiobookDownloadService.list()).toEqual([]);
      expect(
        [...mocks.files.keys()].some((uri) => /\.(mp3|partial|tmp)$/.test(uri)),
      ).toBe(false);
    },
  );

  it("stores progress outside removable audio payloads", async () => {
    await audiobookDownloadService.downloadChapter({ book, chapter });
    const staged = await audiobookDownloadService.stageProgress({
      scopeId: "https://api.example.test/account-a",
      eventId: "progress-event-1",
      snapshot: {
        bookId: book.id,
        origin: "remote",
        trackIndex: chapter.track_index,
        trackId: chapter.track_id,
        mediaRevision: revision,
        positionSeconds: 7,
        durationSeconds: 12,
        isFinished: false,
        lastMode: "listen",
      },
    });

    await audiobookDownloadService.remove(book.id, chapter.track_id);

    expect(await audiobookDownloadService.list()).toEqual([]);
    expect(await audiobookDownloadService.getProgress(book.id)).toEqual(staged);
    expect(
      [...mocks.files.keys()].some((uri) => uri.endsWith("progress-v1.json")),
    ).toBe(true);
  });

  it("stores chapter learning state outside removable audio payloads", async () => {
    await audiobookDownloadService.downloadChapter({ book, chapter });
    const identity = {
      bookId: book.id,
      origin: "remote" as const,
      chapterId: chapter.track_id,
      mediaRevision: revision,
      transcriptRevision: "transcript-v1",
    };
    const staged = await audiobookDownloadService.stageStudyDocument({
      scopeId: "https://api.example.test/account-a",
      identity,
      mutationId: "study-mutation-1",
      collections: {
        lookupItems: [],
        bookmarkedSentences: [
          {
            key: "bookmark:a",
            sentence: "Hello",
            sentenceIndex: 0,
            sourceId: "stable:0",
            chapterId: chapter.track_id,
            mediaRevision: revision,
            transcriptRevision: "transcript-v1",
            startTime: 0,
            endTime: 1,
          },
        ],
        unclearMarks: [],
      },
    });

    await audiobookDownloadService.remove(book.id, chapter.track_id);

    expect(await audiobookDownloadService.getStudyDocument(identity)).toEqual(
      staged,
    );
    expect(
      [...mocks.files.keys()].some((uri) => uri.endsWith("learning-v1.json")),
    ).toBe(true);
  });

  it("revokes admission without deleting retained files and can restore it", async () => {
    const record = await audiobookDownloadService.downloadChapter({
      book,
      chapter,
    });
    expect(await audiobookDownloadService.hasOfflineAdmission(book.id)).toBe(
      true,
    );

    await audiobookDownloadService.revokeOfflineAdmission();
    expect(await audiobookDownloadService.hasOfflineAdmission(book.id)).toBe(
      false,
    );
    expect(mocks.files.has(record.storageRef)).toBe(true);
    expect(await audiobookDownloadService.list()).toHaveLength(1);

    expect(await audiobookDownloadService.restoreOfflineAdmission()).toBe(true);
    expect(await audiobookDownloadService.hasOfflineAdmission(book.id)).toBe(
      true,
    );
  });
});
