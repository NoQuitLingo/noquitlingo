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
  centerX: number;
  y: number;
  width: number;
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
const QUICK_JUMP_BADGE_HEIGHT = 14;
const QUICK_JUMP_BADGE_GAP = 2;
const QUICK_JUMP_BADGE_LANE_STEP =
  QUICK_JUMP_BADGE_HEIGHT + QUICK_JUMP_BADGE_GAP;
const QUICK_JUMP_BADGE_HORIZONTAL_GAP = 1;
const QUICK_JUMP_TEXT_CLEARANCE = 3;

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

const estimateQuickJumpBadgeWidth = (label: string): number =>
  label.length > 1 ? 24 : 18;

interface PositionedQuickJumpTarget {
  target: QuickJumpLayoutTarget;
  centerX: number;
  width: number;
  lane: number;
}

const positionQuickJumpTargets = (
  targets: QuickJumpLayoutTarget[],
): PositionedQuickJumpTarget[] =>
  groupQuickJumpTargetsByVisualRow(targets).flatMap((row) => {
    const laneRightEdges: number[] = [];

    return row.items.map((target) => {
      const width = estimateQuickJumpBadgeWidth(target.label);
      const centerX = target.rect.left + target.rect.width / 2;
      const left = centerX - width / 2;
      const right = centerX + width / 2;
      let lane = laneRightEdges.findIndex(
        (rightEdge) => left >= rightEdge + QUICK_JUMP_BADGE_HORIZONTAL_GAP,
      );
      if (lane < 0) lane = laneRightEdges.length;
      laneRightEdges[lane] = right;

      return { target, centerX, width, lane };
    });
  });

export interface QuickJumpTextSpacing {
  lineHeight: number;
  paddingTop: number;
  laneCount: number;
}

export function calculateQuickJumpTextSpacing(
  targets: QuickJumpLayoutTarget[],
  currentLineHeight: number,
  currentPaddingTop: number,
): QuickJumpTextSpacing {
  if (targets.length === 0) {
    return {
      lineHeight: currentLineHeight,
      paddingTop: currentPaddingTop,
      laneCount: 0,
    };
  }

  const positioned = positionQuickJumpTargets(targets);
  const laneCount = Math.max(...positioned.map((item) => item.lane)) + 1;
  const textHeight = Math.max(...targets.map((target) => target.rect.height));
  const badgeLaneHeight = laneCount * QUICK_JUMP_BADGE_LANE_STEP;
  const lineHeight = Math.ceil(
    Math.max(
      currentLineHeight,
      textHeight + badgeLaneHeight + QUICK_JUMP_TEXT_CLEARANCE,
    ),
  );
  const topLeading = Math.max(0, (lineHeight - textHeight) / 2);
  const paddingTop = Math.max(
    currentPaddingTop,
    Math.ceil(badgeLaneHeight + QUICK_JUMP_TEXT_CLEARANCE - topLeading),
  );

  return { lineHeight, paddingTop, laneCount };
}

export function layoutQuickJumpBadges(
  targets: QuickJumpLayoutTarget[],
): QuickJumpBadge[] {
  return positionQuickJumpTargets(targets).map(
    ({ target, centerX, width, lane }) => ({
      id: target.id,
      label: target.label,
      centerX,
      y:
        target.rect.top -
        QUICK_JUMP_BADGE_LANE_STEP -
        lane * QUICK_JUMP_BADGE_LANE_STEP,
      width,
      isSelected: target.isSelected,
      isCollocation: target.isCollocation,
    }),
  );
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
  onLookupPlaybackIntent?: (shouldResumePlayback: boolean) => void;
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
  onLookupPlaybackIntent,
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
      paddingTop: string;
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
      item.element.style.paddingTop = item.paddingTop;
      item.element.removeAttribute("data-quick-jump-spacing");
    }
    quickJumpStyledContainersRef.current = [];
  }, []);

  const applyQuickJumpTextSpacing = useCallback(
    (targets: QuickJumpTarget[]) => {
      const textContainer = targets[0]?.element.closest<HTMLElement>(
        '[data-audio-segment-text="true"]',
      );
      if (!textContainer) return;

      if (
        !quickJumpStyledContainersRef.current.some(
          (item) => item.element === textContainer,
        )
      ) {
        quickJumpStyledContainersRef.current.push({
          element: textContainer,
          lineHeight: textContainer.style.lineHeight,
          paddingTop: textContainer.style.paddingTop,
        });
      }

      const computedStyle = window.getComputedStyle(textContainer);
      const fontSize = Number.parseFloat(computedStyle.fontSize) || 16;
      const currentLineHeight =
        Number.parseFloat(computedStyle.lineHeight) || fontSize * 1.375;
      const currentPaddingTop =
        Number.parseFloat(computedStyle.paddingTop) || 0;
      const spacing = calculateQuickJumpTextSpacing(
        targets.map((target) => ({
          id: target.id,
          label: target.label,
          rect: getElementQuickJumpRect(target.element),
          isSelected: false,
          isCollocation: target.isCollocation,
        })),
        currentLineHeight,
        currentPaddingTop,
      );

      textContainer.style.lineHeight = `${spacing.lineHeight}px`;
      textContainer.style.paddingTop = `${spacing.paddingTop}px`;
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
    if (!activeSegment || activeSegment.dataset.audioSegmentMasked === "true") {
      return [];
    }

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
  }, [activeSegmentIndex, playerShellRef]);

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
    applyQuickJumpTextSpacing(targets);
    syncQuickJumpBadges(targets, 0);
    addToast(
      `Quick Jump active (${targets.length} targets). Type label, then Enter or Shift+K to query.`,
      "info",
    );
  }, [
    addToast,
    applyQuickJumpTextSpacing,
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
      onLookupPlaybackIntent?.(quickJumpResumePlaybackRef.current);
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
      onLookupPlaybackIntent,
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

    const sync = () => {
      applyQuickJumpTextSpacing(quickJumpTargets);
      syncQuickJumpBadges(quickJumpTargets, quickJumpIndex);
    };
    sync();

    const timer = window.setInterval(sync, 180);
    window.addEventListener("resize", sync);
    window.addEventListener("scroll", sync, true);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener("resize", sync);
      window.removeEventListener("scroll", sync, true);
    };
  }, [
    applyQuickJumpTextSpacing,
    quickJumpActive,
    quickJumpTargets,
    quickJumpIndex,
    syncQuickJumpBadges,
  ]);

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
