import { beforeEach, describe, expect, it, vi } from "vitest";
import { bytesToHex } from "@noble/hashes/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { createHash } from "node:crypto";

const mocks = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  generation: 0,
  getAccessToken: vi.fn(),
  getTrackMediaAccess: vi.fn(),
  refreshTrackMedia: vi.fn(),
  getTrackTranscript: vi.fn(),
  getActiveMobilePersistenceScope: vi.fn(),
  getFreeDiskStorageAsync: vi.fn(),
  expoFetch: vi.fn(),
  writeBytes: vi.fn(),
  deleteAsync: vi.fn(),
  makeDirectoryAsync: vi.fn(),
  moveAsync: vi.fn(),
  readAsStringAsync: vi.fn(),
  writeAsStringAsync: vi.fn(),
}));

function bytes(value: string) {
  return new TextEncoder().encode(value);
}

vi.mock("expo/fetch", () => ({ fetch: mocks.expoFetch }));
vi.mock("expo-file-system", () => ({
  FileMode: { ReadOnly: "read", WriteOnly: "write" },
  File: class MockFile {
    constructor(readonly uri: string) {}
    create() {
      mocks.files.set(this.uri, new Uint8Array());
    }
    open() {
      const uri = this.uri;
      let offset = 0;
      return {
        get size() {
          return mocks.files.get(uri)?.byteLength ?? 0;
        },
        readBytes(length: number) {
          const result = (mocks.files.get(uri) ?? new Uint8Array()).slice(
            offset,
            offset + length,
          );
          offset += result.byteLength;
          return result;
        },
        writeBytes(chunk: Uint8Array) {
          mocks.writeBytes(chunk);
          const previous = mocks.files.get(uri) ?? new Uint8Array();
          const next = new Uint8Array(previous.length + chunk.length);
          next.set(previous);
          next.set(chunk, previous.length);
          mocks.files.set(uri, next);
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
  moveAsync: mocks.moveAsync,
  readAsStringAsync: mocks.readAsStringAsync,
  writeAsStringAsync: mocks.writeAsStringAsync,
}));

vi.mock("@noquitlingo/api", () => ({
  audiobookApi: {
    getTrackMediaAccess: mocks.getTrackMediaAccess,
    refreshTrackMedia: mocks.refreshTrackMedia,
    getTrackTranscript: mocks.getTrackTranscript,
  },
  authService: {
    getAccessToken: mocks.getAccessToken,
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
  media_revision: "a".repeat(64),
  transcript_status: "ready",
  transcript_job_id: null,
  transcript_error_code: null,
  transcript_retryable: false,
  progress: null,
} as any;
book.chapters = [chapter];

const sourceAccess = {
  book_id: book.id,
  track_id: chapter.track_id,
  track_index: 0,
  source_revision: "a".repeat(64),
  audio_url: "https://publisher.example.test/chapter.mp3",
  download_source_url: `/api/content/audiobook/books/${book.id}/chapters/${chapter.track_id}/download-source?media_token=capability`,
  relay_url: null as string | null,
  content_length: audio.byteLength as number | null,
  content_type: "audio/mpeg",
  expires_in: 60,
};
const relayUrl = `/api/content/audiobook/books/${book.id}/chapters/${chapter.track_id}/audio?media_token=capability&download=true`;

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
  mocks.expoFetch.mockImplementation(
    async () =>
      new Response(audio, { headers: { "Content-Type": "audio/mpeg" } }),
  );
  mocks.writeBytes.mockImplementation(() => undefined);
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
    mocks.getAccessToken.mockResolvedValue("private-app-token");
    mocks.getTrackMediaAccess.mockResolvedValue({ ...sourceAccess });
    mocks.refreshTrackMedia.mockResolvedValue({ ...sourceAccess });
    mocks.getTrackTranscript.mockResolvedValue({
      status: "ready",
      source_revision: sourceAccess.source_revision,
      transcript_revision: "transcript-v1",
      segments: [{ start_time: 0, end_time: 1, text: "Hello" }],
    });
  });

  it("erases only the captured account's audio, binding and progress directory", async () => {
    const root = (scope: string) =>
      `file:///documents/audiobooks/${createHash("sha256").update(scope).digest("hex").slice(0, 32)}/`;
    const a = root("scope-a"),
      b = root("scope-b");
    for (const directory of [a, b])
      for (const name of [
        "index-v1.json",
        "binding-v1.json",
        "progress-v1.json",
        "learning-v1.json",
        "chapter.m4a",
      ])
        mocks.files.set(directory + name, bytes("private"));
    mocks.deleteAsync.mockImplementation(async (directory: string) => {
      for (const key of mocks.files.keys())
        if (key.startsWith(directory)) mocks.files.delete(key);
    });
    mocks.getActiveMobilePersistenceScope.mockResolvedValue({
      scopeId: "scope-b",
    });
    await audiobookDownloadService.purgeScope("scope-a");
    expect(mocks.deleteAsync).toHaveBeenCalledWith(a, { idempotent: true });
    expect([...mocks.files.keys()].filter((key) => key.startsWith(a))).toEqual(
      [],
    );
    expect(
      [...mocks.files.keys()].filter((key) => key.startsWith(b)),
    ).toHaveLength(5);
  });

  it("downloads directly and records a local SHA-256, not a server checksum", async () => {
    const states: string[] = [];
    const record = await audiobookDownloadService.downloadChapter({
      book,
      chapter,
      onProgress: (state) => states.push(state.status),
    });

    expect(record.mediaRevision).toBe(revision);
    expect(record.sourceRevision).toBe(sourceAccess.source_revision);
    expect(record.mediaRevision).not.toBe(record.sourceRevision);
    expect(mocks.expoFetch).toHaveBeenCalledWith(
      sourceAccess.audio_url,
      expect.objectContaining({
        credentials: "omit",
        redirect: "manual",
        headers: { "Accept-Encoding": "identity" },
      }),
    );
    expect(record.byteSize).toBe(audio.byteLength);
    expect(record.transcript).toEqual([
      { startTime: 0, endTime: 1, text: "Hello" },
    ]);
    expect(states[0]).toBe("preparing");
    expect(await audiobookDownloadService.list()).toEqual([record]);
    expect(decode(record.storageRef)).toBe("verified audiobook bytes");
  });

  it("deletes an unverified partial and never writes a ready record", async () => {
    mocks.getTrackMediaAccess.mockResolvedValueOnce({
      ...sourceAccess,
      relay_url: relayUrl,
    });
    mocks.expoFetch.mockResolvedValueOnce(
      new Response(audio, { headers: { "Content-Length": "999" } }),
    );

    await expect(
      audiobookDownloadService.downloadChapter({ book, chapter }),
    ).rejects.toMatchObject({ code: "download_verification_failed" });

    expect(await audiobookDownloadService.list()).toEqual([]);
    expect(
      [...mocks.files.keys()].some((uri) => uri.endsWith(".partial")),
    ).toBe(false);
  });

  it("accepts unknown publisher length after a completed bounded transfer", async () => {
    mocks.getTrackMediaAccess.mockResolvedValueOnce({
      ...sourceAccess,
      content_length: null,
    });
    const record = await audiobookDownloadService.downloadChapter({
      book,
      chapter,
    });
    expect(record.byteSize).toBe(audio.byteLength);
    expect(record.mediaRevision).toBe(revision);
  });

  it.each([false, true])(
    "uses relay after a network failure only when enabled: %s",
    async (enabled) => {
      mocks.getTrackMediaAccess.mockResolvedValueOnce({
        ...sourceAccess,
        relay_url: enabled ? relayUrl : null,
      });
      mocks.expoFetch.mockRejectedValueOnce(
        Object.assign(new Error("Network request failed"), {
          code: "ENOTFOUND",
        }),
      );
      const pending = audiobookDownloadService.downloadChapter({
        book,
        chapter,
      });
      if (enabled) {
        expect((await pending).mediaRevision).toBe(revision);
        expect(mocks.expoFetch.mock.calls[1][0]).toBe(
          `https://api.example.test${relayUrl}`,
        );
      } else {
        await expect(pending).rejects.toMatchObject({ code: "ENOTFOUND" });
      }
      expect(mocks.expoFetch).toHaveBeenCalledTimes(enabled ? 2 : 1);
    },
  );

  it.each([false, true])(
    "uses the enabled relay after iOS ATS rejects an HTTP publisher: %s",
    async (enabled) => {
      mocks.getTrackMediaAccess.mockResolvedValueOnce({
        ...sourceAccess,
        relay_url: enabled ? relayUrl : null,
      });
      const ats = new Error(
        "The resource could not be loaded because the App Transport Security policy requires the use of a secure connection.",
      );
      mocks.expoFetch.mockRejectedValueOnce(ats);
      const pending = audiobookDownloadService.downloadChapter({
        book,
        chapter,
      });
      if (enabled) {
        expect((await pending).mediaRevision).toBe(revision);
        expect(mocks.expoFetch.mock.calls[1][0]).toBe(
          `https://api.example.test${relayUrl}`,
        );
      } else {
        await expect(pending).rejects.toBe(ats);
      }
      expect(mocks.expoFetch).toHaveBeenCalledTimes(enabled ? 2 : 1);
    },
  );

  it.each(["ENOSPC", "EACCES", "UNKNOWN"])(
    "never relays storage or unknown failure %s",
    async (code) => {
      mocks.getTrackMediaAccess.mockResolvedValueOnce({
        ...sourceAccess,
        relay_url: relayUrl,
      });
      mocks.writeBytes.mockImplementationOnce(() => {
        throw Object.assign(new Error("Write failed"), { code });
      });
      await expect(
        audiobookDownloadService.downloadChapter({ book, chapter }),
      ).rejects.toMatchObject({ code });
      expect(mocks.expoFetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each([false, true])(
    "refreshes a broken chapter link once without relaying removed media: %s",
    async (replaced) => {
      mocks.getTrackMediaAccess.mockResolvedValueOnce({
        ...sourceAccess,
        relay_url: relayUrl,
      });
      mocks.refreshTrackMedia.mockResolvedValueOnce({
        ...sourceAccess,
        relay_url: relayUrl,
        audio_url: replaced
          ? "https://publisher.example.test/replacement.mp3"
          : sourceAccess.audio_url,
      });
      mocks.expoFetch.mockResolvedValueOnce(
        new Response(null, { status: 404 }),
      );
      const pending = audiobookDownloadService.downloadChapter({
        book,
        chapter,
      });
      if (replaced) {
        await pending;
        expect(mocks.expoFetch.mock.calls[1][0]).toContain("/replacement.mp3");
      } else {
        await expect(pending).rejects.toMatchObject({ status: 404 });
      }
      expect(mocks.refreshTrackMedia).toHaveBeenCalledTimes(1);
      expect(mocks.expoFetch).toHaveBeenCalledTimes(replaced ? 2 : 1);
    },
  );

  it.each([
    "http://127.0.0.1/private",
    "https://10.0.0.1/audio",
    "https://[::1]/audio",
    "https://user:secret@publisher.example.test/audio",
    "http://publisher.example.test/downgrade",
    "https://device.local/audio",
  ])(
    "rejects an unsafe publisher redirect without relaying: %s",
    async (location) => {
      mocks.getTrackMediaAccess.mockResolvedValueOnce({
        ...sourceAccess,
        relay_url: relayUrl,
      });
      mocks.expoFetch.mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { Location: location } }),
      );
      await expect(
        audiobookDownloadService.downloadChapter({ book, chapter }),
      ).rejects.toMatchObject({ code: "download_source_invalid" });
      expect(mocks.expoFetch).toHaveBeenCalledTimes(1);
      expect(await audiobookDownloadService.list()).toEqual([]);
    },
  );

  it("follows a bounded public redirect without credentials or cookies", async () => {
    mocks.expoFetch.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: "https://cdn.example.test/chapter.mp3" },
      }),
    );
    const record = await audiobookDownloadService.downloadChapter({
      book,
      chapter,
    });
    expect(record.mediaRevision).toBe(revision);
    expect(mocks.expoFetch.mock.calls.map(([url]) => url)).toEqual([
      sourceAccess.audio_url,
      "https://cdn.example.test/chapter.mp3",
    ]);
    for (const [, options] of mocks.expoFetch.mock.calls)
      expect(options).toMatchObject({
        credentials: "omit",
        redirect: "manual",
        headers: { "Accept-Encoding": "identity" },
      });
    expect(mocks.getAccessToken).not.toHaveBeenCalled();
  });

  it("bounds redirect loops", async () => {
    mocks.expoFetch.mockImplementation(
      async () =>
        new Response(null, { status: 302, headers: { Location: "/loop" } }),
    );
    await expect(
      audiobookDownloadService.downloadChapter({ book, chapter }),
    ).rejects.toMatchObject({ code: "download_source_invalid" });
    expect(mocks.expoFetch).toHaveBeenCalledTimes(6);
  });

  it.each([
    { body: new Uint8Array(), headers: {} },
    { body: audio, headers: { "Content-Length": "0" } },
    { body: audio, headers: { "Content-Length": "1" } },
    { body: audio, headers: { "Content-Encoding": "gzip" } },
    { body: audio, headers: { "Content-Type": "text/html" } },
  ])(
    "rejects invalid completed bytes without a relay",
    async ({ body, headers }) => {
      mocks.getTrackMediaAccess.mockResolvedValueOnce({
        ...sourceAccess,
        relay_url: relayUrl,
      });
      mocks.expoFetch.mockResolvedValueOnce(new Response(body, { headers }));
      await expect(
        audiobookDownloadService.downloadChapter({ book, chapter }),
      ).rejects.toMatchObject({ code: "download_verification_failed" });
      expect(mocks.expoFetch).toHaveBeenCalledTimes(1);
      expect(
        [...mocks.files.keys()].some((uri) => /\.(mp3|partial)$/.test(uri)),
      ).toBe(false);
    },
  );

  it("does not treat stale feed size as an exact transfer prerequisite", async () => {
    mocks.getTrackMediaAccess.mockResolvedValueOnce({
      ...sourceAccess,
      content_length: 3 * 1024 ** 3,
    });
    expect(
      (await audiobookDownloadService.downloadChapter({ book, chapter }))
        .byteSize,
    ).toBe(audio.length);
  });

  it("does enforce HTTP byte and available-storage bounds before writing", async () => {
    mocks.expoFetch.mockResolvedValueOnce(
      new Response(audio, {
        headers: { "Content-Length": String(3 * 1024 ** 3) },
      }),
    );
    await expect(
      audiobookDownloadService.downloadChapter({ book, chapter }),
    ).rejects.toMatchObject({ code: "download_too_large" });
    mocks.getFreeDiskStorageAsync.mockResolvedValue(2);
    await expect(
      audiobookDownloadService.downloadChapter({ book, chapter }),
    ).rejects.toMatchObject({ code: "insufficient_storage" });
    expect(mocks.writeBytes).not.toHaveBeenCalled();
  });

  it("never forwards backend cover credentials through a redirect", async () => {
    mocks.expoFetch.mockResolvedValueOnce(new Response(audio));
    mocks.expoFetch.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: "https://publisher.example.test/cover" },
      }),
    );
    const record = await audiobookDownloadService.downloadChapter({
      book: { ...book, cover_image_url: "/api/covers/book" },
      chapter,
    });
    expect(record.artworkStorageRef).toBeNull();
    expect(mocks.expoFetch).toHaveBeenCalledTimes(2);
    expect(mocks.expoFetch.mock.calls[1][1]).toMatchObject({
      credentials: "omit",
      redirect: "manual",
      headers: { Authorization: "Bearer private-app-token" },
    });
    expect(
      [...mocks.files.keys()].some((uri) => uri.endsWith(".partial")),
    ).toBe(false);
  });

  it("cancels an active stream rather than relaying it", async () => {
    mocks.getTrackMediaAccess.mockResolvedValueOnce({
      ...sourceAccess,
      relay_url: relayUrl,
    });
    const reading = Promise.withResolvers<void>();
    mocks.expoFetch.mockImplementationOnce(
      async (_url, { signal }) =>
        new Response(
          new ReadableStream({
            start(controller) {
              signal.addEventListener("abort", () =>
                controller.error(new Error("aborted")),
              );
            },
            pull() {
              reading.resolve();
            },
          }),
        ),
    );
    const pending = audiobookDownloadService.downloadChapter({ book, chapter });
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AbortError",
    });
    await reading.promise;
    await audiobookDownloadService.cancelScope(
      "https://api.example.test/account-a",
    );
    await rejected;
    expect(mocks.expoFetch).toHaveBeenCalledTimes(1);
    expect(mocks.expoFetch.mock.calls[0][1].signal.aborted).toBe(true);
    expect(await audiobookDownloadService.list()).toEqual([]);
  });

  it("holds bounded admission until cancelled operations actually clean up", async () => {
    const release = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    let count = 0;
    mocks.getTrackMediaAccess.mockImplementation(async () => {
      if (++count === 2) started.resolve();
      await release.promise;
      return sourceAccess;
    });
    const first = audiobookDownloadService.downloadChapter({ book, chapter });
    const second = audiobookDownloadService.downloadChapter({
      book,
      chapter: { ...chapter, track_id: "two" },
    });
    const rejectedFirst = expect(first).rejects.toMatchObject({
      name: "AbortError",
    });
    const rejectedSecond = expect(second).rejects.toMatchObject({
      name: "AbortError",
    });
    await started.promise;
    await audiobookDownloadService.cancelScope(
      "https://api.example.test/account-a",
    );
    await expect(
      audiobookDownloadService.downloadChapter({
        book,
        chapter: { ...chapter, track_id: "three" },
      }),
    ).rejects.toMatchObject({ code: "download_busy" });
    release.resolve();
    await Promise.all([rejectedFirst, rejectedSecond]);
    mocks.getTrackMediaAccess.mockResolvedValue(sourceAccess);
    expect(
      (await audiobookDownloadService.downloadChapter({ book, chapter }))
        .mediaRevision,
    ).toBe(revision);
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
          ? mocks.getTrackMediaAccess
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
