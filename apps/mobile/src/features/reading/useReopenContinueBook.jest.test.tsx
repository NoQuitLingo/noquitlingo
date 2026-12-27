import { act, renderHook } from "@testing-library/react-native";
import { focusManager } from "@tanstack/react-query";
import { reopenContinueBook } from "@noquitlingo/shared";
import { useReopenContinueBook } from "./useReopenContinueBook";

let mockFocused = true;
jest.mock("expo-router", () => ({ useIsFocused: () => mockFocused }));
jest.mock("@noquitlingo/shared", () => ({
  reopenContinueBook: jest.fn(async () => undefined),
}));

const chapter = "epub:book@u8:7";
afterEach(() => {
  mockFocused = true;
  jest.clearAllMocks();
  focusManager.setFocused(undefined);
});

it("only reopens a presented chapter, once per visit even across refocus and refresh", () => {
  mockFocused = false;
  const visit = (sourceId?: string, key = chapter) => ({ sourceId, key });
  const view = renderHook(
    ({ sourceId, key }) => useReopenContinueBook(sourceId, "reading", key),
    { initialProps: visit(chapter) },
  );
  act(() => focusManager.setFocused(false));
  mockFocused = true;
  view.rerender(visit(chapter));
  view.rerender(visit());
  act(() => focusManager.setFocused(true));
  expect(reopenContinueBook).not.toHaveBeenCalled();
  view.rerender(visit(chapter));
  expect(reopenContinueBook).toHaveBeenCalledWith(chapter);
  mockFocused = false;
  view.rerender(visit());
  mockFocused = true;
  view.rerender(visit(chapter));
  expect(reopenContinueBook).toHaveBeenCalledTimes(1);
  view.rerender(visit(chapter, `${chapter}:continue:2`));
  expect(reopenContinueBook).toHaveBeenCalledTimes(2);
});

it("ignores missing and non-EPUB study content and accepts a new chapter", () => {
  const view = renderHook(
    ({ sourceId }: { sourceId?: string }) =>
      useReopenContinueBook(sourceId, "sentence_study"),
    { initialProps: {} },
  );
  view.rerender({ sourceId: "plain_text:notes:1" });
  expect(reopenContinueBook).not.toHaveBeenCalled();
  view.rerender({ sourceId: chapter });
  view.rerender({ sourceId: "epub:book@u8:9" });
  expect(jest.mocked(reopenContinueBook).mock.calls).toEqual([
    [chapter],
    ["epub:book@u8:9"],
  ]);
});
