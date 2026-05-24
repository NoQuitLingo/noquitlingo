import React, { act } from "react";
import { ScrollView } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native/pure";
import { describe, expect, it, vi } from "vitest";

import { ReadingLookupSheet } from "./ReadingLookupSheet";

describe("ReadingLookupSheet", () => {
  it("shows lookup rows and emits jump and delete actions", () => {
    const onJumpToSentence = vi.fn();
    const onDeleteItem = vi.fn();

    render(
      <ReadingLookupSheet
        visible={true}
        loadFailed={false}
        items={[
          {
            key: "id:1",
            id: 1,
            text: "clarity",
            sentence: "Focus on clarity.",
            sentenceIndex: 4,
            sourceId: "epub:book:1",
            createdAt: "2026-04-22T10:00:00.000Z",
            count: 2,
          },
        ]}
        onClose={vi.fn()}
        onJumpToSentence={onJumpToSentence}
        onDeleteItem={onDeleteItem}
      />,
    );

    expect(screen.getByText("clarity")).toBeTruthy();
    expect(screen.getByText("Focus on clarity.")).toBeTruthy();

    fireEvent.press(screen.getByTestId("lookup-jump-id:1"));
    fireEvent.press(screen.getByTestId("lookup-delete-id:1"));

    expect(onJumpToSentence).toHaveBeenCalledWith(4);
    expect(onDeleteItem).toHaveBeenCalledWith(
      expect.objectContaining({ key: "id:1" }),
    );
  });

  it("renders a stable empty state when no lookups exist", () => {
    render(
      <ReadingLookupSheet
        visible={true}
        loadFailed={true}
        items={[]}
        onClose={vi.fn()}
        onJumpToSentence={vi.fn()}
        onDeleteItem={vi.fn()}
      />,
    );

    expect(
      screen.getByText("Could not load lookup history right now."),
    ).toBeTruthy();
  });

  it("keeps the lookup list in a bounded scroll area with bottom padding", () => {
    const view = render(
      <ReadingLookupSheet
        visible={true}
        loadFailed={false}
        items={Array.from({ length: 12 }, (_, index) => ({
          key: `id:${index}`,
          id: index,
          text: `word ${index}`,
          sentence: `Sentence ${index}.`,
          sentenceIndex: index,
          sourceId: "epub:book:1",
          createdAt: "2026-04-22T10:00:00.000Z",
          count: 1,
        }))}
        onClose={vi.fn()}
        onJumpToSentence={vi.fn()}
        onDeleteItem={vi.fn()}
      />,
    );

    const scrollView = view.UNSAFE_getByType(ScrollView);

    expect(scrollView.props.style).toMatchObject({ flexShrink: 1 });
    expect(scrollView.props.contentContainerStyle).toMatchObject({
      paddingBottom: expect.any(Number),
    });
  });

  it("closes from a downward drag on the visible handle area", async () => {
    const onClose = vi.fn();
    render(
      <ReadingLookupSheet
        visible={true}
        loadFailed={false}
        items={[]}
        onClose={onClose}
        onJumpToSentence={vi.fn()}
        onDeleteItem={vi.fn()}
      />,
    );

    const dragArea = screen.getByTestId("lookup-drag-area");

    expect(dragArea.props.onStartShouldSetResponder()).toBe(true);
    expect(dragArea.props.onMoveShouldSetResponder({}, { dy: 24, dx: 2 })).toBe(
      true,
    );
    expect(typeof dragArea.props.onResponderMove).toBe("function");

    dragArea.props.onResponderMove({}, { dy: 48, dx: 0 });
    await act(async () => {
      dragArea.props.onResponderRelease({}, { dy: 120, dx: 0, vy: 0.2 });
    });

    const backdrop = screen.getByTestId("lookup-backdrop");
    expect(backdrop.props.pointerEvents).toBe("none");
    expect(backdrop.props.style).toMatchObject({
      backgroundColor: "transparent",
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("only mounts the sheet when visible is true", () => {
    const view = render(
      <ReadingLookupSheet
        visible={false}
        loadFailed={false}
        items={[]}
        onClose={vi.fn()}
        onJumpToSentence={vi.fn()}
        onDeleteItem={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("lookup-modal")).toBeNull();

    view.rerender(
      <ReadingLookupSheet
        visible={true}
        loadFailed={false}
        items={[]}
        onClose={vi.fn()}
        onJumpToSentence={vi.fn()}
        onDeleteItem={vi.fn()}
      />,
    );

    expect(screen.getByTestId("lookup-modal")).toBeTruthy();
  });

  it("uses no modal animation so the backdrop disappears immediately", () => {
    render(
      <ReadingLookupSheet
        visible={true}
        loadFailed={false}
        items={[]}
        onClose={vi.fn()}
        onJumpToSentence={vi.fn()}
        onDeleteItem={vi.fn()}
      />,
    );

    const modal = screen.getByTestId("lookup-modal");

    expect(modal.props.animationType).toBe("none");
  });
});
