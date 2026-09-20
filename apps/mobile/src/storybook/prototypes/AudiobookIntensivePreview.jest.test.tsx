import React from "react";
import { StyleSheet } from "react-native";
import { act, cleanup, fireEvent, screen } from "@testing-library/react-native";
import { UnifiedPlayerSegmentRow } from "../../features/player/UnifiedPlayerPanels";
import { renderWithProviders } from "../../test/renderWithProviders";
import { AudiobookIntensivePreview } from "./AudiobookIntensivePreview";

jest.mock("lucide-react-native", () =>
  Object.fromEntries(
    [
      "Bookmark",
      "ListChecks",
      "ListMusic",
      "SkipBack",
      "SkipForward",
      "ChevronDown",
      "X",
      "Flag",
      "Play",
      "Pause",
      "Eye",
      "EyeOff",
      "ChevronLeft",
      "ChevronRight",
      "ArrowLeft",
      "ArrowRight",
    ].map((name) => [name, () => null]),
  ),
);
// Rich rows have their own tests; inspect the controller's visibility contract here.
jest.mock("../../features/player/UnifiedPlayerPanels", () => ({
  UnifiedPlayerSegmentRow: jest.fn(() => null),
  StudyBasketDrawerContent: () => null,
}));
afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});
it("exposes Chapters alongside the shared Show/Mask control in native Intensive", () => {
  const onOpenChapters = jest.fn();
  const onBack = jest.fn();
  renderWithProviders(
    <AudiobookIntensivePreview
      chapter={1}
      chapterTitle="Civilizing Huck"
      onBack={onBack}
      onOpenChapters={onOpenChapters}
    />,
  );
  const chapters = screen.getByRole("button", { name: "Chapters" });
  const show = screen.getByRole("button", { name: "Show" });
  expect(StyleSheet.flatten(chapters.props.style).height).toBe(36);
  expect(StyleSheet.flatten(show.props.style).height).toBe(36);
  expect(
    StyleSheet.flatten(
      screen.getByRole("button", { name: "Rewind 15 seconds" }).props.style,
    ),
  ).toEqual(
    StyleSheet.flatten(
      screen.getByRole("button", { name: "Forward 15 seconds" }).props.style,
    ),
  );
  fireEvent.press(chapters);
  expect(onOpenChapters).toHaveBeenCalledTimes(1);
  fireEvent.press(screen.getByRole("button", { name: "Back" }));
  expect(onBack).toHaveBeenCalledTimes(1);
});

it("defaults to masked sentences and exposes bookmarks only after revealing a sentence", () => {
  renderWithProviders(
    <AudiobookIntensivePreview
      chapter={1}
      chapterTitle="Civilizing Huck"
      onBack={() => {}}
      onOpenChapters={() => {}}
    />,
  );
  const rows = () =>
    jest
      .mocked(UnifiedPlayerSegmentRow)
      .mock.calls.slice(-3)
      .map(([props]) => props);
  expect(rows()).toHaveLength(3);
  for (const row of rows()) {
    expect(row.transcriptVisibility).toBe("mask");
    expect(row.transcriptRevealed).toBe(false);
    expect(row.onToggleBookmark).toBeUndefined();
  }
  const first = rows()[0];
  act(() => first.onPress(first.segment));
  expect(rows()[0].transcriptRevealed).toBe(true);
  expect(rows()[0].onToggleBookmark).toEqual(expect.any(Function));
  expect(rows()[1].onToggleBookmark).toBeUndefined();
  fireEvent.press(screen.getByRole("button", { name: "Show" }));
  expect(rows().every((row) => row.onToggleBookmark)).toBe(true);
  fireEvent.press(screen.getByRole("button", { name: "Mask" }));
  expect(rows().every((row) => !row.onToggleBookmark)).toBe(true);
});
