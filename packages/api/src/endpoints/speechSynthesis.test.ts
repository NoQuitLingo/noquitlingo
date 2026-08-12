import { beforeEach, describe, expect, it, vi } from "vitest";

const { authFetch } = vi.hoisted(() => ({ authFetch: vi.fn() }));

vi.mock("../auth", () => ({
  authService: { authFetch },
}));

import {
  buildSpeechSynthesisRequestInit,
  requireSpeechSynthesisSuccess,
  SPEECH_SYNTHESIS_PATH,
  SpeechSynthesisApiError,
  speechSynthesisApi,
} from "./speechSynthesis";

describe("speechSynthesisApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authFetch.mockResolvedValue(new Response("audio", { status: 200 }));
  });

  it("builds one authenticated product request shared by Web and Mobile", async () => {
    const signal = new AbortController().signal;
    const fetchImplementation = vi.fn();

    await speechSynthesisApi.synthesize(
      { text: "hello", voice: { mode: "default" } },
      { signal, fetchImplementation },
    );

    expect(authFetch).toHaveBeenCalledWith(
      SPEECH_SYNTHESIS_PATH,
      {
        method: "POST",
        headers: {
          Accept: "audio/*",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          text: "hello",
          voice: { mode: "default" },
          output_format: "auto",
        }),
        signal,
      },
      fetchImplementation,
    );
  });

  it("omits an absent signal without changing the payload", () => {
    const init = buildSpeechSynthesisRequestInit({ text: "hello" });

    expect(init.signal).toBeUndefined();
    expect(JSON.parse(String(init.body))).toEqual({
      text: "hello",
      output_format: "auto",
    });
  });

  it("parses the stable error envelope and retry metadata", async () => {
    const response = new Response(
      JSON.stringify({
        error: {
          code: "capacity_exhausted",
          message: "Worker capacity is exhausted",
        },
      }),
      {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Retry-After": "7",
        },
      },
    );

    const error = await requireSpeechSynthesisSuccess(response).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(SpeechSynthesisApiError);
    expect(error).toMatchObject({
      status: 429,
      code: "capacity_exhausted",
      message: "Worker capacity is exhausted",
      retryAfterSeconds: 7,
    });
  });
});
