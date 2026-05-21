import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import MarqueeDiscoverRail from "./MarqueeDiscoverRail";

describe("MarqueeDiscoverRail", () => {
  it("renders heading", () => {
    const html = renderToString(
      <MarqueeDiscoverRail
        readingSources={[]}
        audiobookSources={[]}
        podcastSources={[]}
        onSubscribe={async () => undefined}
      />,
    );
    expect(html).toContain("Start here");
  });

  it("marks discover source as subscribed when source id is provided", () => {
    const html = renderToString(
      <MarqueeDiscoverRail
        readingSources={[
          {
            source_id: "reading:es",
            source_type: "reading",
            title: "Spanish Reader",
            supports: ["reading"],
          },
        ]}
        audiobookSources={[]}
        podcastSources={[]}
        subscribedDiscoverSourceIds={new Set(["reading:es"])}
        onSubscribe={async () => undefined}
      />,
    );

    expect(html).toContain(">Subscribed<");
    expect(html).not.toContain(">Subscribe<");
  });

  it("marks subscribe button as drag-exempt target", () => {
    const html = renderToString(
      <MarqueeDiscoverRail
        readingSources={[
          {
            source_id: "reading:en",
            source_type: "reading",
            title: "English Reader",
            supports: ["reading"],
          },
        ]}
        audiobookSources={[]}
        podcastSources={[]}
        onSubscribe={async () => undefined}
      />,
    );

    expect(html).toContain('data-stop-row-drag="true"');
  });

  it("does not mark overlay container as drag-exempt", () => {
    const html = renderToString(
      <MarqueeDiscoverRail
        readingSources={[
          {
            source_id: "reading:en",
            source_type: "reading",
            title: "English Reader",
            supports: ["reading"],
          },
        ]}
        audiobookSources={[]}
        podcastSources={[]}
        onSubscribe={async () => undefined}
      />,
    );

    expect(html).not.toContain(
      'data-stop-row-drag="true" class="absolute inset-0 flex flex-col justify-end',
    );
  });

  it("prevents text selection while dragging rows", () => {
    const html = renderToString(
      <MarqueeDiscoverRail
        readingSources={[
          {
            source_id: "reading:en",
            source_type: "reading",
            title: "English Reader",
            supports: ["reading"],
          },
        ]}
        audiobookSources={[]}
        podcastSources={[]}
        onSubscribe={async () => undefined}
      />,
    );

    expect(html).toContain("no-scrollbar overflow-x-auto select-none");
  });

  it("prefers discover source thumbnails over original cover urls", () => {
    const html = renderToString(
      <MarqueeDiscoverRail
        readingSources={[
          {
            source_id: "reading:en",
            source_type: "reading",
            title: "English Reader",
            supports: ["reading"],
            cover_url: "https://example.com/original.jpg",
            thumbnail_url: "https://example.com/thumb.webp",
          } as any,
        ]}
        audiobookSources={[]}
        podcastSources={[]}
        onSubscribe={async () => undefined}
      />,
    );

    expect(html).toContain('src="https://example.com/thumb.webp"');
    expect(html).not.toContain('src="https://example.com/original.jpg"');
  });
});
