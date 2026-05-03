export type MobileLiveCaptionStatus =
  | "idle"
  | "connecting"
  | "listening"
  | "paused"
  | "unavailable"
  | "error";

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

const MAX_RECENT_SEGMENTS = 2;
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

function limitRecentSegments(segments: string[]): string[] {
  return segments
    .map((segment) => segment.trim())
    .filter(Boolean)
    .slice(-MAX_RECENT_SEGMENTS);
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
): { contextSegments: string[]; currentCaption: string } {
  const latestCaption = state.recentSegments.at(-1) || "";

  return {
    contextSegments: state.partialText
      ? state.recentSegments
      : state.recentSegments.slice(0, -1),
    currentCaption:
      state.partialText || latestCaption || "Listening for speech...",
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
      normalizeCaptionText(`${state.partialText}${action.delta}`),
    );
    const status = state.status === "paused" ? state.status : "listening";
    const recentSegments = limitRecentSegments([
      ...state.recentSegments,
      ...nextCaption.completed,
    ]);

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
    const recentSegments = limitRecentSegments([
      ...state.recentSegments,
      ...completed,
    ]);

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
