import React from "react";
import { describe, expect, it, vi } from "vitest";

import { fireEvent, screen } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";
import { ReadingLookupSheet } from "./ReadingLookupSheet";
import type { ReadingLookupItem } from "../lookupItems";

vi.mock("lucide-react-native", () => ({
  X: () => null,
}));

describe("ReadingLookupSheet behavior", () => {
  it("jumps, deletes, and closes through visible sheet controls", () => {
    const item: ReadingLookupItem = {
      key: "word:focus:12",
      text: "focus",
      sentence: "Focus on the key phrase.",
      sentenceIndex: 12,
      sourceId: "epub:book:1",
      createdAt: "2026-05-09T00:00:00.000Z",
      count: 2,
    };
    const onClose = vi.fn();
    const onJumpToSentence = vi.fn();
    const onDeleteItem = vi.fn();

    renderWithProviders(
      <ReadingLookupSheet
        visible={true}
        items={[item]}
        loadFailed={false}
        onClose={onClose}
        onJumpToSentence={onJumpToSentence}
        onDeleteItem={onDeleteItem}
      />,
    );

    expect(screen.getByText("Lookups")).toBeTruthy();
    expect(screen.getByText("focus")).toBeTruthy();
    expect(
      screen.getByLabelText("Return to focus in the reading"),
    ).toBeTruthy();
    expect(
      screen.getByLabelText("Remove focus from lookup history"),
    ).toBeTruthy();
    expect(screen.getByLabelText("Close lookups")).toBeTruthy();

    fireEvent.press(screen.getByTestId("lookup-jump-word:focus:12"));
    expect(onJumpToSentence).toHaveBeenCalledWith(12, "epub:book:1");

    fireEvent.press(screen.getByTestId("lookup-delete-word:focus:12"));
    expect(onDeleteItem).toHaveBeenCalledWith(item);

    fireEvent.press(screen.getByTestId("lookup-backdrop"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows a recoverable empty state when lookup history cannot load", () => {
    const onClose = vi.fn();
    const onRetry = vi.fn();

    renderWithProviders(
      <ReadingLookupSheet
        visible={true}
        items={[]}
        loadFailed={true}
        onClose={onClose}
        onJumpToSentence={vi.fn()}
        onDeleteItem={vi.fn()}
        onRetry={onRetry}
      />,
    );

    expect(
      screen.getByText("We couldn't load your lookups. Try again."),
    ).toBeTruthy();

    fireEvent.press(screen.getByTestId("lookup-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByTestId("lookup-backdrop"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
