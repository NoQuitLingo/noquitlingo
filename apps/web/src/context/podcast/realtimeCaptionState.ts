export type LiveCaptionStatus =
  | "idle"
  | "connecting"
  | "listening"
  | "synced"
  | "paused"
  | "stopping"
  | "error";

export type LiveCaptionSource = "prepared" | "realtime" | null;

export interface LiveCaptionState {
  status: LiveCaptionStatus;
  source: LiveCaptionSource;
  partialText: string;
  recentSegments: string[];
  error?: string;
  isAvailable: boolean;
}

export type LiveCaptionAction =
  | { type: "availability"; isAvailable: boolean }
  | { type: "source"; source: LiveCaptionSource }
  | { type: "status"; status: LiveCaptionStatus }
  | {
      type: "prepared-sync";
      status: "synced" | "paused";
      partialText: string;
      recentSegments: string[];
    }
  | { type: "partial"; text: string }
  | { type: "delta"; delta: string }
  | { type: "done"; text?: string }
  | { type: "clear" }
  | { type: "clear-partial" }
  | { type: "error"; message: string };

export function createInitialLiveCaptionState(): LiveCaptionState {
  return {
    status: "idle",
    source: null,
    partialText: "",
    recentSegments: [],
    isAvailable: false,
  };
}

const MAX_RECENT_CAPTION_SEGMENTS = 2;
const MAX_PARTIAL_CAPTION_CHARS = 180;

function normalizeCaptionText(text: string): string {
  return text.replace(/\s+/g, " ").replace(/^\s+/, "");
}

function limitRecentSegments(segments: string[]): string[] {
  return segments
    .map((segment) => segment.trim())
    .filter(Boolean)
    .slice(-MAX_RECENT_CAPTION_SEGMENTS);
}

function captionSegmentsEqual(left: string[], right: string[]): boolean {
  return (
    left.length === right.length &&
    left.every((segment, index) => segment === right[index])
  );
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

export function reduceLiveCaptionState(
  state: LiveCaptionState,
  action: LiveCaptionAction,
): LiveCaptionState {
  switch (action.type) {
    case "availability":
      return { ...state, isAvailable: action.isAvailable };
    case "source":
      return { ...state, source: action.source };
    case "status":
      return { ...state, status: action.status, error: undefined };
    case "prepared-sync": {
      const recentSegments = limitRecentSegments(action.recentSegments);
      if (
        state.status === action.status &&
        state.source === "prepared" &&
        state.partialText === action.partialText &&
        captionSegmentsEqual(state.recentSegments, recentSegments) &&
        state.error === undefined
      ) {
        return state;
      }
      return {
        ...state,
        status: action.status,
        source: "prepared",
        partialText: action.partialText,
        recentSegments,
        error: undefined,
      };
    }
    case "partial": {
      const nextCaption = splitCompletedCaptionSegments(
        normalizeCaptionText(action.text),
      );
      return {
        ...state,
        status: state.status === "paused" ? state.status : "listening",
        source: "realtime",
        partialText: nextCaption.partialText,
        recentSegments: limitRecentSegments(nextCaption.completed),
        error: undefined,
      };
    }
    case "delta": {
      const nextCaption = splitCompletedCaptionSegments(
        normalizeCaptionText(`${state.partialText}${action.delta}`),
      );
      return {
        ...state,
        status: state.status === "paused" ? state.status : "listening",
        source: "realtime",
        partialText: nextCaption.partialText,
        recentSegments: limitRecentSegments([
          ...state.recentSegments,
          ...nextCaption.completed,
        ]),
        error: undefined,
      };
    }
    case "done": {
      const finalCaption = splitCompletedCaptionSegments(
        normalizeCaptionText(action.text || state.partialText),
      );
      const completed = [...finalCaption.completed];
      const trailingText = finalCaption.partialText.trim();
      if (trailingText) completed.push(trailingText);
      return {
        ...state,
        status: "idle",
        partialText: "",
        recentSegments: limitRecentSegments([
          ...state.recentSegments,
          ...completed,
        ]),
        error: undefined,
      };
    }
    case "clear":
      return {
        ...state,
        partialText: "",
        recentSegments: [],
        error: undefined,
      };
    case "clear-partial":
      return { ...state, partialText: "", recentSegments: [] };
    case "error":
      return { ...state, status: "error", error: action.message };
    default:
      return state;
  }
}
