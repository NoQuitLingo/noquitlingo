import React from "react";
import { render, screen } from "@testing-library/react-native/pure";
import { describe, expect, it, vi } from "vitest";

vi.stubGlobal("React", React);

vi.mock("lucide-react-native", () => ({
  ArrowRight: () => null,
  Compass: () => null,
}));

vi.mock("../../utils/navHelpers", () => ({
  buildImageSource: (uri: string) => ({ uri }),
  withTone: (index: number) => ({
    base: `base-${index}`,
    orb: `orb-${index}`,
  }),
}));

import { CoverCard, MiniCoverStack } from "./NavCards";

describe("MiniCoverStack", () => {
  it("does not synthesize collection fallback covers when there are no sources", () => {
    render(<MiniCoverStack sources={[]} />);

    expect(screen.queryByText("VR")).toBeNull();
  });

  it("renders only actual source covers instead of padding to three covers", () => {
    render(
      <MiniCoverStack
        sources={[
          {
            toneIndex: 1,
            coverGlyph: "AB",
          },
        ]}
      />,
    );

    expect(screen.getByText("AB")).toBeTruthy();
    expect(screen.queryByText("AS")).toBeNull();
  });
});

describe("CoverCard", () => {
  it("renders a failed badge when a problem label is provided", () => {
    render(
      <CoverCard
        title="Dragon Ball Volume 1"
        subtitle="Local EPUB Library"
        coverGlyph="DB"
        toneIndex={0}
        typeLabel="EPUB"
        problemLabel="FAILED"
      />,
    );

    expect(screen.getByText("FAILED")).toBeTruthy();
  });
});
