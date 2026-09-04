export type MobileLiveCaptionStatus =
  "idle" | "connecting" | "listening" | "paused" | "unavailable" | "error";

export interface MobileLiveCaptionState {
  status: MobileLiveCaptionStatus;
  stageVisible: boolean;
  partialText: string;
  recentSegments: string[];
  error?: string;
}

export type MobileLiveCaptionAction =
  | {
      type: "status";
      status: Extract<
        MobileLiveCaptionStatus,
        "connecting" | "listening" | "paused" | "idle"
      >;
    }
  | { type: "partial"; text: string }
  | { type: "delta"; delta: string }
  | { type: "done"; text: string }
  | { type: "clear-partial" }
  | { type: "unavailable"; message: string }
  | { type: "error"; message: string }
  | { type: "clear" };

const visibleStatuses = new Set<MobileLiveCaptionStatus>([
  "connecting",
  "listening",
  "paused",
]);

const MAX_PARTIAL_CAPTION_CHARS = 180;

const isStageVisible = (
  status: MobileLiveCaptionStatus,
  partialText = "",
  recentSegments: string[] = [],
) =>
  visibleStatuses.has(status) || Boolean(partialText || recentSegments.length);

function normalizeCaptionText(text: string): string {
  return text.replace(/\s+/g, " ").replace(/^\s+/, "");
}

