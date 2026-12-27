// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getPlayerArrowSeekDelta,
  getPlayerSKeyAction,
  getStudyBasketNavigationDirection,
  usePlayerHotkeys,
} from "./usePlayerHotkeys";
import { getAdjacentPlayerPlaybackRate } from "../../utils/playbackRate";

afterEach(() => {
  cleanup();
});

describe("getPlayerSKeyAction", () => {
  it("uses bare S for Quick Jump in the Vim keymap", () => {
    expect(
      getPlayerSKeyAction({
        key: "s",
        ctrlKey: false,
        keymapMode: "vim",
      }),
    ).toBe("quick-jump");
  });

  it("leaves bare S available in the standard keymap", () => {
    expect(
      getPlayerSKeyAction({
        key: "s",
        ctrlKey: false,
        keymapMode: "standard",
      }),
    ).toBeNull();
  });

  it("keeps Ctrl+Enter as Quick Jump in either keymap", () => {
    expect(
      getPlayerSKeyAction({
        key: "Enter",
        ctrlKey: true,
        keymapMode: "standard",
      }),
    ).toBe("quick-jump");
  });
});

describe("getPlayerArrowSeekDelta", () => {
  it("maps horizontal arrows to two-second seek deltas", () => {
    expect(getPlayerArrowSeekDelta("ArrowLeft")).toBe(-2);
    expect(getPlayerArrowSeekDelta("ArrowRight")).toBe(2);
  });

  it("ignores non-horizontal arrow keys", () => {
    expect(getPlayerArrowSeekDelta("ArrowUp")).toBeNull();
    expect(getPlayerArrowSeekDelta("ArrowDown")).toBeNull();
  });
});

describe("getAdjacentPlayerPlaybackRate", () => {
  it.each([
    [1, "decrease", 0.75],
    [1, "increase", 1.25],
    [0.6, "decrease", 0.5],
    [0.6, "increase", 0.75],
    [0.5, "decrease", 0.5],
    [2, "increase", 2],
  ] as const)(
    "steps %sx toward %s and returns %sx",
    (playbackRate, direction, expectedRate) => {
      expect(getAdjacentPlayerPlaybackRate(playbackRate, direction)).toBe(
        expectedRate,
      );
    },
  );
});

describe("getStudyBasketNavigationDirection", () => {
  it.each([
    ["ArrowUp", "previous"],
    ["ArrowDown", "next"],
    ["K", "previous"],
    ["J", "next"],
  ] as const)("maps Shift+%s to %s", (key, expectedDirection) => {
    expect(
      getStudyBasketNavigationDirection({
        key,
        shiftKey: true,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
      }),
    ).toBe(expectedDirection);
  });

  it("leaves unmodified and platform-modified keys available", () => {
    expect(
      getStudyBasketNavigationDirection({
        key: "ArrowDown",
        shiftKey: false,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
      }),
    ).toBeNull();
    expect(
      getStudyBasketNavigationDirection({
        key: "ArrowDown",
        shiftKey: true,
        ctrlKey: true,
        altKey: false,
        metaKey: false,
      }),
    ).toBeNull();
  });
});

