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

export interface QuickJumpRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface QuickJumpLayoutTarget {
  id: string;
  label: string;
  rect: QuickJumpRect;
  isSelected: boolean;
  isCollocation: boolean;
}

interface QuickJumpRow<T extends { rect: QuickJumpRect }> {
  top: number;
  bottom: number;
  items: T[];
}

export const QUICK_JUMP_CHARS = "asdfghjlqwertyuiopzxcvbnm";
const QUICK_JUMP_ROW_TOLERANCE_PX = 10;
const QUICK_JUMP_BADGE_HEIGHT = 18;
const QUICK_JUMP_BADGE_GAP = 3;
const QUICK_JUMP_VIEWPORT_PADDING = 6;
const QUICK_JUMP_TEXT_LINE_HEIGHT = "2.55";
const QUICK_JUMP_TEXT_WORD_SPACING = "0.18rem";
const QUICK_JUMP_TEXT_PADDING_TOP = "0.45rem";
const QUICK_JUMP_TEXT_PADDING_BOTTOM = "0.65rem";

export const buildQuickJumpLabels = (count: number): string[] => {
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

const toQuickJumpRect = (rect: DOMRect | ClientRect): QuickJumpRect => ({
  left: rect.left,
  top: rect.top,
  right: rect.right,
  bottom: rect.bottom,
  width: rect.width,
  height: rect.height,
});

const getElementQuickJumpRect = (element: HTMLElement): QuickJumpRect => {
  const rects = Array.from(element.getClientRects()).filter(
    (rect) => rect.width > 0 && rect.height > 0,
  );
  const rect = rects[0] ?? element.getBoundingClientRect();
  return toQuickJumpRect(rect);
};

export function groupQuickJumpTargetsByVisualRow<
  T extends { rect: QuickJumpRect },
>(targets: T[]): Array<QuickJumpRow<T>> {
  const rows: Array<QuickJumpRow<T>> = [];
  const sorted = [...targets].sort(
    (left, right) =>
      left.rect.top - right.rect.top || left.rect.left - right.rect.left,
  );

  for (const target of sorted) {
    const centerY = target.rect.top + target.rect.height / 2;
    const row = rows.find(
      (candidate) =>
        Math.abs(target.rect.top - candidate.top) <=
          QUICK_JUMP_ROW_TOLERANCE_PX ||
        (centerY >= candidate.top - QUICK_JUMP_ROW_TOLERANCE_PX &&
          centerY <= candidate.bottom + QUICK_JUMP_ROW_TOLERANCE_PX),
    );

    if (row) {
      row.top = Math.min(row.top, target.rect.top);
      row.bottom = Math.max(row.bottom, target.rect.bottom);
      row.items.push(target);
    } else {
      rows.push({
        top: target.rect.top,
        bottom: target.rect.bottom,
        items: [target],
      });
    }
  }

  return rows
    .sort((left, right) => left.top - right.top)
    .map((row) => ({
      ...row,
      items: [...row.items].sort(
        (left, right) =>
          left.rect.left - right.rect.left || left.rect.top - right.rect.top,
      ),
    }));
}

export function sortQuickJumpTargetsByVisualPosition<
  T extends { rect: QuickJumpRect },
>(targets: T[]): T[] {
  return groupQuickJumpTargetsByVisualRow(targets).flatMap((row) => row.items);
}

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

const estimateQuickJumpBadgeWidth = (label: string): number =>
  Math.max(20, 12 + label.length * 8);

const toBadgeCollisionRect = (
  point: { x: number; y: number },
  badgeWidth: number,
) => ({
  x: point.x,
  y: point.y,
  w: badgeWidth,
  h: QUICK_JUMP_BADGE_HEIGHT,
});

const clamp = (value: number, min: number, max: number): number => {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
};

const uniquePositions = (values: number[]): number[] => {
  const seen = new Set<number>();
  const result: number[] = [];
  for (const value of values) {
    const rounded = Math.round(value);
    if (seen.has(rounded)) continue;
    seen.add(rounded);
    result.push(rounded);
  }
  return result;
};

const createBadgeCandidates = ({
  target,
  badgeWidth,
  viewportWidth,
}: {
  target: QuickJumpLayoutTarget;
  badgeWidth: number;
  viewportWidth: number;
}): Array<{ x: number; y: number }> => {
  const maxX = viewportWidth - badgeWidth - QUICK_JUMP_VIEWPORT_PADDING;
  const centeredX =
    target.rect.left + target.rect.width / 2 - badgeWidth / 2;
  const xPositions = uniquePositions(
    [
      centeredX,
      target.rect.left,
      target.rect.right - badgeWidth,
      target.rect.left - badgeWidth - QUICK_JUMP_BADGE_GAP,
      target.rect.right + QUICK_JUMP_BADGE_GAP,
    ].map((x) => clamp(x, QUICK_JUMP_VIEWPORT_PADDING, maxX)),
  );

  const aboveTargetY =
    target.rect.top - QUICK_JUMP_BADGE_HEIGHT - QUICK_JUMP_BADGE_GAP;
  const yPositions = [aboveTargetY];

  return uniquePositions(yPositions).flatMap((y) =>
    xPositions.map((x) => ({
      x,
      y: Math.max(QUICK_JUMP_VIEWPORT_PADDING, y),
    })),
  );
};

export function layoutQuickJumpBadges(
  targets: QuickJumpLayoutTarget[],
  viewportWidth = typeof window !== "undefined" &&
  Number.isFinite(window.innerWidth)
    ? window.innerWidth
    : 1440,
): QuickJumpBadge[] {
  const badges: QuickJumpBadge[] = [];
  const placed: Array<{ x: number; y: number; w: number; h: number }> = [];
  const rows = groupQuickJumpTargetsByVisualRow(targets);

  rows.forEach((row) => {
    for (const target of row.items) {
      const badgeWidth = estimateQuickJumpBadgeWidth(target.label);
      const maxX = viewportWidth - badgeWidth - QUICK_JUMP_VIEWPORT_PADDING;
      const candidates = createBadgeCandidates({
        target,
        badgeWidth,
        viewportWidth,
      });
      const fallback = candidates[0] ?? {
        x: clamp(
          target.rect.left + target.rect.width / 2 - badgeWidth / 2,
          QUICK_JUMP_VIEWPORT_PADDING,
          maxX,
        ),
        y: Math.max(
          QUICK_JUMP_VIEWPORT_PADDING,
          target.rect.top - QUICK_JUMP_BADGE_HEIGHT - QUICK_JUMP_BADGE_GAP,
        ),
      };
      const chosen =
        candidates.find((candidate) => {
          const candidateRect = toBadgeCollisionRect(candidate, badgeWidth);
          return !placed.some((existing) =>
            areBadgeRectsOverlapping(existing, candidateRect),
          );
        }) ?? fallback;

      placed.push({
        x: chosen.x,
        y: chosen.y,
        w: badgeWidth,
        h: QUICK_JUMP_BADGE_HEIGHT,
      });
      badges.push({
        id: target.id,
        label: target.label,
        x: chosen.x,
        y: chosen.y,
        isSelected: target.isSelected,
        isCollocation: target.isCollocation,
      });
    }
  });

  return badges;
}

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
  onQuickJumpLookup?: (event: QuickJumpLookupEvent) => void;
}

