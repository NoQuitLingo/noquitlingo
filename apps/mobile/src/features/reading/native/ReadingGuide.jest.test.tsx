import React from "react";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { Pressable, Text } from "react-native";
import type { NativeBottomSheetProps } from "../../../components/ui/NativeBottomSheet.types";
import { mobileMMKV } from "../../../lib/mmkvStorage";
import { renderWithProviders as render } from "../../../test/renderWithProviders";
import { ReadingGuide, useReadingGuide } from "./ReadingGuide";

jest.mock("lucide-react-native", () => ({
  BookOpen: () => null,
  ChevronLeft: () => null,
  ChevronRight: () => null,
  GraduationCap: () => null,
  Highlighter: () => null,
  Languages: () => null,
  List: () => null,
  MoreHorizontal: () => null,
  X: () => null,
  Zap: () => null,
}));

jest.mock("../../../components/DictionaryModal", () => {
  const { Pressable, Text } = jest.requireActual("react-native");
  return {
    DictionaryModal: ({
      visible,
      selectedWord,
      onClose,
    }: {
      visible: boolean;
      selectedWord: string;
      onClose: () => void;
    }) =>
      visible ? (
        <>
          <Text accessibilityRole="header">{selectedWord}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close dictionary"
            onPress={onClose}
          />
        </>
      ) : null,
  };
});

jest.mock("../../../components/ui/NativeBottomSheet", () => {
  const { View } = jest.requireActual("react-native");
  return {
    NativeBottomSheet: ({
      visible,
      onDismiss,
      children,
      testID,
    }: NativeBottomSheetProps) => (
      <View
        testID={testID ?? "reader-actions-sheet"}
        onAccessibilityEscape={onDismiss}
      >
        {visible ? children : null}
      </View>
    ),
  };
});

function Reader({ ready = true }: { ready?: boolean }) {
  const guide = useReadingGuide(ready);
  return (
    <>
      <Text>Original chapter</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open reading guide"
        onPress={guide.open}
      />
      {guide.visible ? (
        <ReadingGuide
          readerChromeState={{
            readerMode: "prose",
            showTextLearningControls: true,
            canUseSentenceTracker: true,
          }}
          hasContents={false}
          onDismiss={guide.dismiss}
        />
      ) : null}
    </>
  );
}

function pressButton(name: string) {
  fireEvent.press(screen.getByRole("button", { name }));
}

const highlights = "Toggle wordbook highlights";
const wordWise = "Show WordWise hints";
const showHighlightsInstruction =
  "Tap the first icon to show wordbook highlights.";
const lookupInstruction = "Tap “stone bridge” to look it up.";
const markInstruction = "Tap “stone bridge” to mark it and see a hint below.";
const holdInstruction = "Hold “stone bridge” to look it up.";
const showWordbookHintInstruction =
  "Show wordbook highlights to see a hint for “lantern” too.";
const hideWordWiseInstruction = "Turn WordWise off to hide hints.";
const touch = { nativeEvent: { pageX: 20, pageY: 20 } };
const advance = (ms: number) => act(() => jest.advanceTimersByTime(ms));

function tapPracticePhrase() {
  const token = screen.getByText("stone");
  fireEvent(token, "pressIn", touch);
  fireEvent(token, "pressOut", touch);
  fireEvent.press(token, touch);
  advance(100);
}

function holdPracticePhrase() {
  const token = screen.getByText("stone");
  fireEvent(token, "pressIn", touch);
  advance(500);
  fireEvent(token, "longPress", touch);
  fireEvent(token, "pressOut", touch);
}

async function practiceGlosses() {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(500);
  });
  // RNTL cannot measure native text. Assert the glosses supplied to the layout.
  return screen
    .queryAllByTestId(/^wordwise-measure-/, { includeHiddenElements: true })
    .map((probe) => probe.props.children)
    .sort();
}

beforeEach(() => mobileMMKV.clearAll());

afterEach(() => jest.useRealTimers());

it("records the first display before dismissal and allows the guide to be reopened", () => {
  const reader = render(<Reader ready={false} />);
  expect(screen.queryByTestId("reading-guide")).toBeNull();

  reader.rerender(<Reader />);
  expect(screen.getByText(showHighlightsInstruction)).toBeVisible();
  fireEvent(screen.getByTestId("reading-guide"), "show");
  reader.unmount();

  render(<Reader />);
  expect(screen.queryByTestId("reading-guide")).toBeNull();
  pressButton("Open reading guide");
  expect(screen.getByText(showHighlightsInstruction)).toBeVisible();
  pressButton("Skip");
  expect(screen.queryByTestId("reading-guide")).toBeNull();
});

