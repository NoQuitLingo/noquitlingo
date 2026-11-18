import { beforeEach, describe, expect, it, vi } from "vitest";

const { authFetch, get } = vi.hoisted(() => ({
  authFetch: vi.fn(),
  get: vi.fn(),
}));

vi.mock("../auth", () => ({
  authService: { authFetch, get },
}));

import {
  buildSpeechSynthesisRequestInit,
  createPcmS16leWavHeader,
  requireSpeechSynthesisSuccess,
  resolveSpeechSynthesisPlaybackFormat,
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
      { text: "hello", provider: "kitten", voice: { mode: "default" } },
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
          provider: "kitten",
          voice: { mode: "default" },
          output_format: "auto",
        }),
        signal,
      },
      fetchImplementation,
    );
  });

  it("loads safe provider metadata through the authenticated JSON client", async () => {
    const controller = new AbortController();
    get.mockResolvedValue({
      default_provider: "edge",
      providers: ["edge", "deepgram", "kitten"],
      private_url: "https://private.worker",
    });
    const result = await speechSynthesisApi.listProviders({
      signal: controller.signal,
    });
    expect(get).toHaveBeenCalledWith("/api/speech-synthesis/providers", {
      signal: expect.any(AbortSignal),
    });
    expect(result).toEqual({
      default_provider: "edge",
      providers: ["edge", "deepgram", "kitten"],
    });
  });

  it("rejects provider metadata containing unsafe IDs", async () => {
    get.mockResolvedValue({
      default_provider: "edge",
      providers: ["edge", "https://private.worker"],
    });
    await expect(speechSynthesisApi.listProviders()).rejects.toThrow(
      "Invalid speech provider configuration",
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
        error: "speech.synthesis.capacity.exhausted",
        message: "The speech service is busy.",
        params: {},
        retryable: true,
        request_id: "request-123",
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
      code: "speech.synthesis.capacity.exhausted",
      message: "The speech service is busy. Wait a moment and try again.",
      retryAfterSeconds: 7,
      retryable: true,
      requestId: "request-123",
    });
  });

  it("does not expose unknown service error messages or codes", async () => {
    const response = new Response(
      JSON.stringify({
        error: "secret-access-token",
        message: "https://private.test?token=secret C:/private/audio.wav",
      }),
      {
        status: 502,
        headers: { "Content-Type": "application/json" },
      },
    );

    const error = await requireSpeechSynthesisSuccess(response).catch(
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({
      code: "speech.synthesis.failed",
      message: "The speech service couldn't generate audio. Try again.",
    });
    expect(JSON.stringify(error)).not.toContain("private.test");
    expect(JSON.stringify(error)).not.toContain("audio.wav");
    expect(JSON.stringify(error)).not.toContain("secret");
  });

  it("resolves streaming PCM metadata and creates a valid WAV header", () => {
    const format = resolveSpeechSynthesisPlaybackFormat({
      get(name: string) {
        return (
          {
            "content-type": "audio/x-pcm",
            "x-lumora-audio-sample-rate-hz": "24000",
            "x-lumora-audio-channels": "1",
          }[name.toLowerCase()] ?? null
        );
      },
    });

    expect(format).toEqual({
      extension: "wav",
      pcmS16le: { sampleRateHz: 24000, channels: 1 },
    });
    const header = createPcmS16leWavHeader(4, 24000, 1);
    const view = new DataView(header.buffer);
    expect(new TextDecoder().decode(header.slice(0, 4))).toBe("RIFF");
    expect(new TextDecoder().decode(header.slice(8, 12))).toBe("WAVE");
    expect(view.getUint32(4, true)).toBe(40);
    expect(view.getUint32(24, true)).toBe(24000);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(40, true)).toBe(4);
  });
});
