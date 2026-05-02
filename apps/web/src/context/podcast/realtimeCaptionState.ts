export type LiveCaptionStatus =
  | "idle"
  | "connecting"
  | "listening"
  | "paused"
  | "stopping"
  | "error";

export interface LiveCaptionState {
  status: LiveCaptionStatus;
  partialText: string;
  finalText: string;
  error?: string;
  isAvailable: boolean;
}

export type LiveCaptionAction =
  | { type: "availability"; isAvailable: boolean }
  | { type: "status"; status: LiveCaptionStatus }
  | { type: "delta"; delta: string }
  | { type: "done"; text?: string }
  | { type: "clear" }
  | { type: "clear-partial" }
  | { type: "error"; message: string };

export function createInitialLiveCaptionState(): LiveCaptionState {
  return {
    status: "idle",
    partialText: "",
    finalText: "",
    isAvailable: false,
  };
}

export function reduceLiveCaptionState(
  state: LiveCaptionState,
  action: LiveCaptionAction,
): LiveCaptionState {
  switch (action.type) {
    case "availability":
      return { ...state, isAvailable: action.isAvailable };
    case "status":
      return { ...state, status: action.status, error: undefined };
    case "delta":
      return {
        ...state,
        status: state.status === "paused" ? state.status : "listening",
        partialText: `${state.partialText}${action.delta}`,
        error: undefined,
      };
    case "done": {
      const text = (action.text || state.partialText).trim();
      return {
        ...state,
        status: "idle",
        partialText: "",
        finalText: text
          ? `${state.finalText}${state.finalText ? "\n" : ""}${text}`
          : state.finalText,
        error: undefined,
      };
    }
    case "clear":
      return { ...state, partialText: "", finalText: "", error: undefined };
    case "clear-partial":
      return { ...state, partialText: "" };
    case "error":
      return { ...state, status: "error", error: action.message };
    default:
      return state;
  }
}
