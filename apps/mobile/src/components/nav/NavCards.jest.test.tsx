import React from "react";
import { render, screen } from "@testing-library/react-native";

import { CoverCard, MiniCoverStack } from "./NavCards";

jest.mock("../../utils/navHelpers", () => ({
  buildImageSource: (uri: string) => ({ uri }),
  isProtectedAssetUrl: () => false,
  withTone: (index: number) => ({
    base: `base-${index}`,
    orb: `orb-${index}`,
  }),
}));

jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    ArrowRight: Icon,
    BookOpen: Icon,
    FileText: Icon,
    Headphones: Icon,
    Images: Icon,
    Radio: Icon,
  };
});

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
        coverImage="https://example.com/dragon-ball.jpg"
        toneIndex={0}
        typeLabel="EPUB"
        problemLabel="FAILED"
      />,
    );

    expect(screen.getByText("FAILED")).toBeTruthy();
  });

  it("uses the shared generated cover for audio cards without artwork", () => {
    render(
      <CoverCard
        title="Audio One"
        subtitle="Audiobook source"
        coverGlyph="AO"
        toneIndex={1}
        typeLabel="AUDIOBOOK"
      />,
    );

    expect(screen.getByLabelText("Generated cover for Audio One, Audio")).toBeTruthy();
  });
});
