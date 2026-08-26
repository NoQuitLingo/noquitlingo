import type { components } from "@lumoralingo/api";
import type { LearningContextSceneKind } from "../learningContext";

export type ContextualLookupSceneKind = LearningContextSceneKind;

export interface ContextualLookupSourceInput {
  sourceType?: string;
  /** Current locator/source id. */
  sourceId?: string | null;
  /** Stable resource id shared with the active LearningContext surface. */
  resourceId?: string | null;
  sourceTitle?: string | null;
  chapterTitle?: string | null;
}

export interface ContextualLookupLocationInput {
  sentenceIndex?: number;
  segmentIndex?: number;
  pageIndex?: number;
  startSeconds?: number;
  endSeconds?: number;
  positionSeconds?: number;
}

export interface ContextualLookupSnippetInput {
  text: string;
  index?: number;
  startSeconds?: number;
  endSeconds?: number;
}

export interface ContextualLookupOriginInput {
  sourceTerm: string;
  relation?: string;
}

export interface OpenLookupInput {
  text: string;
  keyWord?: string;
  sentence?: string;
  sceneKind?: ContextualLookupSceneKind;
  source?: ContextualLookupSourceInput;
  location?: ContextualLookupLocationInput;
  contextWindow?: ContextualLookupSnippetInput[];
  lookupOrigin?: ContextualLookupOriginInput;
}

export interface ContextualLookupTarget {
  readonly text: string;
  readonly key_word?: string;
  readonly lookup_origin?: {
    readonly source_term: string;
    readonly relation?: string;
  };
}

export interface ContextualLookupSource {
  readonly type: string;
  readonly id?: string;
  readonly locator_id?: string;
  readonly title?: string;
  readonly chapter_title?: string;
}

export interface ContextualLookupSelection {
  readonly sentence: string;
  readonly sentence_index?: number;
  readonly segment_index?: number;
  readonly page_index?: number;
  readonly start_seconds?: number;
  readonly end_seconds?: number;
  readonly position_seconds?: number;
}

export interface ContextualLookupSnippet {
  readonly text: string;
  readonly index?: number;
  readonly start_seconds?: number;
  readonly end_seconds?: number;
}

export interface ContextualLookupScene {
  readonly kind: ContextualLookupSceneKind;
  readonly snippets: ReadonlyArray<ContextualLookupSnippet>;
}

export interface ContextualLookupContext {
  readonly version: 1;
  readonly target: ContextualLookupTarget;
  readonly source?: ContextualLookupSource;
  readonly selection: ContextualLookupSelection;
  readonly scene: ContextualLookupScene;
}

export interface ContextualLookupSession {
  readonly key: string;
  readonly context: ContextualLookupContext;
}

export type ContextualLookupHistoryRole = "user" | "assistant";

export interface ContextualLookupHistoryMessage {
  role: ContextualLookupHistoryRole;
  content: string;
}

export type ContextualLookupTurnRequest =
  components["schemas"]["ContextualLookupTurnRequest"];

export type ContextualLookupErrorCode =
  | "provider_unavailable"
  | "provider_timeout"
  | "upstream_error"
  | "empty_response"
  | "invalid_request"
  | "feature_unavailable"
  | "network_error"
  | "protocol_error";

export type ContextualLookupSseEvent =
  | { type: "chunk"; content: string }
  | {
      type: "error";
      code: ContextualLookupErrorCode;
      message: string;
      retryable: boolean;
    }
  | { type: "done" };

export interface ContextualLookupTransportError {
  code: ContextualLookupErrorCode;
  message: string;
  retryable: boolean;
}

export interface ContextualLookupStreamHandlers {
  onEvent(event: ContextualLookupSseEvent): void;
  onTransportError(error: ContextualLookupTransportError): void;
}

export interface ContextualLookupStreamClient {
  streamTurn(
    request: ContextualLookupTurnRequest,
    handlers: ContextualLookupStreamHandlers,
  ): () => void;
}
