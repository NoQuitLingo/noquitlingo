import { describe, expect, it, vi } from "vitest";

import {
  normalizePodcastSubscriptionImportReport,
  performPodcastSubscriptionImport,
} from "./podcastSubscriptionImportFlow";

const asset = {
  uri: "file:///private/cache/subscriptions.opml",
  name: "subscriptions.opml",
};

describe("performPodcastSubscriptionImport", () => {
  it("keeps a partial import report and refreshes both library views", async () => {
    const report = {
      imported: 2,
      skipped: 1,
      failed: 1,
      total: 4,
      errors: [
        {
          title: "Unavailable show",
          rss_url: "https://feeds.example/show.xml",
          error: "GET https://feeds.example/show.xml returned 503",
        },
      ],
    };
    const refreshLibrary = vi.fn().mockResolvedValue(undefined);
    const refreshPlaylists = vi.fn().mockResolvedValue(undefined);

    const outcome = await performPodcastSubscriptionImport({
      asset,
      importFile: vi.fn().mockResolvedValue(report),
      refreshLibrary,
      refreshPlaylists,
    });

    expect(outcome).toEqual({ status: "completed", report });
    expect(refreshLibrary).toHaveBeenCalledOnce();
    expect(refreshPlaylists).toHaveBeenCalledOnce();
  });

  it("treats an all-failed report as a completed import with results", async () => {
    const report = {
      imported: 0,
      skipped: 0,
      failed: 2,
      total: 2,
      errors: [],
    };

    const outcome = await performPodcastSubscriptionImport({
      asset,
      importFile: vi.fn().mockResolvedValue(report),
      refreshLibrary: vi.fn().mockResolvedValue(undefined),
      refreshPlaylists: vi.fn().mockResolvedValue(undefined),
    });

    expect(outcome).toEqual({
      status: "completed",
      report: { imported: 0, skipped: 0, failed: 2, total: 2 },
    });
  });

  it("does not refresh after a fatal import failure", async () => {
    const failure = new Error(
      "POST https://private.example/import?token=secret failed",
    );
    const refreshLibrary = vi.fn();
    const refreshPlaylists = vi.fn();

    const outcome = await performPodcastSubscriptionImport({
      asset,
      importFile: vi.fn().mockRejectedValue(failure),
      refreshLibrary,
      refreshPlaylists,
    });

    expect(outcome).toEqual({ status: "failed", failure });
    expect(refreshLibrary).not.toHaveBeenCalled();
    expect(refreshPlaylists).not.toHaveBeenCalled();
  });

  it("keeps the import successful when a follow-up refresh fails", async () => {
    const refreshFailure = new Error("Network request failed");
    const report = { imported: 1, skipped: 0, failed: 0, total: 1 };

    const outcome = await performPodcastSubscriptionImport({
      asset,
      importFile: vi.fn().mockResolvedValue(report),
      refreshLibrary: vi.fn().mockResolvedValue({ error: refreshFailure }),
    });

    expect(outcome).toEqual({
      status: "completed",
      report,
      refreshFailure,
    });
  });
});

describe("normalizePodcastSubscriptionImportReport", () => {
  it("reports failed feeds separately from existing subscriptions for the file endpoint", () => {
    const issue = {
      title: "Unavailable show",
      rss_url: "https://feeds.example/unavailable.xml",
      error: "Not found",
    };
    expect(
      normalizePodcastSubscriptionImportReport({
        imported: 1,
        skipped: 2,
        total: 3,
        errors: [issue],
      }),
    ).toEqual({
      imported: 1,
      skipped: 1,
      failed: 1,
      total: 3,
      errors: [issue],
    });
  });

  it("drops malformed issue entries and bounds invalid counts", () => {
    expect(
      normalizePodcastSubscriptionImportReport({
        imported: -2,
        skipped: Number.NaN,
        failed: 1.9,
        total: "3",
        errors: [
          null,
          { rss_url: "https://feed.example/rss", error: "timeout" },
          { rss_url: "https://feed.example/missing-error" },
        ],
      }),
    ).toEqual({
      imported: 0,
      skipped: 0,
      failed: 1,
      total: 0,
      errors: [{ rss_url: "https://feed.example/rss", error: "timeout" }],
    });
  });
});
