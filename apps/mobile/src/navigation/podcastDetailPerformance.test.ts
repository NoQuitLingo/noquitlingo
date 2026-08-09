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

  it("subscribes to live playback progress inside individual episode rows", () => {
    const viewSource = readMobileSource(
      "src/components/podcast/PodcastDetailView.tsx",
    );

    expect(viewSource).toContain("const livePositionMillis = usePodcastStore");
    expect(viewSource).toContain("state.currentEpisode?.id === item.id");
    expect(viewSource).toContain("state.position");
    expect(viewSource).toContain("state.duration");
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
    expect(viewSource).toContain("drawDistance={900}");
    expect(viewSource).toContain("estimatedItemSize={88}");
  });
});
