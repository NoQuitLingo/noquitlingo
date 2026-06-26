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

  it("does not refresh subscribed feeds automatically on screen entry", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../app/podcast/[id].tsx"),
      "utf8",
    );

    expect(source).not.toContain('void handleRefreshFeed("auto")');
    expect(source).not.toContain("hasAutoRefreshedRef");
    expect(source).not.toContain("type RefreshSource");
    expect(source).toContain("isRefreshing={refreshBusy}");
    expect(source).not.toContain("Syncing feed");
    expect(source).not.toContain("isRefreshing={isFetching || autoRefreshing}");
  });

  it("keeps the card refresh button as the only refresh control", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../app/podcast/[id].tsx"),
      "utf8",
    );

    expect(source).toContain("void handleRefreshFeed()");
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

  it("keeps live playback progress subscription inside episode rows", () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../components/podcast/PodcastDetailView.tsx",
      ),
      "utf8",
    );

    expect(source).toContain("const livePositionMillis = usePodcastStore");
    expect(source).toContain("state.currentEpisode?.id === item.id");
    expect(source).toContain("state.position");
    expect(source).toContain("state.duration");
  });

  it("passes low-frequency playback state through LegendList extraData", () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../components/podcast/PodcastDetailView.tsx",
      ),
      "utf8",
    );

    expect(source).toContain("const listExtraData = useMemo");
    expect(source).toContain("currentEpisodeId");
    expect(source).toContain("isCurrentEpisodePlaying");
    expect(source).toContain("isCurrentEpisodeBuffering");
    expect(source).toContain("extraData={listExtraData}");
    const extraDataBlock = source.slice(
      source.indexOf("const listExtraData = useMemo"),
      source.indexOf("const renderEpisodeItem = useCallback"),
    );
    expect(extraDataBlock).not.toContain("currentPositionSeconds");
    expect(extraDataBlock).not.toContain("currentDurationSeconds");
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

  it("virtualizes the podcast episode list with LegendList", () => {
    const rootDir = join(dirname(fileURLToPath(import.meta.url)), "../..");
    const source = readFileSync(
      join(rootDir, "src/components/podcast/PodcastDetailView.tsx"),
      "utf8",
    );
    const packageJson = JSON.parse(
      readFileSync(join(rootDir, "package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };

    expect(packageJson.dependencies).toHaveProperty("@legendapp/list");
    expect(packageJson.dependencies).not.toHaveProperty("@shopify/flash-list");
    expect(source).toContain('import { LegendList } from "@legendapp/list";');
    expect(source).not.toContain("FlatList");
    expect(source).not.toContain("FlashList");
    expect(source).toContain("<LegendList");
    expect(source).toContain("keyExtractor={keyExtractor}");
    expect(source).toContain("renderItem={renderEpisodeItem}");
    expect(source).toContain("recycleItems");
    expect(source).toContain("drawDistance={900}");
    expect(source).toContain("getEstimatedItemSize={() => 150}");
    expect(source).not.toContain("initialNumToRender");
    expect(source).not.toContain("maxToRenderPerBatch");
    expect(source).not.toContain("updateCellsBatchingPeriod");
    expect(source).not.toContain("windowSize");
  });
});
