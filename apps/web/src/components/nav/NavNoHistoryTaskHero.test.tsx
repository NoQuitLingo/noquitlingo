import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";

import NavNoHistoryTaskHero from "./NavNoHistoryTaskHero";

describe("NavNoHistoryTaskHero", () => {
  it("renders task-first onboarding content", () => {
    const html = renderToString(
      <NavNoHistoryTaskHero
        onStartReading={() => undefined}
        onStartPodcast={() => undefined}
        onStartAudiobook={() => undefined}
        onOpenReadingOptions={() => undefined}
        onOpenPodcastOptions={() => undefined}
        onOpenAudiobookOptions={() => undefined}
      />,
    );

    expect(html).toContain("Start your first 5-minute session");
    expect(html).toContain("Choose source");
    expect(html).toContain("Pick mode");
    expect(html).toContain("Start session");
    expect(html).toContain("Start Reading");
    expect(html).toContain("Start Podcast");
    expect(html).toContain("Start Audiobook");
  });

  it("marks no-history state for layout targeting", () => {
    const html = renderToString(
      <NavNoHistoryTaskHero
        onStartReading={() => undefined}
        onStartPodcast={() => undefined}
        onStartAudiobook={() => undefined}
        onOpenReadingOptions={() => undefined}
        onOpenPodcastOptions={() => undefined}
        onOpenAudiobookOptions={() => undefined}
      />,
    );

    expect(html).toContain('data-home-state="no-history"');
  });

  it("separates start and discover intent groups", () => {
    const html = renderToString(
      <NavNoHistoryTaskHero
        onStartReading={() => undefined}
        onStartPodcast={() => undefined}
        onStartAudiobook={() => undefined}
        onOpenReadingOptions={() => undefined}
        onOpenPodcastOptions={() => undefined}
        onOpenAudiobookOptions={() => undefined}
      />,
    );

    expect(html).toContain('data-intent-group="start"');
    expect(html).toContain('data-intent-group="discover"');
    expect(html).toContain("Guide only");
    expect(html).toContain("Quick actions");
    expect(html).toContain("Discover Reading Sources");
  });

  it("uses collection-consistent surface styling", () => {
    const html = renderToString(
      <NavNoHistoryTaskHero
        onStartReading={() => undefined}
        onStartPodcast={() => undefined}
        onStartAudiobook={() => undefined}
        onOpenReadingOptions={() => undefined}
        onOpenPodcastOptions={() => undefined}
        onOpenAudiobookOptions={() => undefined}
      />,
    );

    expect(html).toContain("bg-bg-surface/95");
    expect(html).not.toContain("from-bg-surface");
  });
});
