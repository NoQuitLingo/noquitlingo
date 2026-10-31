import { isUsageErrorCode } from "@lumoralingo/api";
import type {
  ContextualLookupErrorCode,
  ContextualLookupTransportError,
} from "./contracts";

export interface ContextualLookupConversationError extends ContextualLookupTransportError {
  code: ContextualLookupErrorCode;
}

export interface ContextualLookupConversationMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: "complete" | "streaming" | "error";
  error?: ContextualLookupConversationError;
}

export type ContextualLookupConversationStatus =
  "idle" | "streaming" | "error" | "limit_reached";

export interface ContextualLookupConversationState {
  messages: ContextualLookupConversationMessage[];
  status: ContextualLookupConversationStatus;
  error: ContextualLookupConversationError | null;
  disabled: boolean;
}

export type ContextualLookupConversationAction =
  | {
      type: "start_new";
      userMessage: ContextualLookupConversationMessage;
      assistantMessage: ContextualLookupConversationMessage;
    }
  | { type: "start_retry"; assistantMessageId: string }
  | { type: "chunk"; assistantMessageId: string; content: string }
  | {
      type: "fail";
      assistantMessageId: string;
      error: ContextualLookupConversationError;
    }
  | { type: "done"; assistantMessageId: string }
  | { type: "cancel_active"; assistantMessageId?: string }
  | { type: "limit_reached" }
  | { type: "reset" };

export const INITIAL_CONTEXTUAL_LOOKUP_CONVERSATION_STATE: ContextualLookupConversationState =
  {
    messages: [],
    status: "idle",
    error: null,
    disabled: false,
  };

export function contextualLookupConversationReducer(
  state: ContextualLookupConversationState,
  action: ContextualLookupConversationAction,
): ContextualLookupConversationState {
  switch (action.type) {
    case "start_new":
      return {
        ...state,
        messages: [
          ...state.messages,
          action.userMessage,
          action.assistantMessage,
        ],
        status: "streaming",
        error: null,
      };
    case "start_retry":
      return {
        ...state,
        messages: state.messages.map((message) =>
          message.id === action.assistantMessageId &&
          message.role === "assistant"
            ? {
                ...message,
                content: "",
                status: "streaming",
                error: undefined,
              }
            : message,
        ),
        status: "streaming",
        error: null,
      };
    case "chunk":
      return {
        ...state,
        messages: state.messages.map((message) =>
          message.id === action.assistantMessageId &&
          message.role === "assistant" &&
          message.status === "streaming"
            ? { ...message, content: message.content + action.content }
            : message,
        ),
      };
    case "fail":
      return {
        ...state,
        messages: state.messages.map((message) =>
          message.id === action.assistantMessageId &&
          message.role === "assistant"
            ? { ...message, status: "error", error: action.error }
            : message,
        ),
        status: "error",
        error: action.error,
        disabled:
          state.disabled ||
          (!action.error.retryable && !isUsageErrorCode(action.error.code)),
      };
    case "done": {
      const messages = state.messages.map((message) =>
        message.id === action.assistantMessageId &&
        message.role === "assistant" &&
        message.status === "streaming"
          ? { ...message, status: "complete" as const, error: undefined }
          : message,
      );
      return {
        ...state,
        messages,
        status: "idle",
        error: null,
      };
    }
    case "cancel_active": {
      const assistantIndex = action.assistantMessageId
        ? state.messages.findIndex(
            (message) => message.id === action.assistantMessageId,
          )
        : state.messages.findIndex(
            (message) =>
              message.role === "assistant" && message.status === "streaming",
          );
      const removeFrom =
        assistantIndex > 0 ? assistantIndex - 1 : assistantIndex;
      const messages =
        assistantIndex >= 0
          ? state.messages.filter(
              (_message, index) =>
                index !== assistantIndex && index !== removeFrom,
            )
          : state.messages;
      return {
        ...state,
        messages,
        status: "idle",
        error: null,
      };
    }
    case "limit_reached":
      return { ...state, status: "limit_reached" };
    case "reset":
      return INITIAL_CONTEXTUAL_LOOKUP_CONVERSATION_STATE;
    default:
      return state;
  }
}
