import React from "react";
import { Dimensions, StyleSheet } from "react-native";
import { FileWarning } from "lucide-react-native";
import { getPodcastPlayerArtworkSize } from "../../features/podcast/playerLayout";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react-native";
import { renderWithProviders } from "../../test/renderWithProviders";
import { AudiobookExperiencePreview } from "./AudiobookExperiencePreview";

jest.mock("lucide-react-native", () =>
  Object.fromEntries(
    [
      "BookOpen",
      "Check",
      "CheckCheck",
      "ChevronDown",
      "Download",
      "Eye",
      "FileText",
      "FileWarning",
      "Headphones",
      "ListMusic",
      "Pause",
      "Play",
      "RotateCw",
      "Rss",
      "SkipBack",
      "SkipForward",
      "Trash2",
      "X",
      "Gauge",
      "Minus",
      "Plus",
      "ChevronLeft",
      "ChevronRight",
      "ArrowLeft",
      "ArrowRight",
    ].map((name) => [name, () => null]),
  ),
);
// Expo's native host is not measured in Jest; keep the real sheet adapter but
// replace only the native host boundary for press/navigation behavior.
jest.mock("@expo/ui/community/bottom-sheet", () => {
  const React = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    __esModule: true,
    default: ({
      children,
      index,
    }: {
      children: React.ReactNode;
      index: number;
    }) => (index >= 0 ? React.createElement(View, null, children) : null),
  };
});
// Keep the parent/navigation tests independent of the rich transcript renderer.
// The actual native intensive header is tested separately.
jest.mock("./AudiobookIntensivePreview", () => {
  const { View, Text, Pressable } = require("react-native");
  return {
    AudiobookIntensivePreview: ({
      chapter,
      onOpenChapters,
      onBack,
    }: {
      chapter: number;
      onOpenChapters: () => void;
      onBack: () => void;
    }) => (
      <View>
        <Text>Studying chapter {chapter}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Chapters"
          onPress={onOpenChapters}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to listening"
          onPress={onBack}
        />
      </View>
    ),
  };
});
beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  cleanup();
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe("Mobile audiobook design review", () => {
  it("uses local square artwork and the actual Podcast inline speed control", () => {
    renderWithProviders(<AudiobookExperiencePreview />);
    const cover = screen.getByLabelText("Adventures of Huckleberry Finn cover");
    expect(cover.props.source).toBe(require("./assets/huckleberry-finn.jpg"));
    const artworkSize = getPodcastPlayerArtworkSize(Dimensions.get("window"));
    expect(
      StyleSheet.flatten(
        screen.getByTestId("normal-player-artwork").props.style,
      ),
    ).toMatchObject({ width: artworkSize, height: artworkSize });
    expect(StyleSheet.flatten(cover.props.style)).toMatchObject({
      width: "100%",
      height: "100%",
    });
    expect(screen.getByTestId("normal-player-body")).toBeTruthy();
    expect(screen.queryByText(/Simulate/)).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: /Playback speed/ }));
    expect(screen.getByTestId("playback-speed-inline-control")).toBeTruthy();
    fireEvent.press(screen.getByTestId("playback-speed-inline-increase"));
    expect(screen.getByText(/1.1x/)).toBeTruthy();
    act(() => jest.advanceTimersByTime(5000));
    expect(screen.queryByTestId("playback-speed-inline-control")).toBeNull();
  });

  it("keeps download actions aligned and errors/retries on individual chapter rows", () => {
    renderWithProviders(
      <AudiobookExperiencePreview
        initialScreen="library"
        initialDownloadFailure
      />,
    );
    expect(screen.queryByText(/Some chapters couldn’t/)).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Chapters" }));
    const sheet = within(screen.getByTestId("audiobook-chapters-sheet"));
    for (const number of [1, 4])
      expect(
        StyleSheet.flatten(
          sheet.getByTestId(`download-slot-${number}`).props.style,
        ),
      ).toMatchObject({ width: 44, height: 44 });
    fireEvent.press(
      sheet.getByRole("button", { name: "Retry download for chapter 4" }),
    );
    expect(
      within(sheet.getByTestId("chapter-row-4")).getByText(
        "Waiting to download",
      ),
    ).toBeTruthy();
    expect(
      within(sheet.getByTestId("chapter-row-5")).getByText("Download failed"),
    ).toBeTruthy();
    fireEvent.press(
      sheet.getByRole("button", { name: "Play chapter 2: Our Gang" }),
    );
    expect(screen.queryByTestId("audiobook-chapters-sheet")).toBeNull();
    expect(screen.getByText("Audiobooks")).toBeTruthy();
  });

  it("distinguishes failed transcription with a document warning and retry action", () => {
    renderWithProviders(
      <AudiobookExperiencePreview initialTranscript="failed" />,
    );
    expect(screen.UNSAFE_getByType(FileWarning)).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Retry transcript" }));
    expect(
      screen.getByRole("button", { name: "Transcribing…" }),
    ).toBeDisabled();
  });

  it("normalizes mismatched audio to Generate transcript without developer controls", () => {
    renderWithProviders(
      <AudiobookExperiencePreview initialTranscript="mismatch" />,
    );
    expect(screen.queryByText(/Prepare matching|Update transcript/)).toBeNull();
    fireEvent.press(
      screen.getByRole("button", { name: "Generate transcript" }),
    );
    expect(
      screen.getByRole("button", { name: "Transcribing…" }),
    ).toBeDisabled();
    expect(screen.queryByText(/Simulate/)).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Play" }));
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
  });

  it("switches study chapters and returns to Book Details, without mounting another transport", () => {
    renderWithProviders(<AudiobookExperiencePreview initialScreen="book" />);
    fireEvent.press(screen.getByTestId("transcript-action-1"));
    expect(screen.getByText("Studying chapter 1")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Expand player" })).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Chapters" }));
    const sheet = within(screen.getByTestId("audiobook-chapters-sheet"));
    expect(
      sheet.getByRole("button", {
        name: "Study chapter 4: The Hair-ball Oracle",
      }),
    ).toBeDisabled();
    fireEvent.press(
      sheet.getByRole("button", { name: "Study chapter 2: Our Gang" }),
    );
    expect(screen.getByText("Studying chapter 2")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Back to listening" }));
    expect(screen.getByText("Audiobook details")).toBeTruthy();
  });

  it("keeps subscription confirmation dimensions stable and does not open a modal", () => {
    renderWithProviders(<AudiobookExperiencePreview initialScreen="book" />);
    const group = screen.getByTestId("unsubscribe-confirmation");
    const before = StyleSheet.flatten(group.props.style);
    const subscription = screen.getByRole("button", {
      name: "Unsubscribe from audiobook",
    });
    const buttonBefore = StyleSheet.flatten(subscription.props.style);
    fireEvent.press(subscription);
    expect(screen.queryByText("Book options")).toBeNull();
    expect(screen.queryByTestId("audiobook-chapters-sheet")).toBeNull();
    expect(
      StyleSheet.flatten(
        screen.getByTestId("unsubscribe-confirmation").props.style,
      ),
    ).toEqual(before);
    expect(
      StyleSheet.flatten(
        screen.getByRole("button", { name: "Confirm unsubscribe" }).props.style,
      ),
    ).toMatchObject({ width: buttonBefore.width, height: buttonBefore.height });
    expect(
      // Jest does not run native measureInWindow; device checks verify placement.
      StyleSheet.flatten(
        screen.getByTestId("unsubscribe-hint", { includeHiddenElements: true })
          .props.style,
      ),
    ).toMatchObject({ position: "absolute" });
    expect(
      within(group).queryByTestId("unsubscribe-hint", {
        includeHiddenElements: true,
      }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Confirm unsubscribe" }).props
        .accessibilityHint,
    ).toContain("Downloads, progress, and learning history stay");
    fireEvent.press(
      screen.getByLabelText("Cancel unsubscribe", {
        includeHiddenElements: true,
      }),
    );
    expect(
      screen.getByRole("button", { name: "Unsubscribe from audiobook" }),
    ).toBeTruthy();
    fireEvent.press(
      screen.getByRole("button", { name: "Unsubscribe from audiobook" }),
    );
    fireEvent.press(
      screen.getByRole("button", { name: "Confirm unsubscribe" }),
    );
    expect(screen.getByText(/Not subscribed/)).toBeTruthy();
    expect(screen.getByText(/3 chapters downloaded/)).toBeTruthy();
  });

  it("manages downloads inside Chapters and disarms removal when the sheet closes", () => {
    renderWithProviders(<AudiobookExperiencePreview />);
    fireEvent.press(
      screen.getByRole("button", { name: "Manage downloaded chapters" }),
    );
    let sheet = within(screen.getByTestId("audiobook-chapters-sheet"));
    fireEvent.press(sheet.getByRole("button", { name: "Remove downloads" }));
    expect(sheet.getByText("3 of 43 chapters on this device")).toBeTruthy();
    fireEvent.press(sheet.getByRole("button", { name: "Close chapters" }));
    expect(screen.queryByText("Downloads")).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Chapters" }));
    sheet = within(screen.getByTestId("audiobook-chapters-sheet"));
    expect(
      sheet.queryByRole("button", { name: "Confirm remove downloads" }),
    ).toBeNull();
    fireEvent.press(sheet.getByRole("button", { name: "Remove downloads" }));
    fireEvent.press(
      sheet.getByRole("button", { name: "Confirm remove downloads" }),
    );
    expect(sheet.getByText("0 of 43 chapters on this device")).toBeTruthy();
    fireEvent.press(sheet.getByRole("button", { name: "Close chapters" }));
    fireEvent.press(
      screen.getByRole("button", { name: "Open audiobook details" }),
    );
    expect(
      screen.getByRole("button", { name: "Unsubscribe from audiobook" }),
    ).toBeTruthy();
  });

  it("keeps subscription, play, download, and removal in one Book toolbar", () => {
    renderWithProviders(<AudiobookExperiencePreview initialScreen="book" />);
    const toolbar = screen.getByTestId("audiobook-book-actions");
    expect(StyleSheet.flatten(toolbar.props.style)).toMatchObject({
      flexDirection: "row",
      alignItems: "center",
    });
    for (const name of [
      "Unsubscribe from audiobook",
      "Continue listening",
      "Download book",
      "Remove downloads",
    ]) {
      expect(within(toolbar).getByRole("button", { name })).toBeTruthy();
    }
    const download = within(toolbar).getByRole("button", {
      name: "Download book",
    });
    expect(within(download).queryByText("Download book")).toBeNull();
  });

  it("downloads from Book Details without navigating to another page", () => {
    renderWithProviders(<AudiobookExperiencePreview initialScreen="book" />);
    fireEvent.press(screen.getByRole("button", { name: "Download book" }));
    expect(screen.getByText("Audiobook details")).toBeTruthy();
    expect(screen.queryByText("Downloads")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Cancel unfinished downloads" }),
    ).toBeTruthy();
  });

  it("uses identical plain skip targets around Play", () => {
    renderWithProviders(<AudiobookExperiencePreview />);
    const back = StyleSheet.flatten(
      screen.getByRole("button", { name: "Skip back 15 seconds" }).props.style,
    );
    const forward = StyleSheet.flatten(
      screen.getByRole("button", { name: "Skip forward 30 seconds" }).props
        .style,
    );
    expect(back).toEqual(forward);
    expect(back).toMatchObject({
      width: 56,
      height: 56,
      alignItems: "center",
      justifyContent: "center",
    });
    expect(back.borderWidth).toBeUndefined();
  });

  it("keeps offline actions bounded to downloaded audio and saved transcripts", () => {
    renderWithProviders(
      <AudiobookExperiencePreview
        initialScreen="library"
        initialSheet="chapters"
        offline
      />,
    );
    const sheet = within(screen.getByTestId("audiobook-chapters-sheet"));
    expect(
      sheet.getByRole("button", { name: "Download chapter 4" }),
    ).toBeDisabled();
    expect(sheet.getByTestId("transcript-action-4")).toBeDisabled();
    expect(sheet.getByTestId("transcript-action-1")).not.toBeDisabled();
  });
});
