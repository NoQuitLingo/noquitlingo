import React from "react";
import { fireEvent, screen } from "@testing-library/react-native/pure";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "../../test/renderWithProviders";
import {
  LookupSheetEmpty,
  LookupSheetLoadFailed,
  LookupSheetWithItems,
  TocSheetEmpty,
  TocSheetNested,
} from "./ReadingSheets.stories";

vi.mock("lucide-react-native", () => ({
  X: () => null,
}));

type StoryEntry = [string, { render: () => React.ReactElement }];

const lookupStories: StoryEntry[] = [
  ["with items", LookupSheetWithItems],
  ["empty", LookupSheetEmpty],
  ["load failed", LookupSheetLoadFailed],
];

const tocStories: StoryEntry[] = [
  ["nested", TocSheetNested],
  ["empty", TocSheetEmpty],
];

describe("ReadingSheets Storybook stories", () => {
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(performance.now()), 16),
    );
    vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  });

  afterAll(() => {
    // Discard the list's outstanding bootstrap frame before removing RAF.
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(lookupStories)(
    "unmounts lookup modal story %s when dismissed",
    (_name, story) => {
      renderWithProviders(story.render());

      expect(screen.getByTestId("lookup-modal")).toBeTruthy();

      fireEvent.press(screen.getByTestId("lookup-backdrop"));

      expect(screen.queryByTestId("lookup-modal")).toBeNull();

      fireEvent.press(screen.getByTestId("lookup-reopen"));

      expect(screen.getByTestId("lookup-modal")).toBeTruthy();
    },
  );

  it.each(tocStories)(
    "unmounts toc modal story %s when dismissed",
    (_name, story) => {
      renderWithProviders(story.render());

      expect(screen.getByTestId("toc-modal")).toBeTruthy();

      fireEvent.press(screen.getByTestId("toc-backdrop"));

      expect(screen.queryByTestId("toc-modal")).toBeNull();

      fireEvent.press(screen.getByTestId("toc-reopen"));

      expect(screen.getByTestId("toc-modal")).toBeTruthy();
    },
  );
});
