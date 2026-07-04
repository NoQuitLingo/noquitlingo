import { beforeEach, describe, expect, it, vi } from "vitest";

const { podcastApiMock } = vi.hoisted(() => ({
  podcastApiMock: {
    exportOPML: vi.fn(),
    getRecentlyPlayed: vi.fn(),
    getSubscriptions: vi.fn(),
    importOPMLStreaming: vi.fn(),
    unsubscribeFromPodcast: vi.fn(),
  },
}));

vi.mock("../api/podcast", () => podcastApiMock);

import { podcastLibraryAdapter } from "./podcastLibraryAdapter";

describe("podcastLibraryAdapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("delegates podcast library calls to remote APIs outside Local-Only mode", async () => {
    const opmlBlob = new Blob(["<opml />"], { type: "application/xml" });
    const opmlFile = new File(["<opml />"], "feeds.opml", {
      type: "application/xml",
    });
    podcastApiMock.getSubscriptions.mockResolvedValueOnce([
      { id: 7, title: "Remote Feed" },
    ]);
    podcastApiMock.importOPMLStreaming.mockResolvedValueOnce({
      imported: 1,
      skipped: 0,
      failed: 0,
      total: 1,
    });
    podcastApiMock.exportOPML.mockResolvedValueOnce(opmlBlob);
    podcastApiMock.getRecentlyPlayed.mockResolvedValueOnce([
      {
        episode: { id: 7, title: "Remote Episode", audio_url: "remote.mp3" },
        feed: { id: 7, title: "Remote Feed" },
      },
    ]);

    await expect(podcastLibraryAdapter.getSubscriptions()).resolves.toEqual([
      { id: 7, title: "Remote Feed" },
    ]);
    await expect(
      podcastLibraryAdapter.importOpmlFile(opmlFile),
    ).resolves.toMatchObject({ imported: 1, total: 1 });
    await expect(podcastLibraryAdapter.exportOpml()).resolves.toBe(opmlBlob);
    await expect(podcastLibraryAdapter.getRecentlyPlayed(5)).resolves.toEqual([
      {
        episode: { id: 7, title: "Remote Episode", audio_url: "remote.mp3" },
        feed: { id: 7, title: "Remote Feed" },
      },
    ]);
    await podcastLibraryAdapter.unsubscribe(7);

    expect(podcastApiMock.getSubscriptions).toHaveBeenCalled();
    expect(podcastApiMock.importOPMLStreaming).toHaveBeenCalledWith(
      opmlFile,
      undefined,
    );
    expect(podcastApiMock.exportOPML).toHaveBeenCalled();
    expect(podcastApiMock.getRecentlyPlayed).toHaveBeenCalledWith(5);
    expect(podcastApiMock.unsubscribeFromPodcast).toHaveBeenCalledWith(7);
  });

  it("uses sidecar podcast APIs when settings are Local-Only", async () => {
    const opmlFile = new File(["<opml />"], "feeds.opml", {
      type: "application/xml",
    });
    const progress = vi.fn();
    const localSettings = { desktopRuntimeMode: "local-only" as const };
    const exportedBlob = new Blob(["<opml version=\"2.0\" />"], {
      type: "application/xml",
    });
    podcastApiMock.getSubscriptions.mockResolvedValueOnce([
      {
        id: 9,
        title: "Local Feed",
        author: "Host",
        image_url: "cover.jpg",
        rss_url: "https://example.com/feed.xml",
        episode_count: 3,
      },
    ]);
    podcastApiMock.importOPMLStreaming.mockResolvedValueOnce({
      imported: 1,
      skipped: 0,
      failed: 0,
      total: 1,
    });
    podcastApiMock.exportOPML.mockResolvedValueOnce(exportedBlob);
    podcastApiMock.getRecentlyPlayed.mockResolvedValueOnce([
      {
        episode: {
          id: 9,
          title: "Local Episode",
          audio_url: "local.mp3",
          position_seconds: 12,
          duration_seconds: 100,
          is_finished: false,
          transcript_status: "none",
        },
        feed: { id: 9, title: "Local Feed", image_url: "cover.jpg" },
        is_finished: false,
        transcript_status: "none",
        last_played_at: "2026-07-01T00:00:00.000Z",
      },
    ]);

    await expect(
      podcastLibraryAdapter.getSubscriptions(localSettings),
    ).resolves.toEqual([
      {
        id: 9,
        title: "Local Feed",
        author: "Host",
        image_url: "cover.jpg",
        rss_url: "https://example.com/feed.xml",
        episode_count: 3,
      },
    ]);
    await expect(
      podcastLibraryAdapter.importOpmlFile(opmlFile, progress, localSettings),
    ).resolves.toMatchObject({ imported: 1, total: 1 });
    const exported = await podcastLibraryAdapter.exportOpml(localSettings);

    await expect(exported.text()).resolves.toBe("<opml version=\"2.0\" />");
    await expect(
      podcastLibraryAdapter.getRecentlyPlayed(5, localSettings),
    ).resolves.toEqual([
      expect.objectContaining({
        episode: expect.objectContaining({ id: 9, title: "Local Episode" }),
        feed: expect.objectContaining({ title: "Local Feed" }),
      }),
    ]);
    await expect(
      podcastLibraryAdapter.unsubscribe(9, localSettings),
    ).resolves.toBeUndefined();
    expect(podcastApiMock.importOPMLStreaming).toHaveBeenCalledWith(
      opmlFile,
      progress,
    );
    expect(podcastApiMock.getSubscriptions).toHaveBeenCalled();
    expect(podcastApiMock.exportOPML).toHaveBeenCalled();
    expect(podcastApiMock.getRecentlyPlayed).toHaveBeenCalledWith(5);
    expect(podcastApiMock.unsubscribeFromPodcast).toHaveBeenCalledWith(9);
  });
});
