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
});
