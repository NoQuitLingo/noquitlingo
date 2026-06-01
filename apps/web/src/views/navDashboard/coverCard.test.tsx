import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";

import { CoverCard } from "./coverCard";

describe("CoverCard", () => {
  it("renders cover art with async image decoding instead of CSS background images", () => {
    const html = renderToString(
      <CoverCard
        item={{
          title: "Atomic Habits",
          subtitle: "Reading source",
          coverGlyph: "AH",
          coverTone:
            "from-action-primary-bg/20 via-action-secondary-bg/20 to-status-info-fg/20",
          coverImage: "https://example.com/cover.jpg",
          sourceType: "epub",
        }}
      />,
    );

    expect(html).toContain("<img");
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('decoding="async"');
    expect(html).not.toContain("background-image");
  });

  it("eagerly prioritizes cover art when marked as above-the-fold", () => {
    const html = renderToString(
      <CoverCard
        item={{
          title: "Atomic Habits",
          subtitle: "Reading source",
          coverGlyph: "AH",
          coverTone:
            "from-action-primary-bg/20 via-action-secondary-bg/20 to-status-info-fg/20",
          coverImage: "https://example.com/cover.jpg",
          sourceType: "epub",
        }}
        imagePriority="high"
      />,
    );

    expect(html).toContain('loading="eager"');
    expect(html).toContain('fetchPriority="high"');
  });

  it("renders a top-right failed badge for problem covers", () => {
    const html = renderToString(
      <CoverCard
        item={{
          title: "Dragon Ball Volume 1",
          subtitle: "Local EPUB Library",
          coverGlyph: "DB",
          coverTone:
            "from-action-primary-bg/20 via-action-secondary-bg/20 to-status-info-fg/20",
          sourceType: "epub",
          isProblem: true,
        }}
      />,
    );

    expect(html).toContain("FAILED");
  });
});
