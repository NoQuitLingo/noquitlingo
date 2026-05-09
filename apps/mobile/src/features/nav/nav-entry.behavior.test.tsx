import React from "react";
import { describe, expect, it, vi } from "vitest";

import { fireEvent, screen } from "@testing-library/react-native/pure";

import { NoHistoryTaskHero } from "../../components/nav/NavCards";
import { renderWithProviders } from "../../test/renderWithProviders";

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

describe("mobile nav entry behavior", () => {
  it("routes quick-start actions through visible no-history controls", () => {
    const onStartReading = vi.fn();
    const onStartPodcast = vi.fn();
    const onStartAudiobook = vi.fn();
    const onOpenDiscover = vi.fn();

    renderWithProviders(
      <NoHistoryTaskHero
        onStartReading={onStartReading}
        onStartPodcast={onStartPodcast}
        onStartAudiobook={onStartAudiobook}
        onOpenDiscover={onOpenDiscover}
      />,
    );

    fireEvent.press(screen.getByText("Start Reading"));
    fireEvent.press(screen.getByText("Start Podcast"));
    fireEvent.press(screen.getByText("Start Audiobook"));
    fireEvent.press(screen.getByText("Find something to learn"));

    expect(onStartReading).toHaveBeenCalledTimes(1);
    expect(onStartPodcast).toHaveBeenCalledTimes(1);
    expect(onStartAudiobook).toHaveBeenCalledTimes(1);
    expect(onOpenDiscover).toHaveBeenCalledTimes(1);
  });
});
