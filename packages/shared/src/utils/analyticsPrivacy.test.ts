import { describe, expect, it } from "vitest";

import {
  sanitizeAnalyticsAttributes,
  sanitizeAnalyticsErrorCode,
} from "./analyticsPrivacy";

describe("analytics privacy", () => {
  it("drops learning content, provider errors, and secrets recursively", () => {
    expect(
      sanitizeAnalyticsAttributes({
        sentence_index: 4,
        answer_latency_ms: 1200,
        response_chars: 42,
        response: "got_it",
        text: "private term",
        keyWord: "private keyword",
        prompt_text: "private prompt",
        nested: {
          providerError: "provider details",
          provider_message: "backend details",
          access_token: "secret token",
          safe_code: "network_error",
        },
      }),
    ).toEqual({
      sentence_index: 4,
      answer_latency_ms: 1200,
      response_chars: 42,
      response: "got_it",
      nested: { safe_code: "network_error" },
    });
  });

  it("accepts bounded codes but replaces error prose", () => {
    expect(sanitizeAnalyticsErrorCode("provider_timeout")).toBe(
      "provider_timeout",
    );
    expect(sanitizeAnalyticsErrorCode("Provider failed: api-key=secret")).toBe(
      "unclassified_error",
    );
    expect(sanitizeAnalyticsErrorCode("api_key_sk_live_private")).toBe(
      "unclassified_error",
    );
  });
});
