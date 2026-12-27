// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { useLayoutEffect, useRef } from "react";
import type { DictionarySourceSummary } from "@noquitlingo/api";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useDictionarySourceSelection } from "./useDictionarySourceSelection";

const sources = [
  {
    source_id: "free",
    display_name: "Free",
    kind: "free",
    status: "ready",
    capabilities: ["entry"],
    license: { redistributable: true },
  },
  {
    source_id: "local",
    display_name: "Local",
    kind: "custom",
    status: "ready",
    capabilities: ["entry"],
    license: { redistributable: false },
  },
  {
    source_id: "learner",
    display_name: "Learner",
    kind: "custom",
    status: "ready",
    capabilities: ["entry"],
    license: { redistributable: false },
  },
] as DictionarySourceSummary[];

describe("useDictionarySourceSelection", () => {
  it("preserves explicit empty selection and flushes disabling the final source", () => {
    vi.useFakeTimers();
    const updateSelection = vi.fn();
    const { result, rerender, unmount } = renderHook(
      ({ configured }: { configured: string[] | undefined }) =>
        useDictionarySourceSelection({
          sources,
          configuredSourceIds: configured,
          updateSelection,
        }),
      { initialProps: { configured: [] as string[] | undefined } },
    );
    expect(result.current.data.activeSourceIds).toEqual([]);
    rerender({ configured: ["free"] });
    expect(result.current.data.activeSourceIds).toEqual(["free"]);
    act(() => result.current.actions.setSourceEnabled("free", false));
    expect(result.current.data.activeSourceIds).toEqual([]);
    unmount();
    expect(updateSelection).toHaveBeenCalledExactlyOnceWith([]);
  });
  it("does not persist temporary unavailable source absence when editing a ready source", () => {
    vi.useFakeTimers();
    const updateSelection = vi.fn();
    const { result } = renderHook(() =>
      useDictionarySourceSelection({
        sources: [sources[0], { ...sources[1], status: "missing" }],
        configuredSourceIds: ["free", "local"],
        updateSelection,
      }),
    );
    act(() => result.current.actions.setSourceEnabled("free", false));
    act(() => vi.advanceTimersByTime(800));
    expect(updateSelection).toHaveBeenCalledExactlyOnceWith(["local"]);
    expect(result.current.data.activeSourceIds).toEqual([]);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("defaults to ready free sources and coalesces persisted changes", () => {
    vi.useFakeTimers();
    const updateSelection = vi.fn();
    const { result } = renderHook(() =>
      useDictionarySourceSelection({
        sources,
        configuredSourceIds: undefined,
        updateSelection,
      }),
    );

    expect(result.current.data.activeSourceIds).toEqual(["free"]);

    act(() => {
      result.current.actions.setSourceEnabled("local", true);
      result.current.actions.setSourceEnabled("learner", true);
    });

    expect(result.current.data.activeSourceIds).toEqual([
      "free",
      "local",
      "learner",
    ]);
    expect(updateSelection).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(800);
    });

    expect(updateSelection).toHaveBeenCalledTimes(1);
    expect(updateSelection).toHaveBeenCalledWith(["free", "local", "learner"]);
  });
  it.each([false, true])(
    "preserves pre-initialization input with initially loaded sources: %s",
    (initiallyLoaded) => {
      vi.useFakeTimers();
      const updateSelection = vi.fn();
      const { result, rerender } = renderHook(
        ({ loaded }) => {
          const selected = useRef(false);
          const model = useDictionarySourceSelection({
            sources: loaded ? sources : [],
            configuredSourceIds: undefined,
            updateSelection,
          });
          useLayoutEffect(() => {
            if (loaded && !selected.current) {
              selected.current = true;
              model.actions.setSourceEnabled("local", true);
            }
          }, [loaded, model.actions]);
          return model;
        },
        { initialProps: { loaded: initiallyLoaded } },
      );
      if (!initiallyLoaded) rerender({ loaded: true });
      expect(result.current.data.activeSourceIds).toEqual(["free", "local"]);
      act(() => {
        vi.advanceTimersByTime(800);
      });
      expect(updateSelection).toHaveBeenCalledExactlyOnceWith([
        "free",
        "local",
      ]);
    },
  );

  it("commits the newly consented source alone and cancels an older debounced selection", () => {
    vi.useFakeTimers();
    const updateSelection = vi.fn();
    const { result, unmount } = renderHook(() =>
      useDictionarySourceSelection({
        sources,
        configuredSourceIds: ["free", "local"],
        updateSelection,
      }),
    );
    act(() => result.current.actions.setSourceEnabled("learner", true));
    act(() =>
      result.current.actions.setSourceEnabled("local", true, {
        replaceSelection: true,
        saveImmediately: true,
      }),
    );
    expect(result.current.data.activeSourceIds).toEqual(["local"]);
    expect(updateSelection).toHaveBeenCalledExactlyOnceWith(["local"]);
    act(() => vi.advanceTimersByTime(800));
    unmount();
    expect(updateSelection).toHaveBeenCalledTimes(1);
  });

  it("remembers a custom source position across disable and re-enable", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() =>
      useDictionarySourceSelection({
        sources,
        configuredSourceIds: ["learner", "free"],
        updateSelection: vi.fn(),
      }),
    );

    act(() => {
      result.current.actions.setSourceEnabled("local", true);
    });
    act(() => {
      result.current.actions.moveSourceTo("local", "learner");
    });
    expect(result.current.data.activeSourceIds).toEqual([
      "local",
      "learner",
      "free",
    ]);

    act(() => {
      result.current.actions.setSourceEnabled("local", false);
    });
    act(() => {
      result.current.actions.setSourceEnabled("local", true);
    });

    expect(result.current.data.activeSourceIds).toEqual([
      "local",
      "learner",
      "free",
    ]);
  });

  it("flushes a pending source selection when its owner unmounts", () => {
    vi.useFakeTimers();
    const updateSelection = vi.fn();
    const { result, unmount } = renderHook(() =>
      useDictionarySourceSelection({
        sources,
        configuredSourceIds: ["free"],
        updateSelection,
      }),
    );

    act(() => {
      result.current.actions.setSourceEnabled("local", true);
    });
    expect(updateSelection).not.toHaveBeenCalled();

    unmount();

    expect(updateSelection).toHaveBeenCalledTimes(1);
    expect(updateSelection).toHaveBeenCalledWith(["free", "local"]);
  });
});
