import { PLAYBACK_RATES } from "@lumoralingo/shared";
import { useEffect, type MutableRefObject } from "react";
import type { StudyBasketNavigationDirection } from "./studyBasketNavigation";

interface QuickJumpTargetLike {
  label: string;
  element: HTMLElement;
}

interface KeyboardSeekEvent {
  key: string;
  deltaSeconds: number;
  fromPositionSeconds: number;
  toPositionSeconds: number;
}

interface KeyboardPlaybackToggleEvent {
  key: string;
  wasPlaying: boolean;
  positionSeconds: number;
}

interface KeyboardSubtitleOffsetEvent {
  key: string;
  deltaSeconds: number;
  positionSeconds: number;
}

export interface KeyboardSentenceNavigationTrigger {
  inputMethod: "keyboard";
  key: string;
}

interface UsePlayerHotkeysParams {
  sourceType: string | undefined;
  showHotkeyHelp: boolean;
  setShowHotkeyHelp: (updater: (prev: boolean) => boolean) => void;
  selectedWord: string | null;
  closeInspector: () => void;
  quickJumpActive: boolean;
  quickJumpTargets: QuickJumpTargetLike[];
  quickJumpIndex: number;
  setQuickJumpIndex: (value: number) => void;
  quickJumpInputRef: MutableRefObject<string>;
  setQuickJumpInput: (value: string) => void;
  runQuickJumpLookup: (
    index: number,
    trigger?: KeyboardSentenceNavigationTrigger,
  ) => void;
  exitQuickJump: (resumePlayback?: boolean) => void;
  enterQuickJump: () => void;
  focusListening: boolean;
  focusQuickMarkEnabled: boolean;
  handleMarkUnclearAtCurrentSentence: (
    trigger?: KeyboardSentenceNavigationTrigger,
  ) => void;
  handleSaveCurrentSentence: (
    trigger?: KeyboardSentenceNavigationTrigger,
  ) => void;
  markPodcastInteraction: () => void;
  adjustSubtitleOffset: (deltaSeconds: number) => void;
  subtitleOffsetStepSeconds: number;
  resetSubtitleOffset: () => void;
  cancelFocusReplayFlow: () => void;
  currentTime: number;
  isPlaying: boolean;
  playbackRate: number;
  onPlaybackRateChange: (rate: number) => void;
  onToggleSegmentLoop: () => void;
  onKeyboardSeek?: (event: KeyboardSeekEvent) => void;
  onPlaybackToggleHotkey?: (event: KeyboardPlaybackToggleEvent) => void;
  onSubtitleOffsetHotkey?: (event: KeyboardSubtitleOffsetEvent) => void;
  audioActions: {
    togglePlay: () => void;
    seekTo: (timeSeconds: number) => void;
  };
  navigateStudyBasketItem: (direction: StudyBasketNavigationDirection) => void;
  seekNextSentence: (trigger?: KeyboardSentenceNavigationTrigger) => void;
  seekPrevSentence: (trigger?: KeyboardSentenceNavigationTrigger) => void;
}

export function getPlayerSKeyAction({
  key,
  ctrlKey,
  focusListening,
}: {
  key: string;
  ctrlKey: boolean;
  focusListening: boolean;
}): "save-current-sentence" | "quick-jump" | null {
  if (key === "Enter" && ctrlKey) {
    return "quick-jump";
  }

  if (key !== "s" && key !== "S") {
    return null;
  }

  return focusListening ? "save-current-sentence" : "quick-jump";
}

export function getPlayerArrowSeekDelta(key: string): number | null {
  if (key === "ArrowLeft") return -2;
  if (key === "ArrowRight") return 2;
  return null;
}

export function getAdjacentPlayerPlaybackRate(
  playbackRate: number,
  direction: "decrease" | "increase",
): number {
  const safePlaybackRate = Number.isFinite(playbackRate) ? playbackRate : 1;
  const epsilon = 0.000_001;

  if (direction === "decrease") {
    for (let index = PLAYBACK_RATES.length - 1; index >= 0; index -= 1) {
      if (PLAYBACK_RATES[index] < safePlaybackRate - epsilon) {
        return PLAYBACK_RATES[index];
      }
    }
    return PLAYBACK_RATES[0];
  }

  for (const rate of PLAYBACK_RATES) {
    if (rate > safePlaybackRate + epsilon) {
      return rate;
    }
  }
  return PLAYBACK_RATES[PLAYBACK_RATES.length - 1];
}

export function getStudyBasketNavigationDirection({
  key,
  shiftKey,
  ctrlKey,
  altKey,
  metaKey,
}: {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}): StudyBasketNavigationDirection | null {
  if (!shiftKey || ctrlKey || altKey || metaKey) return null;
  if (key === "ArrowUp" || key.toLowerCase() === "k") return "previous";
  if (key === "ArrowDown" || key.toLowerCase() === "j") return "next";
  return null;
}

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();

  return (
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    Boolean(target.closest("[contenteditable='true']"))
  );
};

