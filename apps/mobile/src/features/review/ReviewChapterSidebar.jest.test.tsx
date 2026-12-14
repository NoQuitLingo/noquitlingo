import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import type { ReviewWorkspaceEntry } from "@lumoralingo/api";
import { ReviewChapterSidebar } from "./ReviewChapterSidebar";

jest.mock("../reading/native/ReadingDrawer", () => ({
  ReadingDrawer: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

it("keeps Mark Known separate from selecting and closing an agenda row", () => {
  const word: ReviewWorkspaceEntry = {
    id: "word",
    kind: "word",
    material_status: "canonical",
    text: "fragile",
    context: "A fragile box.",
    task: {
      learning_language: "en",
      kind: "reading_target",
      key: "target:1",
      item_id: "1",
      source_id: "book",
      unit_id: "chapter",
      eligible: true,
      cycle: 0,
    },
  };
  const sentence: ReviewWorkspaceEntry = {
    ...word,
    id: "sentence",
    kind: "sentence",
    text: word.context,
    task: { ...word.task, key: "target:2", item_id: "2" },
  };
  const onMarkKnown = jest.fn();
  const onSelect = jest.fn();
  const onClose = jest.fn();
  render(
    <ReviewChapterSidebar
      visible
      title="Chapter 1"
      items={[word, sentence]}
      selectedId={word.id}
      busy={false}
      isLoading={false}
      error={null}
      hasMore={false}
      onMarkKnown={onMarkKnown}
      onSelect={onSelect}
      onClose={onClose}
      onRetry={jest.fn()}
      onLoadMore={jest.fn()}
    />,
  );
  expect(screen.getAllByRole("button", { name: /Mark Known/ })).toHaveLength(1);
  fireEvent.press(screen.getByRole("button", { name: /Mark Known.*fragile/ }));
  expect(onMarkKnown).toHaveBeenCalledWith("fragile");
  expect(onSelect).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();

  fireEvent.press(screen.getByRole("button", { selected: true }));
  expect(onSelect).toHaveBeenCalledWith(word);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onMarkKnown).toHaveBeenCalledTimes(1);
});
