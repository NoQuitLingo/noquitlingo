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
  | { type: "status"; status: Extract<MobileLiveCaptionStatus, "connecting" | "listening" | "paused" | "idle"> }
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

const MAX_RECENT_SEGMENTS = 3;

const isStageVisible = (status: MobileLiveCaptionStatus) =>
  visibleStatuses.has(status);

export function createInitialMobileLiveCaptionState(): MobileLiveCaptionState {
  return {
    status: "idle",
    stageVisible: false,
    partialText: "",
    recentSegments: [],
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
      stageVisible: isStageVisible(action.status),
      error: undefined,
    };
  }

  if (action.type === "delta") {
    return {
      ...state,
      partialText: `${state.partialText}${action.delta}`,
    };
  }

  if (action.type === "done") {
    const text = action.text.trim();
    return {
      ...state,
      status: "idle",
      stageVisible: false,
      partialText: "",
      recentSegments: text
        ? [...state.recentSegments, text].slice(-MAX_RECENT_SEGMENTS)
        : state.recentSegments,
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
