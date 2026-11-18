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

  it("keeps preview callbacks stable and retains the playlist exit owner", () => {
    const previewSource = readMobileSource("app/podcast/preview.tsx");

    expect(previewSource).toContain("const handlePlayEpisode = useCallback");
    expect(previewSource).toContain("const handleAddToPlaylist = useCallback");
    // The owner needs visible=false to finish its native exit animation.
    expect(previewSource).toContain("visible={playlistModalOpen}");
    expect(previewSource).not.toContain("{playlistModalOpen ? (");
    expect(previewSource).toContain("onClose={handleClosePlaylistModal}");
    expect(previewSource).not.toContain("onPlayEpisode={(episode) =>");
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
    expect(routeSource).toContain("visible={playlistModalOpen}");
    expect(routeSource).not.toContain("playlistModalOpen ? (");
    expect(routeSource).toContain("currentListModalOpen ? (");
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
});
