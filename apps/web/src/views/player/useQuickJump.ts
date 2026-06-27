import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

interface QuickJumpTarget {
  id: string;
  label: string;
  word: string;
  sentence: string;
  keyWord?: string;
  isCollocation: boolean;
  element: HTMLElement;
}

export interface QuickJumpBadge {
  id: string;
  label: string;
  x: number;
  y: number;
  isSelected: boolean;
  isCollocation: boolean;
}

const QUICK_JUMP_CHARS = "asdfghjlqwertyuiopzxcvbnm";

const buildQuickJumpLabels = (count: number): string[] => {
  if (count <= 0) return [];
  const chars = QUICK_JUMP_CHARS.split("");
  const labels: string[] = [];

  for (let i = 0; i < chars.length && labels.length < count; i++) {
    labels.push(chars[i]);
  }

  if (labels.length >= count) {
    return labels;
  }

  for (let i = 0; i < chars.length && labels.length < count; i++) {
    for (let j = 0; j < chars.length && labels.length < count; j++) {
      labels.push(`${chars[i]}${chars[j]}`);
    }
  }

  return labels.slice(0, count);
};

const areBadgeRectsOverlapping = (
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean => {
  return !(
    a.x + a.w <= b.x ||
    b.x + b.w <= a.x ||
    a.y + a.h <= b.y ||
    b.y + b.h <= a.y
  );
};

interface UseQuickJumpParams {
  playerShellRef: RefObject<HTMLDivElement | null>;
  activeSegmentIndex: number;
  isPlaying: boolean;
  selectedWord: string | null;
  onPause: () => void;
  onPlay: () => Promise<void> | void;
  cancelFocusReplayFlow: () => void;
  markPodcastInteraction: () => void;
  addToast: (
    message: string,
    type?: "info" | "warning" | "error" | "success",
  ) => void;
  onLookupWord: (word: string, sentence: string, keyWord?: string) => void;
}

export function useQuickJump({
  playerShellRef,
  activeSegmentIndex,
  isPlaying,
  selectedWord,
  onPause,
  onPlay,
  cancelFocusReplayFlow,
  markPodcastInteraction,
  addToast,
  onLookupWord,
}: UseQuickJumpParams) {
  const [quickJumpActive, setQuickJumpActive] = useState(false);
  const [quickJumpTargets, setQuickJumpTargets] = useState<QuickJumpTarget[]>(
    [],
  );
  const [quickJumpIndex, setQuickJumpIndex] = useState(0);
  const [quickJumpInput, setQuickJumpInput] = useState("");
  const [quickJumpBadges, setQuickJumpBadges] = useState<QuickJumpBadge[]>([]);
  const quickJumpStyledElementsRef = useRef<HTMLElement[]>([]);
  const quickJumpResumePlaybackRef = useRef(false);
  const quickJumpInputRef = useRef("");

  const clearQuickJumpStyles = useCallback(() => {
    for (const element of quickJumpStyledElementsRef.current) {
      element.style.outline = "";
      element.style.outlineOffset = "";
      element.style.backgroundColor = "";
      element.style.borderRadius = "";
    }
    quickJumpStyledElementsRef.current = [];
  }, []);

  const collectQuickJumpTargets = useCallback((): QuickJumpTarget[] => {
    const root = playerShellRef.current;
    if (!root) return [];

    let activeSegment = root.querySelector<HTMLElement>(
      '[data-audio-segment-active="true"]',
    );
    if (!activeSegment) {
      const currentIdx = Math.max(0, activeSegmentIndex);
      activeSegment = root.querySelector<HTMLElement>(
        `[data-audio-segment-index="${currentIdx}"]`,
      );
    }
    if (!activeSegment) {
      activeSegment = root.querySelector<HTMLElement>(
        "[data-audio-segment-index]",
      );
    }
    if (!activeSegment) return [];

    const clickable = Array.from(
      activeSegment.querySelectorAll<HTMLElement>(
        "span[data-word][data-sentence]",
      ),
    ).filter((el) => Boolean(el.dataset.word?.trim()));

    const labels = buildQuickJumpLabels(clickable.length);
    return clickable.map((element, idx) => ({
      id: `jump-${idx}`,
      label: labels[idx] || "",
      word: (element.dataset.word || "").trim().toLowerCase(),
      sentence: (element.dataset.sentence || "").trim(),
      keyWord: element.dataset.keyWord?.trim() || undefined,
      isCollocation: element.dataset.collocation === "true",
      element,
    }));
  }, [activeSegmentIndex, playerShellRef]);

  const syncQuickJumpBadges = useCallback(
    (targets: QuickJumpTarget[], selectedIndex: number) => {
      const badges: QuickJumpBadge[] = [];
      const placed: Array<{ x: number; y: number; w: number; h: number }> = [];

      for (let i = 0; i < targets.length; i++) {
        const target = targets[i];
        const rect = target.element.getBoundingClientRect();
        const estimatedWidth = Math.max(20, 10 + target.label.length * 8);
        const estimatedHeight = 16;

        let x = rect.left;
        let y = rect.top - 22;

        let guard = 0;
        while (
          placed.some((p) =>
            areBadgeRectsOverlapping(p, {
              x,
              y,
              w: estimatedWidth,
              h: estimatedHeight,
            }),
          ) &&
          guard < 12
        ) {
          if (y > 8) {
            y -= 14;
          } else {
            x += 14;
          }
          guard += 1;
        }

        placed.push({ x, y, w: estimatedWidth, h: estimatedHeight });

        badges.push({
          id: target.id,
          label: target.label,
          x,
          y,
          isSelected: i === selectedIndex,
          isCollocation: target.isCollocation,
        });
      }
      setQuickJumpBadges(badges);
    },
    [],
  );

  const enterQuickJump = useCallback(() => {
    markPodcastInteraction();
    cancelFocusReplayFlow();
    const targets = collectQuickJumpTargets();
    if (!targets.length) {
      addToast(
        "No clickable words/collocations in current subtitle.",
        "warning",
      );
      return;
    }

    quickJumpResumePlaybackRef.current = isPlaying;
    if (isPlaying) {
      onPause();
    }

    setQuickJumpActive(true);
    setQuickJumpTargets(targets);
    setQuickJumpIndex(0);
    setQuickJumpInput("");
    quickJumpInputRef.current = "";
    syncQuickJumpBadges(targets, 0);
    addToast(
      `Quick Jump active (${targets.length} targets). Type label, then Shift+K to query.`,
      "info",
    );
  }, [
    addToast,
    cancelFocusReplayFlow,
    collectQuickJumpTargets,
    isPlaying,
    markPodcastInteraction,
    onPause,
    syncQuickJumpBadges,
  ]);

  const exitQuickJump = useCallback(
    (resumePlayback = true) => {
      setQuickJumpActive(false);
      setQuickJumpTargets([]);
      setQuickJumpIndex(0);
      setQuickJumpInput("");
      quickJumpInputRef.current = "";
      setQuickJumpBadges([]);
      if (
        resumePlayback &&
        quickJumpResumePlaybackRef.current &&
        !selectedWord
      ) {
        quickJumpResumePlaybackRef.current = false;
        void onPlay();
        return;
      }
      quickJumpResumePlaybackRef.current = false;
    },
    [onPlay, selectedWord],
  );

  const runQuickJumpLookup = useCallback(
    (index: number) => {
      markPodcastInteraction();
      const target = quickJumpTargets[index];
      if (!target) return;
      setQuickJumpIndex(index);
      exitQuickJump(false);
      target.element.scrollIntoView({ block: "center", behavior: "smooth" });
      onLookupWord(target.word, target.sentence, target.keyWord);
    },
    [exitQuickJump, markPodcastInteraction, onLookupWord, quickJumpTargets],
  );

  useEffect(() => {
    quickJumpInputRef.current = quickJumpInput;
  }, [quickJumpInput]);

  useEffect(() => {
    clearQuickJumpStyles();
    if (!quickJumpActive || !quickJumpTargets.length) {
      setQuickJumpBadges([]);
      return;
    }

    quickJumpStyledElementsRef.current = quickJumpTargets.map(
      (item) => item.element,
    );
    for (let i = 0; i < quickJumpTargets.length; i++) {
      const target = quickJumpTargets[i];
      const selected = i === quickJumpIndex;
      target.element.style.outline = selected
        ? "2px solid rgb(var(--color-status-warning-fg-rgb) / 0.95)"
        : "2px dashed rgb(var(--color-status-warning-fg-rgb) / 0.85)";
      target.element.style.outlineOffset = "2px";
      target.element.style.borderRadius = "0.25rem";
      target.element.style.backgroundColor = target.isCollocation
        ? "rgb(var(--color-status-warning-fg-rgb) / 0.16)"
        : "rgb(var(--color-status-warning-fg-rgb) / 0.1)";
    }

    syncQuickJumpBadges(quickJumpTargets, quickJumpIndex);
    return () => {
      clearQuickJumpStyles();
    };
  }, [
    clearQuickJumpStyles,
    quickJumpActive,
    quickJumpTargets,
    quickJumpIndex,
    syncQuickJumpBadges,
  ]);

  useLayoutEffect(() => {
    if (!quickJumpActive || !quickJumpTargets.length) return;

    const sync = () => syncQuickJumpBadges(quickJumpTargets, quickJumpIndex);
    sync();

    const timer = window.setInterval(sync, 180);
    window.addEventListener("resize", sync);
    window.addEventListener("scroll", sync, true);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener("resize", sync);
      window.removeEventListener("scroll", sync, true);
    };
  }, [quickJumpActive, quickJumpTargets, quickJumpIndex, syncQuickJumpBadges]);

  return {
    quickJumpActive,
    quickJumpTargets,
    quickJumpIndex,
    setQuickJumpIndex,
    quickJumpInput,
    setQuickJumpInput,
    quickJumpInputRef,
    quickJumpBadges,
    enterQuickJump,
    exitQuickJump,
    runQuickJumpLookup,
  };
}
