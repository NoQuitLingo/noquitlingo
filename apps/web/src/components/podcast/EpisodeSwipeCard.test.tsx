import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import EpisodeSwipeCard from "./EpisodeSwipeCard";

const noop = () => {};

describe("EpisodeSwipeCard", () => {
  it("limits expanded swipe translation to mobile breakpoints", () => {
    const html = renderToString(
      <EpisodeSwipeCard
        episodeId="episode-1"
        expandedId="episode-1"
        onExpandedChange={noop}
        actions={[{ icon: <span>Download</span>, onClick: noop, title: "Download" }]}
        swipeRailWidth={208}
      >
        <div>Why spoken English feels fast</div>
      </EpisodeSwipeCard>,
    );

    expect(html).toContain("sm:translate-x-0");
    expect(html).toContain("--episode-swipe-rail-width:208px");
    expect(html).not.toContain("transform:translateX(-208px)");
  });
});
