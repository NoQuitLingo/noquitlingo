import { beforeEach, describe, expect, it, vi } from "vitest";

const { authFetch } = vi.hoisted(() => ({ authFetch: vi.fn() }));

vi.mock("../auth", () => ({ authFetch }));

import {
  CONTEXTUAL_LOOKUP_FOLLOW_UP_PATH,
  buildContextualLookupFollowUpRequestInit,
  contextualLookupApi,
  type ContextualLookupTurnRequest,
} from "./contextualLookup";

const request: ContextualLookupTurnRequest = {
  learning_language: "en",
  explanation_locale: "zh-CN",
  context: {
    version: 1,
    target: { text: "opaque" },
    source: { type: "reading", id: "article-1" },
    selection: { sentence: "The rule was opaque.", sentence_index: 2 },
    scene: {
      kind: "reading",
      snippets: [{ index: 2, text: "The rule was opaque." }],
    },
  },
  dictionary_source_ids: [],
  initial_explanation: "",
  history: [],
  question: "What tone does it have?",
};

describe("contextualLookupApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authFetch.mockResolvedValue(new Response("", { status: 200 }));
  });

  it("builds the generated request contract for an authenticated SSE POST", async () => {
    const controller = new AbortController();

    await contextualLookupApi.streamFollowUp(request, controller.signal);

    expect(authFetch).toHaveBeenCalledWith(
      CONTEXTUAL_LOOKUP_FOLLOW_UP_PATH,
      expect.objectContaining({
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        signal: controller.signal,
        body: JSON.stringify(request),
      }),
    );
  });

  it("omits an absent signal without changing the payload", () => {
    const init = buildContextualLookupFollowUpRequestInit(request);

    expect(init.signal).toBeUndefined();
    expect(JSON.parse(String(init.body))).toEqual(request);
  });
});
