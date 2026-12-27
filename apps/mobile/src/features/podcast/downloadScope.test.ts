import { describe, expect, it } from "vitest";
import type { PodcastEpisode } from "@noquitlingo/api";

import {
  getScopedPodcastDownload,
  selectScopedPodcastActiveDownloads,
  selectScopedPodcastDownloads,
} from "./downloadScope";

const episode = (id: number): PodcastEpisode => ({
  id,
  guid: `episode-${id}`,
  title: `Episode ${id}`,
  audio_url: `https://example.com/${id}.mp3`,
  transcript_status: "not_started",
  position_seconds: 0,
  is_finished: false,
});

describe("podcast download scope", () => {
  it("only exposes completed downloads for the active account scope", () => {
    const downloads = {
      "account-a:1": {
        episode: episode(1),
        localPath: "file:///account-a/1.mp3",
        size: 100,
        downloadedAt: 1000,
        scopeId: "account-a",
      },
      "account-b:2": {
        episode: episode(2),
        localPath: "file:///account-b/2.mp3",
        size: 200,
        downloadedAt: 2000,
        scopeId: "account-b",
      },
      3: {
        episode: episode(3),
        localPath: "file:///legacy/3.mp3",
        size: 300,
        downloadedAt: 3000,
      },
    };

    expect(selectScopedPodcastDownloads(downloads, "account-b")).toEqual([
      downloads["account-b:2"],
    ]);
    expect(getScopedPodcastDownload(downloads, 1, "account-b")).toBeUndefined();
    expect(getScopedPodcastDownload(downloads, 2, "account-b")).toBe(
      downloads["account-b:2"],
    );
  });

  it("only exposes active downloads for the active account scope", () => {
    const activeDownloads = {
      1: {
        episodeId: 1,
        episode: episode(1),
        progress: 0.5,
        status: "downloading" as const,
        scopeId: "account-a",
      },
      2: {
        episodeId: 2,
        episode: episode(2),
        progress: 0.25,
        status: "paused" as const,
        scopeId: "account-b",
      },
    };

    expect(
      selectScopedPodcastActiveDownloads(activeDownloads, "account-a"),
    ).toEqual([activeDownloads[1]]);
  });
});
