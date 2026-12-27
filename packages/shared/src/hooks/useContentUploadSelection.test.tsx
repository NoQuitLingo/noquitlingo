// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "@noquitlingo/api";
import { useContentUploadSelection } from "./useContentUploadSelection";

type Source = { name: string; grant: object };
type SelectionProps = { scope: string | null; comicsEnabled?: boolean };
const source = (name: string): Source => ({ name, grant: {} });
let epoch: number;
beforeEach(() => {
  epoch = 0;
  vi.spyOn(authService, "captureLocalAdmissionGuard").mockImplementation(() => {
    const captured = epoch;
    return () => captured === epoch;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function setup() {
  const confirmed = vi.fn();
  const view = renderHook(
    ({ scope, comicsEnabled = true }: SelectionProps) =>
      useContentUploadSelection<Source>({
        scopeKey: scope,
        comicsEnabled,
        onConfirmed: confirmed,
      }),
    { initialProps: { scope: "account-a" } as SelectionProps },
  );
  return { ...view, confirmed };
}

describe("content upload destination ownership", () => {
  it("submits unambiguous or explicit shelf selections without a chooser", () => {
    const { result, confirmed } = setup();
    const files = [
      source("pages.cbz"),
      source("notes.pdf"),
      source("chapter.mp3"),
    ];
    act(() => {
      expect(result.current.actions.request(files)).toEqual({
        accepted: 3,
        rejected: 0,
      });
    });
    expect(confirmed).toHaveBeenLastCalledWith([
      { source: files[0], destination: "comic" },
      { source: files[1], destination: "reading" },
      { source: files[2], destination: "audiobook" },
    ]);
    const epub = source("visual.epub");
    act(() => result.current.actions.request([epub], "comic"));
    expect(confirmed).toHaveBeenLastCalledWith([
      { source: epub, destination: "comic" },
    ]);
    expect(result.current.data.choices).toEqual([]);
  });

  it("requires all ambiguous destinations and publishes a batch only once", () => {
    const { result, confirmed } = setup();
    const files = [
      source("book.epub"),
      source("package.zip"),
      source("notes.pdf"),
    ];
    act(() => result.current.actions.request(files));
    expect(confirmed).not.toHaveBeenCalled();
    expect(
      result.current.data.choices.map((choice) => choice.selected),
    ).toEqual([null, null, "reading"]);
    expect(result.current.data.choices[0]).not.toHaveProperty("source");
    act(() => {
      result.current.actions.choose(0, "reading");
      result.current.actions.confirm();
    });
    expect(confirmed).not.toHaveBeenCalled();
    expect(result.current.data.canConfirm).toBe(false);
    act(() => result.current.actions.choose(1, "comic"));
    expect(result.current.data.canConfirm).toBe(true);
    act(() => {
      result.current.actions.confirm();
      result.current.actions.confirm();
    });
    expect(confirmed).toHaveBeenCalledExactlyOnceWith([
      { source: files[0], destination: "reading" },
      { source: files[1], destination: "comic" },
      { source: files[2], destination: "reading" },
    ]);
    expect(result.current.data.choices).toEqual([]);
  });

  it("never treats a later file selection as confirmation of the visible draft", () => {
    const { result, confirmed } = setup();
    act(() => result.current.actions.request([source("book.epub")]));
    act(() => result.current.actions.choose(0, "comic"));
    act(() => result.current.actions.request([source("notes.txt")]));
    act(() => result.current.actions.request([source("extra.cbz")]));
    expect(confirmed).not.toHaveBeenCalled();
    expect(result.current.data.choices).toHaveLength(2);
    act(() => result.current.actions.cancel());
    expect(result.current.data.choices).toEqual([]);
    expect(confirmed).not.toHaveBeenCalled();
  });

  it("rejects incompatible explicit destinations and invalid radio values", () => {
    const { result, confirmed } = setup();
    act(() => {
      expect(
        result.current.actions.request(
          [source("audio.mp3"), source("notes.txt")],
          "comic",
        ),
      ).toEqual({ accepted: 0, rejected: 2 });
      result.current.actions.request([source("book.epub")]);
      result.current.actions.choose(0, "audiobook");
      result.current.actions.confirm();
    });
    expect(result.current.data.choices[0]?.selected).toBeNull();
    expect(confirmed).not.toHaveBeenCalled();
  });

  it("retires a Comic draft and keeps EPUB and ZIP eligible for the remaining libraries", () => {
    const { result, rerender, confirmed } = setup();
    const files = [
      source("book.epub"),
      source("bundle.zip"),
      source("comic.cbz"),
    ];
    act(() => result.current.actions.request(files));
    act(() => result.current.actions.choose(0, "comic"));
    const confirmOldDraft = result.current.actions.confirm;

    rerender({ scope: "account-a", comicsEnabled: false });
    act(() => confirmOldDraft());
    expect(result.current.data.choices).toEqual([]);
    expect(confirmed).not.toHaveBeenCalled();

    act(() => {
      expect(result.current.actions.request(files, "comic")).toEqual({
        accepted: 0,
        rejected: 3,
      });
      expect(result.current.actions.request(files)).toEqual({
        accepted: 2,
        rejected: 1,
      });
    });
    expect(confirmed).toHaveBeenCalledExactlyOnceWith([
      { source: files[0], destination: "reading" },
      { source: files[1], destination: "audiobook" },
    ]);
  });

  it("retires all captured actions on account A to B to A, including cancel", () => {
    const { result, rerender, confirmed } = setup();
    act(() => result.current.actions.request([source("private.epub")]));
    const retired = result.current.actions;
    rerender({ scope: "account-b" });
    rerender({ scope: "account-a" });
    expect(result.current.data.choices).toEqual([]);
    act(() => result.current.actions.request([source("current.epub")]));
    const currentId = result.current.data.choices[0]!.id;
    act(() => {
      expect(retired.request([source("late.cbz")])).toBeNull();
      retired.choose(currentId, "comic");
      retired.confirm();
      retired.cancel();
    });
    expect(result.current.data.choices).toMatchObject([
      { name: "current.epub", selected: null },
    ]);
    expect(confirmed).not.toHaveBeenCalled();
  });

  it("checks auth retirement before React rerenders, and releases choices on disable", () => {
    const { result, rerender, confirmed } = setup();
    act(() => result.current.actions.request([source("private.epub")]));
    epoch++;
    act(() => {
      result.current.actions.choose(0, "comic");
      result.current.actions.confirm();
      expect(result.current.actions.request([source("late.cbz")])).toBeNull();
    });
    rerender({ scope: null });
    expect(result.current.data.choices).toEqual([]);
    expect(confirmed).not.toHaveBeenCalled();
  });

  it("ignores native picker callbacks retained past unmount", () => {
    const { result, unmount, confirmed } = setup();
    const retired = result.current.actions;
    unmount();
    expect(retired.request([source("late.cbz")])).toBeNull();
    retired.cancel();
    retired.confirm();
    expect(confirmed).not.toHaveBeenCalled();
  });
});
