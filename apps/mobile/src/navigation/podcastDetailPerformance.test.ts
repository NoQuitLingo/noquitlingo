import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const mobileRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const readMobileSource = (relativePath: string) =>
  readFileSync(join(mobileRoot, relativePath), "utf8");

describe("Podcast detail performance contracts", () => {
  it("keeps high-frequency playback progress subscriptions out of the feed route", () => {
    const routeSource = readMobileSource("app/podcast/[id].tsx");

    expect(routeSource).not.toContain("selectProgress");
    expect(routeSource).not.toContain("currentPositionSeconds=");
    expect(routeSource).not.toContain("currentDurationSeconds=");
  });

  it("keeps search-preview filter commits free of modal and callback churn", () => {
    const previewSource = readMobileSource("app/podcast/preview.tsx");

    expect(previewSource).toContain("const handlePlayEpisode = useCallback");
    expect(previewSource).toContain("const handleAddToPlaylist = useCallback");
    expect(previewSource).toContain("{playlistModalOpen ? (");
    expect(previewSource).toContain("onClose={handleClosePlaylistModal}");
    expect(previewSource).not.toContain("onPlayEpisode={(episode) =>");
  });

  it("queues player navigation before playback startup work", () => {
    const routeSource = readMobileSource("app/podcast/[id].tsx");
    const playHandler = routeSource.slice(
      routeSource.indexOf("onPlayEpisode={"),
      routeSource.indexOf("onDownloadEpisode={"),
    );

    expect(playHandler.indexOf("router.push(")).toBeGreaterThanOrEqual(0);
    expect(playHandler.indexOf("audioService.playEpisode(")).toBeGreaterThan(
      playHandler.indexOf("router.push("),
    );
  });

  it("isolates high-frequency progress and transport state from the full player route", () => {
    const routeSource = readMobileSource("app/podcast/player.tsx");
    const playbackSurfaceSource = readMobileSource(
      "src/features/podcast/PodcastPlayerPlaybackSurface.tsx",
    );

    expect(routeSource).not.toContain("selectProgress");
    expect(routeSource).not.toContain(
      "usePodcastStore((state) => state.position)",
    );
    expect(routeSource).not.toContain(
      "usePodcastStore((state) => state.isPlaying)",
    );
    expect(routeSource).toContain("<PodcastPlayerProgress");
    expect(routeSource).toContain("<PodcastPlayerPlayButton");
    expect(playbackSurfaceSource).toContain(
      "const positionMillis = usePodcastStore",
    );
    expect(playbackSurfaceSource).toContain(
      "const isPlaying = usePodcastStore",
    );
    expect(playbackSurfaceSource).not.toContain("selectProgress");
  });

  it("mounts the action row with the first player shell", () => {
    const routeSource = readMobileSource("app/podcast/player.tsx");

    expect(routeSource).not.toContain(
      "InteractionManager.runAfterInteractions",
    );
    expect(routeSource).not.toContain("isSecondaryPlayerUiReady");
    expect(routeSource).not.toContain("deferredActionPlaceholder");
    const layoutSource = readMobileSource(
      "src/features/podcast/PodcastListenLayout.tsx",
    );
    expect(routeSource).toContain("<PodcastListenBody");
    expect(routeSource).toContain("actions={");
    expect(layoutSource).toContain("contentContainerStyle={s.actionRow}");
    expect(layoutSource).toContain("{actions}");
    expect(layoutSource).not.toContain("InteractionManager");
    expect(layoutSource).not.toContain("isSecondaryPlayerUiReady");
    expect(routeSource).toContain("playlistModalOpen ? (");
    expect(routeSource).toContain("currentListModalOpen ? (");
  });

  it("isolates live progress from the full episode row", () => {
    const viewSource = readMobileSource(
      "src/components/podcast/PodcastDetailView.tsx",
    );
    const liveProgressSource = viewSource.slice(
      viewSource.indexOf("const PodcastEpisodeLiveProgress"),
      viewSource.indexOf("export const PodcastEpisodeRow"),
    );
    const episodeRowSource = viewSource.slice(
      viewSource.indexOf("export const PodcastEpisodeRow"),
      viewSource.indexOf("function areEpisodeRowsEqual"),
    );

    expect(liveProgressSource).toContain(
      "const livePositionMillis = usePodcastStore",
    );
    expect(liveProgressSource).toContain(
      "state.currentEpisode?.id === episode.id",
    );
    expect(liveProgressSource).toContain("state.position");
    expect(liveProgressSource).toContain("state.duration");
    expect(episodeRowSource).not.toContain("usePodcastStore(");
    expect(episodeRowSource).toContain("<PodcastEpisodeLiveProgress");
  });

  it("keeps LegendList extraData free of high-frequency progress", () => {
    const viewSource = readMobileSource(
      "src/components/podcast/PodcastDetailView.tsx",
    );
    const extraDataBlock = viewSource.slice(
      viewSource.indexOf("const listExtraData = useMemo"),
      viewSource.indexOf("const renderEpisodeItem = useCallback"),
    );

    expect(extraDataBlock).toContain("currentEpisodeId");
    expect(extraDataBlock).toContain("isCurrentEpisodePlaying");
    expect(extraDataBlock).toContain("isCurrentEpisodeBuffering");
    expect(extraDataBlock).toContain("favoriteEpisodeIds");
    expect(extraDataBlock).toContain("favoriteLoading");
    expect(extraDataBlock).not.toContain("currentPositionSeconds");
    expect(extraDataBlock).not.toContain("currentDurationSeconds");
  });

  it("keeps the episode collection on the pinned LegendList adapter", () => {
    const viewSource = readMobileSource(
      "src/components/podcast/PodcastDetailView.tsx",
    );
    const packageJson = JSON.parse(readMobileSource("package.json")) as {
      dependencies?: Record<string, string>;
    };

    expect(packageJson.dependencies?.["@legendapp/list"]).toBe("3.3.3");
    expect(packageJson.dependencies).not.toHaveProperty("@shopify/flash-list");
    expect(viewSource).toContain(
      'import { LegendList } from "@legendapp/list/react-native";',
    );
    expect(viewSource).toContain("<LegendList");
    expect(viewSource).toContain("extraData={listExtraData}");
    expect(viewSource).toContain("recycleItems");
    expect(viewSource).toContain("maintainVisibleContentPosition={false}");
    expect(viewSource).toContain("drawDistance={50}");
    expect(viewSource).toContain("estimatedItemSize={88}");
  });
});
