import type { ImgHTMLAttributes } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
vi.mock(
  "../../components/CachedImage",
  () => import("../../test/uncachedImageViewMock"),
);

vi.mock("../../components/podcast/PodcastArtworkImage", () => ({
  default: (props: ImgHTMLAttributes<HTMLImageElement>) => (
    <img {...props} data-podcast-artwork-queue="true" />
  ),
}));

import { CoverCard } from "./coverCard";

const classForText = (html: string, text: string) => {
  const escapedText = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(new RegExp(`class="([^"]+)">${escapedText}<`));
  return match?.[1] || "";
};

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
    expect(html).not.toContain(">AH<");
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
    expect(html).not.toContain(">AH<");
  });

  it("queues podcast cover art through the shared artwork loader", () => {
    const html = renderToString(
      <CoverCard
        item={{
          title: "Learning English",
          subtitle: "Podcast channel",
          coverGlyph: "LE",
          coverTone:
            "from-action-primary-bg/20 via-action-secondary-bg/20 to-status-info-fg/20",
          coverImage: "/api/podcast/feed/1/artwork?variant=thumb",
          sourceType: "podcast",
        }}
      />,
    );

    expect(html).toContain('data-podcast-artwork-queue="true"');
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

  it("uses aligned darker styles for normal cover badges", () => {
    const html = renderToString(
      <CoverCard
        item={{
          title: "Reading One",
          subtitle: "Article source",
          coverGlyph: "RO",
          coverTone:
            "from-action-primary-bg/20 via-action-secondary-bg/20 to-status-info-fg/20",
          coverImage: "https://example.com/reading.jpg",
          type: "Reading",
          chapterBadge: "Ch 1",
          progress: 42,
        }}
      />,
    );

    expect(classForText(html, "Reading")).toBe(classForText(html, "Ch 1"));
    expect(classForText(html, "Reading")).toContain("text-text-primary");
    expect(classForText(html, "42%")).toContain("text-text-primary");
  });
});
