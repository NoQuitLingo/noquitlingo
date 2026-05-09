import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("Podcast detail performance", () => {
  it("does not subscribe the feed list screen to high-frequency playback progress", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../app/podcast/[id].tsx"),
      "utf8",
    );

    expect(source).not.toContain("selectProgress");
    expect(source).not.toContain("currentPositionSeconds=");
    expect(source).not.toContain("currentDurationSeconds=");
  });

  it("routes automatic refresh through the card refresh button", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../app/podcast/[id].tsx"),
      "utf8",
    );

    expect(source).toContain('void handleRefreshFeed("auto")');
    expect(source).toContain("isRefreshing={refreshBusy}");
    expect(source).not.toContain("Syncing feed");
    expect(source).not.toContain("isRefreshing={isFetching || autoRefreshing}");
  });

  it("keeps the card refresh button as the only refresh control", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../app/podcast/[id].tsx"),
      "utf8",
    );

    expect(source).toContain('void handleRefreshFeed("manual")');
    expect(source).not.toContain("type ManualRefreshSource");
    expect(source).not.toContain("isPullRefreshing=");
    expect(source).not.toContain("onPullRefresh=");
    expect(source).not.toContain('handleRefreshFeed("header")');
    expect(source).not.toContain('handleRefreshFeed("pull")');
    expect(source).not.toContain('<RefreshCw color="#6b7280" size={18} />');
    expect(source).not.toContain("isRefreshing={manualRefreshing}");
    expect(source).not.toContain("isRefreshing={isFetching || autoRefreshing}");
    expect(source).not.toContain("disabled={isFetching}");
  });

  it("does not enable native pull-to-refresh in the podcast detail list", () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../components/podcast/PodcastDetailView.tsx",
      ),
      "utf8",
    );

    expect(source).not.toContain("isPullRefreshing");
    expect(source).not.toContain("onPullRefresh");
    expect(source).not.toContain("refreshing={");
  });
});
