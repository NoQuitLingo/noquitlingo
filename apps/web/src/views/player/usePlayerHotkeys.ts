import { useEffect, type MutableRefObject } from "react";
import { getAdjacentPlayerPlaybackRate } from "../../utils/playbackRate";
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
  studyActionsEnabled?: boolean;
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
  keymapMode: "standard" | "vim";
  handleMarkUnclearAtCurrentSentence: (
    trigger?: KeyboardSentenceNavigationTrigger,
  ) => void;
  handleSaveCurrentSentence: (
    trigger?: KeyboardSentenceNavigationTrigger,
  ) => void;
  handleClipCurrentMoment?: () => void;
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
  onReturnToPlaying?: () => void;
  onKeyboardSeek?: (event: KeyboardSeekEvent) => void;
  onPlaybackToggleHotkey?: (event: KeyboardPlaybackToggleEvent) => void;
  onSubtitleOffsetHotkey?: (event: KeyboardSubtitleOffsetEvent) => void;
  audioActions: {
    togglePlay: () => void;
    seekTo: (timeSeconds: number, origin?: "user") => void;
  };
  navigateStudyBasketItem: (direction: StudyBasketNavigationDirection) => void;
  seekNextSentence: (trigger?: KeyboardSentenceNavigationTrigger) => void;
  seekPrevSentence: (trigger?: KeyboardSentenceNavigationTrigger) => void;
}

export function getPlayerSKeyAction({
  key,
  ctrlKey,
  keymapMode,
}: {
  key: string;
  ctrlKey: boolean;
  keymapMode: "standard" | "vim";
}): "quick-jump" | null {
  if (key === "Enter" && ctrlKey) {
    return "quick-jump";
  }

  if ((key !== "s" && key !== "S") || keymapMode !== "vim") {
    return null;
  }

  return "quick-jump";
}

export function getPlayerArrowSeekDelta(key: string): number | null {
  if (key === "ArrowLeft") return -2;
  if (key === "ArrowRight") return 2;
  return null;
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
  studyActionsEnabled = true,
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
  keymapMode,
  handleMarkUnclearAtCurrentSentence,
  handleSaveCurrentSentence,
  handleClipCurrentMoment,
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
  onReturnToPlaying,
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

      if (studyActionsEnabled && quickJumpActive) {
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

      if (
        event.key.toLowerCase() === "f" &&
        !hasCommandModifier &&
        onReturnToPlaying
      ) {
        if (event.repeat) return;
        event.preventDefault();
        suppressFocusedShortcutControlFocusRing();
        onReturnToPlaying();
        return;
      }

      if (
        studyActionsEnabled &&
        event.key.toLowerCase() === "c" &&
        !hasCommandModifier &&
        handleClipCurrentMoment
      ) {
        if (event.repeat) return;
        event.preventDefault();
        suppressFocusedShortcutControlFocusRing();
        handleClipCurrentMoment();
        return;
      }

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
        if (studyActionsEnabled)
          navigateStudyBasketItem(studyBasketNavigationDirection);
        return;
      }

      if (
        studyActionsEnabled &&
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
        studyActionsEnabled &&
        (event.key === "m" || event.key === "M") &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey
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
        audioActions.seekTo(
          toPositionSeconds,
          event.repeat ? undefined : "user",
        );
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
        keymapMode,
      });
      if (studyActionsEnabled && sKeyAction === "quick-jump") {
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
    studyActionsEnabled,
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
    onReturnToPlaying,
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
    keymapMode,
    handleMarkUnclearAtCurrentSentence,
    handleSaveCurrentSentence,
    handleClipCurrentMoment,
    cancelFocusReplayFlow,
    quickJumpInputRef,
    setQuickJumpInput,
    setQuickJumpIndex,
  ]);
}
