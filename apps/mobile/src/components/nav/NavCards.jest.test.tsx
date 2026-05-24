import React from "react";
import { render, screen } from "@testing-library/react-native";

import { CoverCard, MiniCoverStack } from "./NavCards";

jest.mock("../../utils/navHelpers", () => ({
  buildImageSource: (uri: string) => ({ uri }),
  withTone: (index: number) => ({
    base: `base-${index}`,
    orb: `orb-${index}`,
  }),
}));

describe("NavCards under Jest", () => {
  it("does not synthesize collection fallback covers when there are no sources", () => {
    render(<MiniCoverStack sources={[]} />);

    expect(screen.queryByText("VR")).toBeNull();
  });

  it("renders only actual source covers", () => {
    render(<MiniCoverStack sources={[{ toneIndex: 1, coverGlyph: "AB" }]} />);

    expect(screen.getByText("AB")).toBeTruthy();
    expect(screen.queryByText("AS")).toBeNull();
  });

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
