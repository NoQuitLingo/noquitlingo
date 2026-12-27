import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { onlineManager, QueryClient } from "@tanstack/react-query";
import { createOfflineAudiobookBook } from "@noquitlingo/shared";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  getProgress: vi.fn(),
  remoteProgress: vi.fn(),
}));
vi.mock("../../services/AudiobookDownloadService", () => ({
  audiobookDownloadService: {
    list: mocks.list,
    getProgress: mocks.getProgress,
  },
}));
vi.mock("@noquitlingo/api", () => ({
  ApiError: class extends Error {},
  audiobookApi: { getProgress: mocks.remoteProgress },
  authService: {
    getSessionScope: () => "account-a",
    captureRuntimeGuard: () => () => true,
  },
}));
vi.mock("../../lib/persistenceScope", () => ({
  getActiveMobilePersistenceScope: async () => ({ scopeId: "account-a" }),
}));
vi.mock("../podcast/media3Audio", () => ({
  getPendingMedia3AudiobookProgressSnapshots: async () => [],
  ackMedia3AudiobookProgressSnapshots: vi.fn(),
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));

import {
  audiobookDownloadsQueryOptions,
  audiobookProgressQueryOptions,
} from "./audiobookOfflineQueries";

let client: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  client = new QueryClient();
  onlineManager.setOnline(false);
});
afterEach(() => {
  client.clear();
  onlineManager.setOnline(true);
});

it("loads a cold-offline library, book metadata, and saved progress without a server", async () => {
  const record = {
    schema: 1 as const,
    ownerScope: "account-a",
    sourceType: "audiobook" as const,
    resourceId: "stable-track",
    parentId: "book",
    title: "Chapter",
    parentTitle: "Book",
    storageRef: "file:///chapter.mp3",
    mediaRevision: "a".repeat(64),
    byteSize: 100,
    contentType: "audio/mpeg",
    completedAt: 1,
    chapterIndex: 7,
    chapterDisplayOrder: 0,
    durationSeconds: 30,
    startTimeSeconds: 10,
    endTimeSeconds: 40,
    nextTrackId: "next-track",
  };
  const progress = { positionSeconds: 12, pending: { eventId: "unsynced" } };
  mocks.list.mockResolvedValue([record]);
  mocks.getProgress.mockResolvedValue(progress);
  expect(await client.fetchQuery(audiobookDownloadsQueryOptions())).toEqual([
    record,
  ]);
  const records = await client.fetchQuery(
    audiobookDownloadsQueryOptions("book"),
  );
  const book = createOfflineAudiobookBook("book", records);
  expect(book?.chapters[0]).toMatchObject({
    track_id: "stable-track",
    start_time_seconds: 10,
    end_time_seconds: 40,
  });
  expect(
    await client.fetchQuery(audiobookProgressQueryOptions("book", "remote")),
  ).toBe(progress);
  expect(mocks.remoteProgress).not.toHaveBeenCalled();
});
