import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";

import NavNoHistoryTaskHero from "./NavNoHistoryTaskHero";

describe("NavNoHistoryTaskHero", () => {
  it("renders task-first onboarding content", () => {
    const html = renderToString(
      <NavNoHistoryTaskHero
        actions={[
          { id: "reading", label: "Start Reading", onClick: () => undefined },
          { id: "podcast", label: "Start Podcast", onClick: () => undefined },
          {
            id: "audiobook",
            label: "Start Audiobook",
            onClick: () => undefined,
          },
        ]}
      />,
    );

    expect(html).toContain("Start your first 5-minute session");
    expect(html).toContain("Start Reading");
    expect(html).toContain("Start Podcast");
    expect(html).toContain("Start Audiobook");
  });

  it("marks no-history state for layout targeting", () => {
    const html = renderToString(
      <NavNoHistoryTaskHero
        actions={[
          { id: "reading", label: "Start Reading", onClick: () => undefined },
        ]}
      />,
    );

    expect(html).toContain('data-home-state="no-history"');
  });

  it("renders only direct start actions", () => {
    const html = renderToString(
      <NavNoHistoryTaskHero
        actions={[
          { id: "reading", label: "Start Reading", onClick: () => undefined },
          { id: "podcast", label: "Start Podcast", onClick: () => undefined },
        ]}
      />,
    );

    expect(html).toContain('data-intent-group="start"');
    expect(html).not.toContain('data-intent-group="discover"');
    expect(html).toContain("Quick actions");
    expect(html).not.toContain("Discover sources first");
    expect(html).not.toContain("Find something to learn");
  });

  it("uses collection-consistent surface styling", () => {
    const html = renderToString(
      <NavNoHistoryTaskHero
        actions={[
          { id: "reading", label: "Start Reading", onClick: () => undefined },
        ]}
      />,
    );

    expect(html).toContain("bg-surface-card/95");
    expect(html).not.toContain("from-surface-card");
  });

  it("renders setup-oriented copy and descriptor actions", () => {
    const html = renderToString(
      <NavNoHistoryTaskHero
        title="Add a source to start learning"
        description="Choose a reading source, podcast, audiobook, or comic. Your sessions will appear here after you start."
        actions={[
          {
            id: "podcast-search",
            label: "Find Podcasts",
            onClick: () => undefined,
            variant: "primary",
          },
          {
            id: "sources",
            label: "Open Sources",
            onClick: () => undefined,
          },
          {
            id: "visual-reading",
            label: "Open Visual Reading",
            onClick: () => undefined,
          },
        ]}
      />,
    );

    expect(html).toContain("Add a source to start learning");
    expect(html).toContain("Find Podcasts");
    expect(html).toContain("Open Sources");
    expect(html).toContain("Open Visual Reading");
  });
});