interface QuickJumpLookupTrigger {
  inputMethod: "keyboard";
  key: string;
}

export interface QuickJumpLookupEvent {
  word: string;
  sentence: string;
  keyWord?: string;
  label: string;
  targetIndex: number;
  activeSegmentIndex: number;
  isCollocation: boolean;
  inputMethod: "keyboard";
  key?: string;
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
  onQuickJumpLookup,
}: UseQuickJumpParams) {
  const [quickJumpActive, setQuickJumpActive] = useState(false);
  const [quickJumpTargets, setQuickJumpTargets] = useState<QuickJumpTarget[]>(
    [],
  );
  const [quickJumpIndex, setQuickJumpIndex] = useState(0);
  const [quickJumpInput, setQuickJumpInput] = useState("");
  const [quickJumpBadges, setQuickJumpBadges] = useState<QuickJumpBadge[]>([]);
  const quickJumpStyledElementsRef = useRef<HTMLElement[]>([]);
  const quickJumpStyledContainersRef = useRef<
    Array<{
      element: HTMLElement;
      lineHeight: string;
      wordSpacing: string;
      paddingTop: string;
      paddingBottom: string;
    }>
  >([]);
  const quickJumpResumePlaybackRef = useRef(false);
  const quickJumpInputRef = useRef("");

  const clearQuickJumpTargetStyles = useCallback(() => {
    for (const element of quickJumpStyledElementsRef.current) {
      element.style.outline = "";
      element.style.outlineOffset = "";
      element.style.backgroundColor = "";
      element.style.borderRadius = "";
    }
    quickJumpStyledElementsRef.current = [];
  }, []);

  const clearQuickJumpTextSpacing = useCallback(() => {
    for (const item of quickJumpStyledContainersRef.current) {
      item.element.style.lineHeight = item.lineHeight;
      item.element.style.wordSpacing = item.wordSpacing;
      item.element.style.paddingTop = item.paddingTop;
      item.element.style.paddingBottom = item.paddingBottom;
      item.element.removeAttribute("data-quick-jump-spacing");
    }
    quickJumpStyledContainersRef.current = [];
  }, []);

  const applyQuickJumpTextSpacing = useCallback(
    (activeSegment: HTMLElement) => {
      const textContainer =
        activeSegment.querySelector<HTMLElement>(
          '[data-audio-segment-text="true"]',
        ) ?? activeSegment;

      if (
        quickJumpStyledContainersRef.current.some(
          (item) => item.element === textContainer,
        )
      ) {
        return;
      }

      quickJumpStyledContainersRef.current.push({
        element: textContainer,
        lineHeight: textContainer.style.lineHeight,
        wordSpacing: textContainer.style.wordSpacing,
        paddingTop: textContainer.style.paddingTop,
        paddingBottom: textContainer.style.paddingBottom,
      });
      textContainer.style.lineHeight = QUICK_JUMP_TEXT_LINE_HEIGHT;
      textContainer.style.wordSpacing = QUICK_JUMP_TEXT_WORD_SPACING;
      textContainer.style.paddingTop = QUICK_JUMP_TEXT_PADDING_TOP;
      textContainer.style.paddingBottom = QUICK_JUMP_TEXT_PADDING_BOTTOM;
      textContainer.setAttribute("data-quick-jump-spacing", "true");
    },
    [],
  );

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

    applyQuickJumpTextSpacing(activeSegment);

    const clickable = Array.from(
      activeSegment.querySelectorAll<HTMLElement>(
        "span[data-word][data-sentence]",
      ),
    ).filter((el) => Boolean(el.dataset.word?.trim()));

    const orderedTargets = sortQuickJumpTargetsByVisualPosition(
      clickable.map((element) => ({
        element,
        rect: getElementQuickJumpRect(element),
      })),
    );
    const labels = buildQuickJumpLabels(orderedTargets.length);
    return orderedTargets.map(({ element }, idx) => ({
      id: `jump-${idx}`,
      label: labels[idx] || "",
      word: (element.dataset.word || "").trim().toLowerCase(),
      sentence: (element.dataset.sentence || "").trim(),
      keyWord: element.dataset.keyWord?.trim() || undefined,
      isCollocation: element.dataset.collocation === "true",
      element,
    }));
  }, [activeSegmentIndex, applyQuickJumpTextSpacing, playerShellRef]);

  const syncQuickJumpBadges = useCallback(
    (targets: QuickJumpTarget[], selectedIndex: number) => {
      setQuickJumpBadges(
        layoutQuickJumpBadges(
          targets.map((target, index) => ({
            id: target.id,
            label: target.label,
            rect: getElementQuickJumpRect(target.element),
            isSelected: index === selectedIndex,
            isCollocation: target.isCollocation,
          })),
        ),
      );
    },
    [],
  );

  const enterQuickJump = useCallback(() => {
    markPodcastInteraction();
    cancelFocusReplayFlow();
    clearQuickJumpTargetStyles();
    clearQuickJumpTextSpacing();
    const targets = collectQuickJumpTargets();
    if (!targets.length) {
      clearQuickJumpTextSpacing();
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
      `Quick Jump active (${targets.length} targets). Type label, then Enter or Shift+K to query.`,
      "info",
    );
  }, [
    addToast,
    cancelFocusReplayFlow,
    clearQuickJumpTargetStyles,
    clearQuickJumpTextSpacing,
    collectQuickJumpTargets,
    isPlaying,
    markPodcastInteraction,
    onPause,
    syncQuickJumpBadges,
  ]);

  const exitQuickJump = useCallback(
    (resumePlayback = true) => {
      clearQuickJumpTargetStyles();
      clearQuickJumpTextSpacing();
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
    [
      clearQuickJumpTargetStyles,
      clearQuickJumpTextSpacing,
      onPlay,
      selectedWord,
    ],
  );

  const runQuickJumpLookup = useCallback(
    (index: number, trigger?: QuickJumpLookupTrigger) => {
      markPodcastInteraction();
      const target = quickJumpTargets[index];
      if (!target) return;
      setQuickJumpIndex(index);
      exitQuickJump(false);
      target.element.scrollIntoView({ block: "center", behavior: "smooth" });
      onQuickJumpLookup?.({
        word: target.word,
        sentence: target.sentence,
        keyWord: target.keyWord,
        label: target.label,
        targetIndex: index,
        activeSegmentIndex,
        isCollocation: target.isCollocation,
        inputMethod: trigger?.inputMethod || "keyboard",
        key: trigger?.key,
      });
      onLookupWord(target.word, target.sentence, target.keyWord);
    },
    [
      activeSegmentIndex,
      exitQuickJump,
      markPodcastInteraction,
      onLookupWord,
      onQuickJumpLookup,
      quickJumpTargets,
    ],
  );

  useEffect(() => {
    quickJumpInputRef.current = quickJumpInput;
  }, [quickJumpInput]);

  useEffect(() => {
    clearQuickJumpTargetStyles();
    if (!quickJumpActive || !quickJumpTargets.length) {
      setQuickJumpBadges([]);
      clearQuickJumpTextSpacing();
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
      clearQuickJumpTargetStyles();
    };
  }, [
    clearQuickJumpTargetStyles,
    clearQuickJumpTextSpacing,
    quickJumpActive,
    quickJumpTargets,
    quickJumpIndex,
    syncQuickJumpBadges,
  ]);

  useEffect(() => {
    return () => {
      clearQuickJumpTargetStyles();
      clearQuickJumpTextSpacing();
    };
  }, [clearQuickJumpTargetStyles, clearQuickJumpTextSpacing]);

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
