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

const touch = { nativeEvent: { pageX: 20, pageY: 20 } };
const advance = (ms: number) => act(() => jest.advanceTimersByTime(ms));

function tapPracticePhrase() {
  const token = screen.getByText("stone");
  fireEvent(token, "pressIn", touch);
  fireEvent(token, "pressOut", touch);
  fireEvent.press(token, touch);
  advance(100);
}

beforeEach(() => mobileMMKV.clearAll());

afterEach(() => jest.useRealTimers());

it("records the first display before dismissal and allows the guide to be reopened", () => {
  const reader = render(<Reader ready={false} />);
  expect(screen.queryByTestId("reading-guide")).toBeNull();

  reader.rerender(<Reader />);
  expect(
    screen.getByLabelText("A lantern lit the stone bridge."),
  ).toBeVisible();
  fireEvent(screen.getByTestId("reading-guide"), "show");
  reader.unmount();

  render(<Reader />);
  expect(screen.queryByTestId("reading-guide")).toBeNull();
  pressButton("Open reading guide");
  expect(
    screen.getByLabelText("A lantern lit the stone bridge."),
  ).toBeVisible();
  pressButton("Skip");
  expect(screen.queryByTestId("reading-guide")).toBeNull();
});

it("practices both marker modes and WordWise, then returns to reading when More closes", () => {
  jest.useFakeTimers();
  render(<Reader />);

  pressButton("Toggle wordbook highlights");
  tapPracticePhrase();
  expect(screen.getByRole("header", { name: "stone bridge" })).toBeVisible();
  pressButton("Close dictionary");
  advance(500);

  pressButton("Marker mode off");
  tapPracticePhrase();
  expect(screen.queryByRole("header", { name: "stone bridge" })).toBeNull();
  expect(screen.getByText("Hold “stone bridge” to look it up.")).toBeVisible();

  const token = screen.getByText("stone");
  fireEvent(token, "pressIn", touch);
  advance(500);
  fireEvent(token, "longPress", touch);
  fireEvent(token, "pressOut", touch);
  expect(screen.getByRole("header", { name: "stone bridge" })).toBeVisible();
  pressButton("Close dictionary");
  tapPracticePhrase();
  tapPracticePhrase();

  const wordWise = "Show WordWise hints";
  expect(
    screen.getByRole("button", { name: wordWise, selected: false }),
  ).toBeVisible();
  pressButton(wordWise);
  expect(
    screen.getByRole("button", { name: wordWise, selected: true }),
  ).toBeVisible();
  pressButton(wordWise);
  expect(
    screen.getByRole("button", { name: wordWise, selected: false }),
  ).toBeVisible();
  pressButton(wordWise);

  pressButton("Reader actions");
  expect(screen.getByRole("button", { name: "Reading guide" })).toBeVisible();
  pressButton("Close");
  expect(screen.getByTestId("reading-guide")).toBeVisible();
  fireEvent(screen.getByTestId("reader-actions-sheet"), "accessibilityEscape");
  expect(screen.queryByTestId("reading-guide")).toBeNull();
  expect(screen.getByText("Original chapter")).toBeVisible();
});
