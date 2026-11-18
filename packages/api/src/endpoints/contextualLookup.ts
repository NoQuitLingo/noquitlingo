import { authFetch } from "../auth";
import type { components } from "../schema";

export const CONTEXTUAL_LOOKUP_FOLLOW_UP_PATH =
  "/api/contextual-lookup/follow-up" as const;

type GeneratedTurnRequest =
  components["schemas"]["ContextualLookupTurnRequest"];
export type ContextualLookupTurnRequest = Omit<
  GeneratedTurnRequest,
  "context"
> & {
  context: Omit<GeneratedTurnRequest["context"], "target"> & {
    target: Omit<GeneratedTurnRequest["context"]["target"], "kind"> & {
      kind?: "lexical" | "sentence";
    };
  };
};

export function buildContextualLookupFollowUpRequestInit(
  request: ContextualLookupTurnRequest,
  signal?: AbortSignal,
): RequestInit {
  return {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify(request),
    ...(signal ? { signal } : {}),
  };
}

export const contextualLookupApi = {
  streamFollowUp(
    request: ContextualLookupTurnRequest,
    signal?: AbortSignal,
  ): Promise<Response> {
    return authFetch(
      CONTEXTUAL_LOOKUP_FOLLOW_UP_PATH,
      buildContextualLookupFollowUpRequestInit(request, signal),
    );
  },
};
