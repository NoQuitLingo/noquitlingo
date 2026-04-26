import { describe, expect, it } from "vitest";

import { getEpisodeCardPresentation } from "./episodeCardPresentation";
import {
  STYLE_CURRENT_EPISODE_CARD,
  STYLE_TINT_ACCENT_CARD,
} from "./podcastStyles";

describe("PodcastDetailView episode card presentation", () => {
  it("uses a light current-episode highlight instead of the dark accent tint", () => {
    const current = getEpisodeCardPresentation(true, false);

    expect(current.className).toContain("bg-bg-surface");
    expect(current.style).not.toContain(STYLE_TINT_ACCENT_CARD);
  });

  it("uses an opaque light background for the current episode card", () => {
    const backgroundColor = String(STYLE_CURRENT_EPISODE_CARD.backgroundColor);

    expect(backgroundColor).toMatch(/^rgb\(/);
    expect(backgroundColor).not.toContain("28, 28, 30");
  });
});
