import React from "react";
import { describe, expect, it, vi } from "vitest";

import { fireEvent, screen } from "@testing-library/react-native/pure";

import { NoHistoryTaskHero } from "../../components/nav/NavCards";
import { renderWithProviders } from "../../test/renderWithProviders";

vi.mock("lucide-react-native", () => ({
  ArrowRight: () => null,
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

    renderWithProviders(
      <NoHistoryTaskHero
        actions={[
          { id: "reading", label: "Start Reading", onPress: onStartReading },
          { id: "podcast", label: "Start Podcast", onPress: onStartPodcast },
          {
            id: "audiobook",
            label: "Start Audiobook",
            onPress: onStartAudiobook,
          },
        ]}
      />,
    );

    fireEvent.press(screen.getByText("Start Reading"));
    fireEvent.press(screen.getByText("Start Podcast"));
    fireEvent.press(screen.getByText("Start Audiobook"));

    expect(onStartReading).toHaveBeenCalledTimes(1);
    expect(onStartPodcast).toHaveBeenCalledTimes(1);
    expect(onStartAudiobook).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Find something to learn")).toBeNull();
  });

  it("renders setup copy from descriptor props", () => {
    const onFindPodcasts = vi.fn();

    renderWithProviders(
      <NoHistoryTaskHero
        title="Add a source to start learning"
        description="Choose a reading source, podcast, audiobook, PDF, or comic. Your sessions will appear here after you start."
        actions={[
          {
            id: "podcast-search",
            label: "Find Podcasts",
            onPress: onFindPodcasts,
            variant: "primary",
          },
        ]}
      />,
    );

    expect(screen.getByText("Add a source to start learning")).toBeTruthy();
    expect(screen.getByText(/Choose a reading source/)).toBeTruthy();
    fireEvent.press(screen.getByText("Find Podcasts"));
    expect(onFindPodcasts).toHaveBeenCalledTimes(1);
  });
});