it("demonstrates wordbook highlights, lookup, marking and WordWise in order", async () => {
  jest.useFakeTimers();
  render(<Reader />);

  expect(screen.queryByText(lookupInstruction)).toBeNull();
  pressButton(highlights);
  expect(
    screen.getByText("Tap the first icon again to hide wordbook highlights."),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: highlights })).toHaveProp(
    "accessibilityState",
    { checked: true },
  );
  pressButton(highlights);
  expect(screen.getByRole("button", { name: highlights })).toHaveProp(
    "accessibilityState",
    { checked: false },
  );
  expect(screen.getByText(lookupInstruction)).toBeVisible();

  tapPracticePhrase();
  expect(screen.getByRole("header", { name: "stone bridge" })).toBeVisible();
  pressButton("Close dictionary");
  advance(500);
  expect(
    screen.getByText("Tap the second icon to turn on Marker mode."),
  ).toBeVisible();

  pressButton("Marker mode off");
  expect(screen.getByText(markInstruction)).toBeVisible();
  tapPracticePhrase();
  expect(screen.queryByRole("header", { name: "stone bridge" })).toBeNull();
  expect(screen.getByText(holdInstruction)).toBeVisible();
  expect(await practiceGlosses()).toEqual(["stone crossing"]);

  holdPracticePhrase();
  expect(screen.getByRole("header", { name: "stone bridge" })).toBeVisible();
  pressButton("Close dictionary");

  pressButton(wordWise);
  expect(screen.getByText(showWordbookHintInstruction)).toBeVisible();
  expect(await practiceGlosses()).toEqual(["stone crossing"]);
  pressButton(highlights);
  expect(await practiceGlosses()).toEqual(["small lamp", "stone crossing"]);

  pressButton("Marker mode on");
  tapPracticePhrase();
  advance(500);
  expect(screen.getByRole("header", { name: "stone bridge" })).toBeVisible();
  pressButton("Close dictionary");
  expect(screen.getByText(hideWordWiseInstruction)).toBeVisible();

  pressButton(wordWise);
  expect(await practiceGlosses()).toEqual([]);
  pressButton(wordWise);
  expect(await practiceGlosses()).toEqual(["small lamp", "stone crossing"]);

  tapPracticePhrase();
  tapPracticePhrase();
  expect(await practiceGlosses()).toEqual(["small lamp"]);
  pressButton("Reader actions");
  expect(screen.getByRole("button", { name: "Reading guide" })).toBeVisible();
  pressButton("Close");
  expect(screen.getByTestId("reading-guide")).toBeVisible();
  fireEvent(screen.getByTestId("reader-actions-sheet"), "accessibilityEscape");
  expect(screen.queryByTestId("reading-guide")).toBeNull();
  expect(screen.getByText("Original chapter")).toBeVisible();
});

it("keeps lookup and the other toggles available during wordbook practice", async () => {
  jest.useFakeTimers();
  render(<Reader />);

  tapPracticePhrase();
  expect(screen.getByRole("header", { name: "stone bridge" })).toBeVisible();
  pressButton("Close dictionary");
  expect(screen.getByText(showHighlightsInstruction)).toBeVisible();
  advance(500);

  pressButton(wordWise);
  pressButton("Marker mode off");
  tapPracticePhrase();
  expect(await practiceGlosses()).toEqual(["stone crossing"]);
  pressButton(highlights);
  pressButton(highlights);
  expect(
    screen.getByText("Tap the second icon to turn off Marker mode."),
  ).toBeVisible();

  pressButton("Marker mode on");
  expect(screen.getByText(lookupInstruction)).toBeVisible();
  tapPracticePhrase();
  advance(500);
  expect(screen.getByRole("header", { name: "stone bridge" })).toBeVisible();
  pressButton("Close dictionary");
  expect(screen.getByText(holdInstruction)).toBeVisible();

  holdPracticePhrase();
  pressButton("Close dictionary");
  expect(screen.getByText(showWordbookHintInstruction)).toBeVisible();
  pressButton(highlights);
  expect(screen.getByText(hideWordWiseInstruction)).toBeVisible();
});
