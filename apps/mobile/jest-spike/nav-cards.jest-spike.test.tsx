import React from "react";
import { render, screen } from "@testing-library/react-native";

import { CoverCard } from "../src/components/nav/NavCards";

jest.mock("../src/utils/navHelpers", () => ({
  withTone: (index: number) => ({
    base: `base-${index}`,
    orb: `orb-${index}`,
  }),
}));

jest.mock("../src/features/sources/sourceCoverImage", () => ({
  buildSourceCoverImageSource: () => null,
}));

describe("Jest spike RNTL rendering", () => {
  it("renders a simple React Native component", () => {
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
