import { useEffect, type MutableRefObject } from "react";

interface QuickJumpTargetLike {
  label: string;
  element: HTMLElement;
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
  runQuickJumpLookup: (index: number) => void;
  exitQuickJump: (resumePlayback?: boolean) => void;
  enterQuickJump: () => void;
  focusListening: boolean;
  focusQuickMarkEnabled: boolean;
  handleMarkUnclearAtCurrentSentence: () => void;
  handleSaveCurrentSentence: () => void;
  markPodcastInteraction: () => void;
  adjustSubtitleOffset: (deltaSeconds: number) => void;
  subtitleOffsetStepSeconds: number;
  resetSubtitleOffset: () => void;
  cancelFocusReplayFlow: () => void;
  currentTime: number;
  audioActions: {
    togglePlay: () => void;
    seekTo: (timeSeconds: number) => void;
  };
  seekNextSentence: () => void;
  seekPrevSentence: () => void;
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
  audioActions,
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
        return;
      }

      if (event.key === "]") {
        event.preventDefault();
        adjustSubtitleOffset(subtitleOffsetStepSeconds);
        return;
      }

      if (event.key === "\\") {
        event.preventDefault();
        resetSubtitleOffset();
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
          runQuickJumpLookup(quickJumpIndex);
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
            quickJumpTargets[exact].element.scrollIntoView({
              block: "center",
              behavior: "smooth",
            });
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

      if (
        (event.key === "m" || event.key === "M") &&
        focusListening &&
        focusQuickMarkEnabled
      ) {
        if (event.repeat) return;
        event.preventDefault();
        handleMarkUnclearAtCurrentSentence();
        return;
      }

      if (event.key === " ") {
        event.preventDefault();
        cancelFocusReplayFlow();
        audioActions.togglePlay();
        return;
      }

      const arrowSeekDelta = getPlayerArrowSeekDelta(event.key);
      if (arrowSeekDelta != null) {
        event.preventDefault();
        cancelFocusReplayFlow();
        const safeCurrentTime = Number.isFinite(currentTime) ? currentTime : 0;
        audioActions.seekTo(Math.max(0, safeCurrentTime + arrowSeekDelta));
        return;
      }

      if (event.key === "j" || event.key === "ArrowDown") {
        if (event.repeat) return;
        event.preventDefault();
        seekNextSentence();
        return;
      }

      if (event.key === "k" || event.key === "ArrowUp") {
        if (event.repeat) return;
        event.preventDefault();
        seekPrevSentence();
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
        handleSaveCurrentSentence();
        return;
      }

      if (sKeyAction === "quick-jump") {
        event.preventDefault();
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
