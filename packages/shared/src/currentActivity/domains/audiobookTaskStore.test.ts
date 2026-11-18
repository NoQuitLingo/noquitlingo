import { beforeEach, describe, expect, it } from "vitest";

import { audiobookActivity } from "./audiobook";
import {
  getAudiobookBackgroundTasks,
  removeAudiobookBackgroundTasksForOwner,
  resetAudiobookBackgroundTasks,
  upsertAudiobookBackgroundTask,
} from "./audiobookTaskStore";

describe("audiobook.backgroundTasks", () => {
  beforeEach(() => resetAudiobookBackgroundTasks());

  it("projects only the admitted account and strips its private scope", () => {
    for (const ownerScope of ["account-a", "account-b"]) {
      upsertAudiobookBackgroundTask({
        id: "download:book:stable-track",
        ownerScope,
        kind: "download",
        platform: "web",
        sourceId: "web:audiobook-download",
        resource: {
          type: "audiobook_chapter",
          id: "stable-track",
          sourceId: "book",
          title: "Chapter",
        },
        stage: "downloading",
        progress: ownerScope === "account-a" ? 0.25 : 0.75,
      });
    }

    const contribution = audiobookActivity.backgroundTasks({
      id: "web:audiobook-background-tasks",
      ownerScope: "account-a",
      platform: "web",
      tasks: getAudiobookBackgroundTasks(),
    });

    expect(contribution?.resource).toMatchObject({
      type: "audiobook_chapter",
      id: "stable-track",
      sourceId: "book",
    });
    expect(JSON.stringify(contribution?.state)).not.toContain("account-a");
    expect(JSON.stringify(contribution?.state)).not.toContain("account-b");
    expect(contribution?.state).toMatchObject({
      type: "generic",
      kind: "audiobook_background_tasks",
      data: { tasks: [expect.objectContaining({ progress: 0.25 })] },
    });
  });

  it("withdraws one account without touching another account's tasks", () => {
    for (const ownerScope of ["account-a", "account-b"]) {
      upsertAudiobookBackgroundTask({
        id: `transcription:book:${ownerScope}`,
        ownerScope,
        kind: "transcription",
        platform: "mobile",
        sourceId: "mobile:audiobook-transcription",
        resource: { type: "audiobook_chapter", id: ownerScope },
        stage: "queued",
      });
    }

    removeAudiobookBackgroundTasksForOwner("account-a");

    expect(getAudiobookBackgroundTasks()).toHaveLength(1);
    expect(getAudiobookBackgroundTasks()[0]?.ownerScope).toBe("account-b");
  });
});

describe("audiobook.playbackState", () => {
  it("uses stable provider track identity instead of display order", () => {
    const contribution = audiobookActivity.playback({
      id: "web:audiobook-player",
      platform: "web",
      bookId: "rss-book",
      bookTitle: "Book",
      trackId: "atrk-stable",
      trackTitle: "Chapter",
      playback: {
        isPlaying: true,
        positionSec: 12,
        durationSec: 30,
        playbackRate: 1.25,
      },
    });

    expect(contribution.resource).toEqual({
      type: "audiobook_chapter",
      id: "atrk-stable",
      title: "Chapter",
      sourceId: "rss-book",
      sourceTitle: "Book",
    });
    expect(contribution.state).toMatchObject({
      type: "media",
      playback: { isPlaying: true, positionSec: 12 },
    });
  });
});
