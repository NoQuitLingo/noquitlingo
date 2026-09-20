import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const pageSource = readFileSync(
  join(__dirname, "..", "..", "..", "app", "audiobook", "[bookId].tsx"),
  "utf8",
);
const playbackSource = readFileSync(
  join(__dirname, "..", "..", "services", "AudiobookPlaybackService.ts"),
  "utf8",
);

describe("native audiobook durable playback contract", () => {
  it("keeps retained books and exact downloaded media available offline", () => {
    expect(pageSource).toContain("const book = bookQuery.data ?? offlineBook");
    expect(pageSource).toContain("createOfflineBook(");

    const retainedLookup = playbackSource.indexOf(
      "audiobookDownloadService.get(",
    );
    const remoteAccess = playbackSource.indexOf(
      "audiobookApi.getTrackMediaAccess(",
    );
    expect(retainedLookup).toBeGreaterThan(-1);
    expect(remoteAccess).toBeGreaterThan(retainedLookup);
  });

  it("delegates normal listening to the app-lived queue owner", () => {
    expect(pageSource).toContain("audiobookPlaybackService.playBook({");
    expect(pageSource).toContain("currentTrackId: chapter.track_id");
    expect(playbackSource).toContain("PLAYBACK_LOOKAHEAD_CHAPTERS");
    expect(playbackSource).toContain('kind: "audiobook-normal"');
    expect(playbackSource).toContain("mobileAudioOwnership.claim");
  });

  it("uses the durable progress outbox instead of direct page writes", () => {
    expect(pageSource).toContain("audiobookProgressQueryOptions");
    expect(pageSource).toContain(
      "audiobookProgressService.reconcileNativeSnapshots",
    );
    expect(pageSource).toContain("audiobookProgressService.resolveConflict");
    expect(pageSource).not.toContain("audiobookApi.putProgress");
    expect(playbackSource).toContain("audiobookProgressService.stage");
    expect(playbackSource).toContain("audiobookProgressService.sync");
  });

  it("registers RSS transcript work under the initiating owner", () => {
    expect(pageSource).toContain("audiobookApi.transcribeTrack(");
    expect(pageSource).toContain("captureMobileAudiobookTaskOwnerScope()");
    expect(pageSource).toContain("registerMobileAudiobookTranscriptionTask(");
  });
});
