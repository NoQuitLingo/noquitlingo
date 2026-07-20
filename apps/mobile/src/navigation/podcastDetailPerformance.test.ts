import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("Podcast detail performance", () => {
  it("does not subscribe the feed list screen to high-frequency playback progress", () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../app/podcast/[id].tsx",
      ),
      "utf8",
    );

    expect(source).not.toContain("selectProgress");
    expect(source).not.toContain("currentPositionSeconds=");
    expect(source).not.toContain("currentDurationSeconds=");
  });

  it("does not refresh subscribed feeds automatically on screen entry", () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../app/podcast/[id].tsx",
      ),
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
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../app/podcast/[id].tsx",
      ),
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

  it("passes favorite state through LegendList extraData", () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../components/podcast/PodcastDetailView.tsx",
      ),
      "utf8",
    );
    const extraDataBlock = source.slice(
      source.indexOf("const listExtraData = useMemo"),
      source.indexOf("const renderEpisodeItem = useCallback"),
    );

    expect(extraDataBlock).toContain("favoriteEpisodeIds");
    expect(extraDataBlock).toContain("favoriteLoading");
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

    expect(packageJson.dependencies?.["@legendapp/list"]).toBe("3.3.3");
    expect(packageJson.dependencies).not.toHaveProperty("@shopify/flash-list");
    expect(source).toContain(
      'import { LegendList } from "@legendapp/list/react-native";',
    );
    expect(source).not.toContain("FlatList");
    expect(source).not.toContain("FlashList");
    expect(source).toContain("<LegendList");
    expect(source).toContain("keyExtractor={keyExtractor}");
    expect(source).toContain("renderItem={renderEpisodeItem}");
    expect(source).toContain("recycleItems");
    expect(source).toContain("maintainVisibleContentPosition={false}");
    expect(source).toContain("drawDistance={900}");
    expect(source).toContain("estimatedItemSize={150}");
    expect(source).not.toContain("initialNumToRender");
    expect(source).not.toContain("maxToRenderPerBatch");
    expect(source).not.toContain("updateCellsBatchingPeriod");
    expect(source).not.toContain("windowSize");
  });

  it("keeps podcast player actions in one horizontally scrollable row", () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../app/podcast/player.tsx",
      ),
      "utf8",
    );

    expect(source).toContain("ScrollView");
    expect(source).toContain("horizontal");
    expect(source).toContain("bounces={false}");
    expect(source).toContain('overScrollMode="never"');
    expect(source).toContain('overflow: "hidden"');
    expect(source).not.toContain('overflow: "visible"');
    expect(source).toContain(
      "accessibilityLabel={downloadPresentation.accessibilityLabel}",
    );
    expect(source).toContain(
      'accessibilityLabel="Add podcast episode to playlist"',
    );
    expect(source).toContain("getPodcastDownloadActionPresentation");
    expect(source).toContain("downloadPresentation.label");
    expect(source).toContain("downloadPresentation.selected");
    expect(source).toMatch(/liveCaptionsOpen\s*\?\s*STYLE_TINT_PRIMARY/);
    expect(source).toContain("active={liveCaptionsOpen}");
    expect(source).toContain("Favorite");
    expect(source).toContain("List");
    expect(source).toContain("Playlist");
    expect(source).not.toContain("PodcastPlayerMoreActionsModal");
    expect(source).not.toContain("MoreHorizontal");
    expect(source).not.toContain("setMoreActionsOpen");
    expect(source).not.toContain('? "Saved"');
    expect(source).not.toContain('? "Offline"');
  });

  it("expands playback speed controls inline instead of opening the adjustment sheet", () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../app/podcast/player.tsx",
      ),
      "utf8",
    );

    expect(source).toContain('testID="playback-speed-inline-control"');
    expect(source).toContain('testID="playback-speed-inline-decrease"');
    expect(source).toContain('testID="playback-speed-inline-increase"');
    expect(source).toContain("Speed");
    expect(source).toContain("styles.inlineSpeedControl");
    const inlineSpeedControlBlock = source.slice(
      source.indexOf('testID="playback-speed-inline-control"'),
      source.indexOf('testID="playback-speed-inline-decrease"'),
    );
    expect(inlineSpeedControlBlock).toContain("styles.inlineSpeedControl");
    expect(inlineSpeedControlBlock).toContain("STYLE_PLAYER_SPEED_OPTION");
    expect(source).toContain('activeAdjustment === "caption-offset" ? (');
    expect(source).not.toContain(
      "activeAdjustment ? (\n        <PodcastPlayerAdjustmentModal",
    );
  });

  it("keeps podcast player action loading indicators in fixed icon slots", () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../app/podcast/player.tsx",
      ),
      "utf8",
    );

    expect(source).toContain("styles.actionIconSlot");
    expect(source).toContain('testID="podcast-live-caption-action-icon-slot"');
    expect(source).toContain('testID="podcast-favorite-action-icon-slot"');
  });
});