const suppressFocusedShortcutControlFocusRing = () => {
  const activeElement = document.activeElement;
  if (!(activeElement instanceof HTMLElement)) return;
  if (
    activeElement === document.body ||
    activeElement === document.documentElement ||
    isEditableTarget(activeElement)
  ) {
    return;
  }

  if (
    activeElement.matches(
      "button, a, [role='button'], [role='tab'], [tabindex]",
    )
  ) {
    activeElement.setAttribute("data-player-shortcut-focus-suppressed", "true");
    const clearSuppressedFocus = () => {
      activeElement.removeAttribute("data-player-shortcut-focus-suppressed");
    };
    activeElement.addEventListener("blur", clearSuppressedFocus, {
      once: true,
    });
  }
};

export function usePlayerHotkeys({
  sourceType,
  showHotkeyHelp,
  setShowHotkeyHelp,
  selectedWord,
  closeInspector,
  quickJumpActive,
  quickJumpTargets,
  quickJumpIndex,
  setQuickJumpIndex,
  quickJumpInputRef,
  setQuickJumpInput,
  runQuickJumpLookup,
  exitQuickJump,
  enterQuickJump,
  focusListening,
  focusQuickMarkEnabled,
  handleMarkUnclearAtCurrentSentence,
  handleSaveCurrentSentence,
  markPodcastInteraction,
  adjustSubtitleOffset,
  subtitleOffsetStepSeconds,
  resetSubtitleOffset,
  cancelFocusReplayFlow,
  currentTime,
  isPlaying,
  playbackRate,
  onPlaybackRateChange,
  onToggleSegmentLoop,
  onKeyboardSeek,
  onPlaybackToggleHotkey,
  onSubtitleOffsetHotkey,
  audioActions,
  navigateStudyBasketItem,
  seekNextSentence,
  seekPrevSentence,
}: UsePlayerHotkeysParams) {
  useEffect(() => {
    if (sourceType !== "podcast") return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return;
      markPodcastInteraction();

      if (event.key === "?" || (event.shiftKey && event.key === "/")) {
        event.preventDefault();
        setShowHotkeyHelp((prev) => !prev);
        return;
      }

      if (event.key === "[") {
        event.preventDefault();
        adjustSubtitleOffset(-subtitleOffsetStepSeconds);
        onSubtitleOffsetHotkey?.({
          key: event.key,
          deltaSeconds: -subtitleOffsetStepSeconds,
          positionSeconds: currentTime,
        });
        return;
      }

      if (event.key === "]") {
        event.preventDefault();
        adjustSubtitleOffset(subtitleOffsetStepSeconds);
        onSubtitleOffsetHotkey?.({
          key: event.key,
          deltaSeconds: subtitleOffsetStepSeconds,
          positionSeconds: currentTime,
        });
        return;
      }

      if (event.key === "\\") {
        event.preventDefault();
        resetSubtitleOffset();
        onSubtitleOffsetHotkey?.({
          key: event.key,
          deltaSeconds: 0,
          positionSeconds: currentTime,
        });
        return;
      }

      if (event.key === "Escape" && showHotkeyHelp) {
        event.preventDefault();
        setShowHotkeyHelp(() => false);
        return;
      }

      if (event.key === "Escape" && selectedWord) {
        event.preventDefault();
        closeInspector();
        return;
      }

      if (quickJumpActive) {
        if (event.key === "Escape") {
          event.preventDefault();
          exitQuickJump();
          return;
        }

        if (event.key === ";") {
          event.preventDefault();
          if (!quickJumpTargets.length) return;
          const next = (quickJumpIndex + 1) % quickJumpTargets.length;
          setQuickJumpIndex(next);
          setQuickJumpInput("");
          quickJumpInputRef.current = "";
          return;
        }

        if (event.key === ",") {
          event.preventDefault();
          if (!quickJumpTargets.length) return;
          const next =
            (quickJumpIndex - 1 + quickJumpTargets.length) %
            quickJumpTargets.length;
          setQuickJumpIndex(next);
          setQuickJumpInput("");
          quickJumpInputRef.current = "";
          return;
        }

        if (event.key === "K" || event.key === "Enter") {
          event.preventDefault();
          runQuickJumpLookup(quickJumpIndex, {
            inputMethod: "keyboard",
            key: event.key,
          });
          return;
        }

        if (event.key === "Backspace") {
          event.preventDefault();
          const next = quickJumpInputRef.current.slice(0, -1);
          quickJumpInputRef.current = next;
          setQuickJumpInput(next);
          return;
        }

        if (/^[a-zA-Z]$/.test(event.key)) {
          event.preventDefault();
          const typed = event.key.toLowerCase();
          const appended = (quickJumpInputRef.current + typed).slice(0, 2);
          const fallback = typed;
          const nextInput = quickJumpTargets.some((target) =>
            target.label.startsWith(appended),
          )
            ? appended
            : fallback;

          setQuickJumpInput(nextInput);
          quickJumpInputRef.current = nextInput;

          const exact = quickJumpTargets.findIndex(
            (target) => target.label === nextInput,
          );
          if (exact >= 0) {
            setQuickJumpIndex(exact);
            return;
          }
          const prefixed = quickJumpTargets.findIndex((target) =>
            target.label.startsWith(nextInput),
          );
          if (prefixed >= 0) {
            setQuickJumpIndex(prefixed);
          }
        }

        return;
      }

      const hasCommandModifier = event.ctrlKey || event.altKey || event.metaKey;

      if (event.key.toLowerCase() === "l" && !hasCommandModifier) {
        event.preventDefault();
        if (event.repeat) return;
        suppressFocusedShortcutControlFocusRing();
        onToggleSegmentLoop();
        return;
      }

      const playbackRateDirection = !hasCommandModifier
        ? event.key === "+" || event.key === "="
          ? "increase"
          : event.key === "-" || event.key === "_"
            ? "decrease"
            : null
        : null;
      if (playbackRateDirection) {
        event.preventDefault();
        if (!event.repeat) {
          suppressFocusedShortcutControlFocusRing();
        }
        const nextPlaybackRate = getAdjacentPlayerPlaybackRate(
          playbackRate,
          playbackRateDirection,
        );
        if (nextPlaybackRate !== playbackRate) {
          onPlaybackRateChange(nextPlaybackRate);
        }
        return;
      }

      const studyBasketNavigationDirection =
        getStudyBasketNavigationDirection(event);
      if (studyBasketNavigationDirection) {
        event.preventDefault();
        if (event.repeat) return;
        suppressFocusedShortcutControlFocusRing();
        navigateStudyBasketItem(studyBasketNavigationDirection);
        return;
      }

      if (
        event.key.toLowerCase() === "b" &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey
      ) {
        if (event.repeat) return;
        event.preventDefault();
        suppressFocusedShortcutControlFocusRing();
        handleSaveCurrentSentence({
          inputMethod: "keyboard",
          key: event.key,
        });
        return;
      }

      if (
        (event.key === "m" || event.key === "M") &&
        focusListening &&
        focusQuickMarkEnabled
      ) {
        if (event.repeat) return;
        event.preventDefault();
        handleMarkUnclearAtCurrentSentence({
          inputMethod: "keyboard",
          key: event.key,
        });
        return;
      }

      if (event.key === " ") {
        event.preventDefault();
        suppressFocusedShortcutControlFocusRing();
        cancelFocusReplayFlow();
        onPlaybackToggleHotkey?.({
          key: event.key,
          wasPlaying: isPlaying,
          positionSeconds: currentTime,
        });
        audioActions.togglePlay();
        return;
      }

      const arrowSeekDelta = getPlayerArrowSeekDelta(event.key);
      if (arrowSeekDelta != null) {
        event.preventDefault();
        cancelFocusReplayFlow();
        const safeCurrentTime = Number.isFinite(currentTime) ? currentTime : 0;
        const toPositionSeconds = Math.max(0, safeCurrentTime + arrowSeekDelta);
        audioActions.seekTo(toPositionSeconds);
        onKeyboardSeek?.({
          key: event.key,
          deltaSeconds: arrowSeekDelta,
          fromPositionSeconds: safeCurrentTime,
          toPositionSeconds,
        });
        return;
      }

      if (event.key === "j" || event.key === "ArrowDown") {
        if (event.repeat) return;
        event.preventDefault();
        seekNextSentence({
          inputMethod: "keyboard",
          key: event.key,
        });
        return;
      }

      if (event.key === "k" || event.key === "ArrowUp") {
        if (event.repeat) return;
        event.preventDefault();
        seekPrevSentence({
          inputMethod: "keyboard",
          key: event.key,
        });
        return;
      }

      const sKeyAction = getPlayerSKeyAction({
        key: event.key,
        ctrlKey: event.ctrlKey,
        focusListening,
      });
      if (sKeyAction === "save-current-sentence") {
        if (event.repeat) return;
        event.preventDefault();
        suppressFocusedShortcutControlFocusRing();
        handleSaveCurrentSentence({
          inputMethod: "keyboard",
          key: event.key,
        });
        return;
      }

      if (sKeyAction === "quick-jump") {
        event.preventDefault();
        suppressFocusedShortcutControlFocusRing();
        enterQuickJump();
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [
    sourceType,
    quickJumpActive,
    quickJumpTargets,
    quickJumpIndex,
    exitQuickJump,
    runQuickJumpLookup,
    adjustSubtitleOffset,
    subtitleOffsetStepSeconds,
    resetSubtitleOffset,
    audioActions,
    currentTime,
    isPlaying,
    playbackRate,
    onPlaybackRateChange,
    onToggleSegmentLoop,
    onKeyboardSeek,
    onPlaybackToggleHotkey,
    onSubtitleOffsetHotkey,
    navigateStudyBasketItem,
    seekNextSentence,
    seekPrevSentence,
    enterQuickJump,
    markPodcastInteraction,
    selectedWord,
    closeInspector,
    showHotkeyHelp,
    setShowHotkeyHelp,
    focusListening,
    focusQuickMarkEnabled,
    handleMarkUnclearAtCurrentSentence,
    handleSaveCurrentSentence,
    cancelFocusReplayFlow,
    quickJumpInputRef,
    setQuickJumpInput,
    setQuickJumpIndex,
  ]);
}
