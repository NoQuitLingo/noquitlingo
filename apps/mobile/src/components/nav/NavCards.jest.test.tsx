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

    expect(screen.queryByText("AB")).toBeNull();
    expect(screen.queryByText("AS")).toBeNull();
  });

  it("can hide the type badge without hiding a problem badge", () => {
    render(
      <CoverCard
        title="Dragon Ball Volume 1"
        subtitle="Local EPUB Library"
        coverGlyph="DB"
        coverImage="https://example.com/dragon-ball.jpg"
        toneIndex={0}
        typeLabel="COMIC"
        showTypeLabel={false}
        problemLabel="FAILED"
      />,
    );

    expect(screen.getByText("FAILED")).toBeTruthy();
    expect(screen.queryByText("COMIC")).toBeNull();
  });

  it("keeps the comic fallback artwork when the format is EPUB", () => {
    render(
      <CoverCard
        title="Panels"
        subtitle="EPUB"
        coverGlyph="PA"
        toneIndex={1}
        typeLabel="COMIC"
        formatBadge="EPUB"
        showTypeLabel={false}
      />,
    );

    expect(
      screen.getByLabelText("Generated cover for Panels, Comic"),
    ).toBeTruthy();
    expect(screen.getByText("EPUB")).toBeVisible();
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

    expect(
      screen.getByLabelText("Generated cover for Audio One, Audio"),
    ).toBeTruthy();
    expect(screen.queryByText("AO")).toBeNull();
  });

  it("shows content type, chapter and progress on cover cards", () => {
    render(
      <CoverCard
        title="Reading One"
        subtitle="Article source"
        coverGlyph="RO"
        coverImage="https://example.com/reading.jpg"
        toneIndex={1}
        typeLabel="READING"
        chapterBadge="CH 1"
        progress={42}
      />,
    );

    expect(screen.getByText("READING")).toBeVisible();
    expect(screen.getByText("CH 1")).toBeVisible();
    expect(screen.getByText("42%")).toBeVisible();
  });
});
