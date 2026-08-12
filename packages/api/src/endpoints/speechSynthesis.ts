import { authService, type FetchImplementation } from "../auth";
import type { components } from "../schema";

export const SPEECH_SYNTHESIS_PATH = "/api/speech-synthesis" as const;

type GeneratedSpeechSynthesisRequest =
  components["schemas"]["SpeechSynthesisRequestBody"];

export type SpeechSynthesisRequest = Omit<
  GeneratedSpeechSynthesisRequest,
  "output_format"
> & {
  output_format?: GeneratedSpeechSynthesisRequest["output_format"];
};

export type SpeechSynthesisRequestOptions = {
  signal?: AbortSignal;
  fetchImplementation?: FetchImplementation;
};

export type SpeechSynthesisErrorPayload = {
  error: {
    code: string;
    message: string;
  };
};

export class SpeechSynthesisApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds: number | null;
  readonly response: Response;

  constructor(
    response: Response,
    code: string,
    message: string,
    retryAfterSeconds: number | null,
  ) {
    super(message);
    this.name = "SpeechSynthesisApiError";
    this.status = response.status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.response = response;
  }
}

function optionalPositiveInteger(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

export async function requireSpeechSynthesisSuccess(
  response: Response,
): Promise<Response> {
  if (response.ok) return response;

  let code = "synthesis_failed";
  let message = `Speech synthesis request failed (${response.status})`;
  try {
    const payload =
      (await response.json()) as Partial<SpeechSynthesisErrorPayload>;
    if (typeof payload.error?.code === "string" && payload.error.code.trim()) {
      code = payload.error.code;
    }
    if (
      typeof payload.error?.message === "string" &&
      payload.error.message.trim()
    ) {
      message = payload.error.message;
    }
  } catch {
    // Preserve the stable local fallback for malformed proxy/provider errors.
  }

  throw new SpeechSynthesisApiError(
    response,
    code,
    message,
    optionalPositiveInteger(response.headers.get("retry-after")),
  );
}

export function buildSpeechSynthesisRequestInit(
  request: SpeechSynthesisRequest,
  signal?: AbortSignal,
): RequestInit {
  return {
    method: "POST",
    headers: {
      Accept: "audio/*",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      ...request,
      output_format: request.output_format ?? "auto",
    } satisfies GeneratedSpeechSynthesisRequest),
    ...(signal ? { signal } : {}),
  };
}

export const speechSynthesisApi = {
  async synthesize(
    request: SpeechSynthesisRequest,
    options: SpeechSynthesisRequestOptions = {},
  ): Promise<Response> {
    const response = await authService.authFetch(
      SPEECH_SYNTHESIS_PATH,
      buildSpeechSynthesisRequestInit(request, options.signal),
      options.fetchImplementation,
    );
    return requireSpeechSynthesisSuccess(response);
  },
};
