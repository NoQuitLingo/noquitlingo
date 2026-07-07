// @vitest-environment jsdom

import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getPlayerArrowSeekDelta,
  getPlayerSKeyAction,
  usePlayerHotkeys,
} from "./usePlayerHotkeys";

afterEach(() => {
  cleanup();
});

describe("getPlayerSKeyAction", () => {
  it("uses save in Focus Listening mode", () => {
    expect(
      getPlayerSKeyAction({
        key: "s",
        ctrlKey: false,
        focusListening: true,
      }),
    ).toBe("save-current-sentence");
  });

  it("keeps quick jump for intensive mode", () => {
    expect(
      getPlayerSKeyAction({
        key: "s",
        ctrlKey: false,
        focusListening: false,
      }),
    ).toBe("quick-jump");
  });

  it("keeps Ctrl+Enter as quick jump even in Focus Listening", () => {
    expect(
      getPlayerSKeyAction({
        key: "Enter",
        ctrlKey: true,
        focusListening: true,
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
      focusListening: true,
      focusQuickMarkEnabled: true,
      handleMarkUnclearAtCurrentSentence: vi.fn(),
      handleSaveCurrentSentence: vi.fn(),
      markPodcastInteraction: vi.fn(),
      adjustSubtitleOffset: vi.fn(),
      subtitleOffsetStepSeconds: 0.25,
      resetSubtitleOffset: vi.fn(),
      cancelFocusReplayFlow: vi.fn(),
      currentTime: 12,
      isPlaying: true,
      audioActions: {
        togglePlay: vi.fn(),
        seekTo: vi.fn(),
      },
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

    expect(params.audioActions.seekTo).toHaveBeenCalledWith(10);
    expect(onKeyboardSeek).toHaveBeenCalledWith({
      key: "ArrowLeft",
      deltaSeconds: -2,
      fromPositionSeconds: 12,
      toPositionSeconds: 10,
    });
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

  it("ignores shortcuts from editable targets", () => {
    const onKeyboardSeek = vi.fn();
    const params = renderHotkeys({ onKeyboardSeek });
    const input = document.createElement("input");
    document.body.append(input);

    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
    );

    expect(params.audioActions.seekTo).not.toHaveBeenCalled();
    expect(onKeyboardSeek).not.toHaveBeenCalled();
  });
});