describe("usePlayerHotkeys", () => {
  const renderHotkeys = (
    overrides: Partial<Parameters<typeof usePlayerHotkeys>[0]> = {},
  ) => {
    const defaults: Parameters<typeof usePlayerHotkeys>[0] = {
      sourceType: "podcast",
      showHotkeyHelp: false,
      setShowHotkeyHelp: vi.fn(),
      selectedWord: null,
      closeInspector: vi.fn(),
      quickJumpActive: false,
      quickJumpTargets: [],
      quickJumpIndex: 0,
      setQuickJumpIndex: vi.fn(),
      quickJumpInputRef: { current: "" },
      setQuickJumpInput: vi.fn(),
      runQuickJumpLookup: vi.fn(),
      exitQuickJump: vi.fn(),
      enterQuickJump: vi.fn(),
      keymapMode: "vim",
      handleMarkUnclearAtCurrentSentence: vi.fn(),
      handleSaveCurrentSentence: vi.fn(),
      handleClipCurrentMoment: vi.fn(),
      markPodcastInteraction: vi.fn(),
      adjustSubtitleOffset: vi.fn(),
      subtitleOffsetStepSeconds: 0.25,
      resetSubtitleOffset: vi.fn(),
      cancelFocusReplayFlow: vi.fn(),
      currentTime: 12,
      isPlaying: true,
      playbackRate: 1,
      onPlaybackRateChange: vi.fn(),
      onToggleSegmentLoop: vi.fn(),
      onReturnToPlaying: vi.fn(),
      audioActions: {
        togglePlay: vi.fn(),
        seekTo: vi.fn(),
      },
      navigateStudyBasketItem: vi.fn(),
      seekNextSentence: vi.fn(),
      seekPrevSentence: vi.fn(),
      ...overrides,
    };

    renderHook(() => usePlayerHotkeys(defaults));
    return defaults;
  };

  it("reports horizontal keyboard seeks with from and to positions", () => {
    const onKeyboardSeek = vi.fn();
    const params = renderHotkeys({ onKeyboardSeek });

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
    );

    expect(params.audioActions.seekTo).toHaveBeenCalledWith(10, "user");
    expect(onKeyboardSeek).toHaveBeenCalledWith({
      key: "ArrowLeft",
      deltaSeconds: -2,
      fromPositionSeconds: 12,
      toPositionSeconds: 10,
    });

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowLeft",
        repeat: true,
        bubbles: true,
      }),
    );
    expect(params.audioActions.seekTo).toHaveBeenLastCalledWith(10, undefined);
  });

  it("locates with bare F without seeking and leaves modified F available", () => {
    const params = renderHotkeys();
    for (const init of [
      { key: "f" },
      { key: "f", repeat: true },
      { key: "f", ctrlKey: true },
      { key: "f", metaKey: true },
      { key: "f", altKey: true },
    ])
      window.dispatchEvent(
        new KeyboardEvent("keydown", { ...init, bubbles: true }),
      );
    expect(params.onReturnToPlaying).toHaveBeenCalledOnce();
    expect(params.audioActions.seekTo).not.toHaveBeenCalled();
    expect(params.audioActions.togglePlay).not.toHaveBeenCalled();
  });

  it("keeps replay and navigation but not shared study shortcuts for private subtitles", () => {
    const params = renderHotkeys({ studyActionsEnabled: false });
    for (const key of ["s", "m", "b", "c", "j", "l"]) {
      window.dispatchEvent(new KeyboardEvent("keydown", { key }));
    }
    expect(params.enterQuickJump).not.toHaveBeenCalled();
    expect(params.handleMarkUnclearAtCurrentSentence).not.toHaveBeenCalled();
    expect(params.handleSaveCurrentSentence).not.toHaveBeenCalled();
    expect(params.handleClipCurrentMoment).not.toHaveBeenCalled();
    expect(params.seekNextSentence).toHaveBeenCalledOnce();
    expect(params.onToggleSegmentLoop).toHaveBeenCalledOnce();
  });

  it("keeps every distinct rapid sentence-navigation tap", () => {
    const params = renderHotkeys();
    for (let index = 0; index < 3; index += 1) {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
      );
    }
    expect(params.seekPrevSentence).toHaveBeenCalledTimes(3);
  });

  it("reports playback toggle hotkeys with the previous playback state", () => {
    const onPlaybackToggleHotkey = vi.fn();
    const params = renderHotkeys({
      isPlaying: false,
      onPlaybackToggleHotkey,
    });

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: " ", bubbles: true }),
    );

    expect(params.audioActions.togglePlay).toHaveBeenCalledTimes(1);
    expect(onPlaybackToggleHotkey).toHaveBeenCalledWith({
      key: " ",
      wasPlaying: false,
      positionSeconds: 12,
    });
  });

  it("toggles the current-sentence loop with bare L only once", () => {
    const params = renderHotkeys();

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "l", bubbles: true }),
    );
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "l",
        repeat: true,
        bubbles: true,
      }),
    );
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "l",
        ctrlKey: true,
        bubbles: true,
      }),
    );

    expect(params.onToggleSegmentLoop).toHaveBeenCalledTimes(1);
  });

  it("creates one Clip with bare C and leaves modified C available", () => {
    const params = renderHotkeys();

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "c", bubbles: true }),
    );
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "c",
        repeat: true,
        bubbles: true,
      }),
    );
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "c",
        ctrlKey: true,
        bubbles: true,
      }),
    );

    expect(params.handleClipCurrentMoment).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["-", 0.75],
    ["_", 0.75],
    ["+", 1.25],
    ["=", 1.25],
  ] as const)("uses %s to step playback speed to %sx", (key, expectedRate) => {
    const params = renderHotkeys();

    window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));

    expect(params.onPlaybackRateChange).toHaveBeenCalledWith(expectedRate);
  });

  it.each([
    ["-", 0.5],
    ["+", 2],
  ] as const)("keeps %s at the playback-rate boundary", (key, playbackRate) => {
    const params = renderHotkeys({ playbackRate });

    window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));

    expect(params.onPlaybackRateChange).not.toHaveBeenCalled();
  });

  it("leaves modified speed shortcuts available to the browser", () => {
    const params = renderHotkeys();

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "+",
        ctrlKey: true,
        bubbles: true,
      }),
    );
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "-",
        metaKey: true,
        bubbles: true,
      }),
    );
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "+",
        altKey: true,
        bubbles: true,
      }),
    );

    expect(params.onPlaybackRateChange).not.toHaveBeenCalled();
  });

  it.each([
    ["ArrowUp", "previous"],
    ["ArrowDown", "next"],
    ["K", "previous"],
    ["J", "next"],
  ] as const)(
    "navigates the %s Study Basket item without triggering sentence navigation",
    (key, direction) => {
      const params = renderHotkeys();

      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          shiftKey: true,
          bubbles: true,
        }),
      );

      expect(params.navigateStudyBasketItem).toHaveBeenCalledWith(direction);
      expect(params.seekNextSentence).not.toHaveBeenCalled();
      expect(params.seekPrevSentence).not.toHaveBeenCalled();
    },
  );

  it("suppresses stale pointer focus before Study Basket navigation", () => {
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();
    const params = renderHotkeys();

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        shiftKey: true,
        bubbles: true,
      }),
    );

    expect(params.navigateStudyBasketItem).toHaveBeenCalledWith("next");
    expect(button).toHaveAttribute(
      "data-player-shortcut-focus-suppressed",
      "true",
    );
    button.blur();
    button.remove();
  });

  it("keeps Shift+K assigned to lookup while Quick Jump is active", () => {
    const runQuickJumpLookup = vi.fn();
    const params = renderHotkeys({
      quickJumpActive: true,
      runQuickJumpLookup,
    });

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "K",
        shiftKey: true,
        bubbles: true,
      }),
    );

    expect(runQuickJumpLookup).toHaveBeenCalledWith(0, {
      inputMethod: "keyboard",
      key: "K",
    });
    expect(params.navigateStudyBasketItem).not.toHaveBeenCalled();
  });

  it("suppresses clicked button focus chrome before handling playback shortcuts", () => {
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();
    expect(document.activeElement).toBe(button);

    const params = renderHotkeys({ isPlaying: false });

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: " ", bubbles: true }),
    );

    expect(params.audioActions.togglePlay).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(button);
    expect(button).toHaveAttribute(
      "data-player-shortcut-focus-suppressed",
      "true",
    );

    button.blur();
    expect(button).not.toHaveAttribute("data-player-shortcut-focus-suppressed");
  });

  it("suppresses clicked button focus chrome before entering quick jump", () => {
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();
    expect(document.activeElement).toBe(button);

    const enterQuickJump = vi.fn();
    renderHotkeys({
      keymapMode: "vim",
      enterQuickJump,
    });

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", bubbles: true }),
    );

    expect(enterQuickJump).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(button);
    expect(button).toHaveAttribute(
      "data-player-shortcut-focus-suppressed",
      "true",
    );
  });

  it.each(["vim", "standard"] as const)(
    "uses M to mark the current sentence in the %s keymap",
    (keymapMode) => {
      const handleMarkUnclearAtCurrentSentence = vi.fn();
      renderHotkeys({
        keymapMode,
        handleMarkUnclearAtCurrentSentence,
      });

      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "m", bubbles: true }),
      );

      expect(handleMarkUnclearAtCurrentSentence).toHaveBeenCalledWith({
        inputMethod: "keyboard",
        key: "m",
      });
    },
  );

  it("leaves modified M available to the browser", () => {
    const handleMarkUnclearAtCurrentSentence = vi.fn();
    renderHotkeys({ handleMarkUnclearAtCurrentSentence });

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "m",
        ctrlKey: true,
        bubbles: true,
      }),
    );

    expect(handleMarkUnclearAtCurrentSentence).not.toHaveBeenCalled();
  });

  it.each(["vim", "standard"] as const)(
    "uses B to toggle the active sentence in the %s keymap",
    (keymapMode) => {
      const handleSaveCurrentSentence = vi.fn();
      const params = renderHotkeys({
        keymapMode,
        handleSaveCurrentSentence,
      });

      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "b", bubbles: true }),
      );

      expect(handleSaveCurrentSentence).toHaveBeenCalledWith({
        inputMethod: "keyboard",
        key: "b",
      });
      expect(params.enterQuickJump).not.toHaveBeenCalled();
    },
  );

  it.each(["b", "f"])(
    "keeps %s available as a label while Quick Jump is active",
    (key) => {
      const handleSaveCurrentSentence = vi.fn();
      const setQuickJumpInput = vi.fn();
      const params = renderHotkeys({
        quickJumpActive: true,
        quickJumpTargets: [
          { label: key, element: document.createElement("span") },
        ],
        handleSaveCurrentSentence,
        setQuickJumpInput,
        quickJumpInputRef: { current: "" },
      });

      window.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true }),
      );

      expect(setQuickJumpInput).toHaveBeenCalledWith(key);
      expect(handleSaveCurrentSentence).not.toHaveBeenCalled();
      expect(params.onReturnToPlaying).not.toHaveBeenCalled();
    },
  );

  it("ignores shortcuts from editable targets", () => {
    const onKeyboardSeek = vi.fn();
    const onPlaybackRateChange = vi.fn();
    const onToggleSegmentLoop = vi.fn();
    const params = renderHotkeys({
      onKeyboardSeek,
      onPlaybackRateChange,
      onToggleSegmentLoop,
    });
    const input = document.createElement("input");
    document.body.append(input);

    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
    );
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "+", bubbles: true }),
    );
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "l", bubbles: true }),
    );

    expect(params.audioActions.seekTo).not.toHaveBeenCalled();
    expect(onKeyboardSeek).not.toHaveBeenCalled();
    expect(onPlaybackRateChange).not.toHaveBeenCalled();
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "f", bubbles: true }),
    );
    expect(params.onReturnToPlaying).not.toHaveBeenCalled();
    expect(onToggleSegmentLoop).not.toHaveBeenCalled();
  });

  it("does not scroll the transcript while typing a quick jump label", () => {
    const targetElement = document.createElement("span");
    targetElement.scrollIntoView = vi.fn();
    const setQuickJumpIndex = vi.fn();
    const setQuickJumpInput = vi.fn();
    renderHotkeys({
      quickJumpActive: true,
      quickJumpTargets: [{ label: "a", element: targetElement }],
      setQuickJumpIndex,
      setQuickJumpInput,
      quickJumpInputRef: { current: "" },
    });

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", bubbles: true }),
    );

    expect(setQuickJumpInput).toHaveBeenCalledWith("a");
    expect(setQuickJumpIndex).toHaveBeenCalledWith(0);
    expect(targetElement.scrollIntoView).not.toHaveBeenCalled();
  });
});