function tokenizeCaptionText(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[.,!?;:"'()[\]{}，。！？；：、]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

function commonPrefixTokenCount(left: string[], right: string[]): number {
  const limit = Math.min(left.length, right.length);
  let count = 0;
  while (count < limit && left[count] === right[count]) {
    count += 1;
  }
  return count;
}

function tokenOverlapRatio(left: string[], right: string[]): number {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  const denominator = Math.min(leftSet.size, rightSet.size);
  if (!denominator) return 0;

  let overlap = 0;
  for (const token of leftSet) {
    if (rightSet.has(token)) overlap += 1;
  }
  return overlap / denominator;
}

function isLikelyCaptionRevision(previous: string, next: string): boolean {
  const previousTokens = tokenizeCaptionText(previous);
  const nextTokens = tokenizeCaptionText(next);
  const normalizedPrevious = previousTokens.join(" ");
  const normalizedNext = nextTokens.join(" ");

  if (!normalizedPrevious || !normalizedNext) return false;
  if (normalizedPrevious === normalizedNext) return true;

  const commonPrefix = commonPrefixTokenCount(previousTokens, nextTokens);
  if (commonPrefix >= 3) return true;

  return (
    commonPrefix >= 2 && tokenOverlapRatio(previousTokens, nextTokens) >= 0.55
  );
}

function composeCaptionText(partialText: string, delta: string): string {
  const normalizedPartial = normalizeCaptionText(partialText).trim();
  const normalizedDelta = normalizeCaptionText(delta).trim();

  if (!normalizedPartial) return normalizedDelta;
  if (!normalizedDelta) return normalizedPartial;
  if (normalizedDelta.startsWith(normalizedPartial)) return normalizedDelta;
  if (isLikelyCaptionRevision(normalizedPartial, normalizedDelta)) {
    return normalizedDelta;
  }

  return normalizeCaptionText(`${partialText}${delta}`);
}

function normalizeRecentSegments(segments: string[]): string[] {
  return segments.map((segment) => segment.trim()).filter(Boolean);
}

function mergeRecentSegments(existing: string[], incoming: string[]): string[] {
  const merged = normalizeRecentSegments(existing);
  for (const segment of normalizeRecentSegments(incoming)) {
    const previous = merged.at(-1);
    if (previous && isLikelyCaptionRevision(previous, segment)) {
      merged[merged.length - 1] = segment;
    } else {
      merged.push(segment);
    }
  }
  return merged;
}

function trimPartialCaption(text: string): string {
  if (text.length <= MAX_PARTIAL_CAPTION_CHARS) return text;

  const tail = text.slice(-MAX_PARTIAL_CAPTION_CHARS);
  const firstSpace = tail.search(/\s/);
  return firstSpace > 0 ? tail.slice(firstSpace + 1) : tail;
}

function splitCompletedCaptionSegments(text: string): {
  completed: string[];
  partialText: string;
} {
  const completed: string[] = [];
  let consumedUntil = 0;
  const segmentPattern = /[^.!?;:]+[.!?;:]+["')\]]?(?=\s|$)/g;
  let match: RegExpExecArray | null;

  while ((match = segmentPattern.exec(text)) !== null) {
    const segment = match[0].trim();
    if (segment) completed.push(segment);
    consumedUntil = segmentPattern.lastIndex;
  }

  return {
    completed,
    partialText: trimPartialCaption(
      text.slice(consumedUntil).replace(/^\s+/, ""),
    ),
  };
}

export function createInitialMobileLiveCaptionState(): MobileLiveCaptionState {
  return {
    status: "idle",
    stageVisible: false,
    partialText: "",
    recentSegments: [],
  };
}

export function getMobileLiveCaptionDisplay(
  state: Pick<MobileLiveCaptionState, "partialText" | "recentSegments">,
  listeningFallback = "",
): { contextSegments: string[]; currentCaption: string } {
  const latestCaption = state.recentSegments.at(-1) || "";

  return {
    contextSegments: state.partialText
      ? state.recentSegments
      : state.recentSegments.slice(0, -1),
    currentCaption: state.partialText || latestCaption || listeningFallback,
  };
}

export function reduceMobileLiveCaptionState(
  state: MobileLiveCaptionState,
  action: MobileLiveCaptionAction,
): MobileLiveCaptionState {
  if (action.type === "status") {
    return {
      ...state,
      status: action.status,
      stageVisible: isStageVisible(
        action.status,
        state.partialText,
        state.recentSegments,
      ),
      error: undefined,
    };
  }

  if (action.type === "delta") {
    const nextCaption = splitCompletedCaptionSegments(
      composeCaptionText(state.partialText, action.delta),
    );
    const status = state.status === "paused" ? state.status : "listening";
    const recentSegments = mergeRecentSegments(
      state.recentSegments,
      nextCaption.completed,
    );

    return {
      ...state,
      status,
      stageVisible: isStageVisible(
        status,
        nextCaption.partialText,
        recentSegments,
      ),
      partialText: nextCaption.partialText,
      recentSegments,
      error: undefined,
    };
  }

  if (action.type === "partial") {
    const nextCaption = splitCompletedCaptionSegments(
      normalizeCaptionText(action.text),
    );
    const status = state.status === "paused" ? state.status : "listening";
    const recentSegments = normalizeRecentSegments(nextCaption.completed);
    return {
      ...state,
      status,
      stageVisible: isStageVisible(
        status,
        nextCaption.partialText,
        recentSegments,
      ),
      partialText: nextCaption.partialText,
      recentSegments,
      error: undefined,
    };
  }

  if (action.type === "done") {
    const finalCaption = splitCompletedCaptionSegments(
      normalizeCaptionText(action.text || state.partialText),
    );
    const completed = [...finalCaption.completed];
    const trailingText = finalCaption.partialText.trim();
    if (trailingText) completed.push(trailingText);
    const recentSegments = mergeRecentSegments(state.recentSegments, completed);

    return {
      ...state,
      status: "idle",
      stageVisible: isStageVisible("idle", "", recentSegments),
      partialText: "",
      recentSegments,
      error: undefined,
    };
  }

  if (action.type === "clear-partial") {
    return {
      ...state,
      partialText: "",
      recentSegments: [],
      error: undefined,
    };
  }

  if (action.type === "unavailable") {
    return {
      ...state,
      status: "unavailable",
      stageVisible: false,
      partialText: "",
      error: action.message,
    };
  }

  if (action.type === "error") {
    return {
      ...state,
      status: "error",
      stageVisible: false,
      partialText: "",
      error: action.message,
    };
  }

  return createInitialMobileLiveCaptionState();
}
