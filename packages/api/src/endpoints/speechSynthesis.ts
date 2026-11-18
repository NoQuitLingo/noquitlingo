import { authService, type FetchImplementation } from "../auth";
import type { components } from "../schema";
import { runWithRequestDeadline } from "../requestDeadline";
import {
  USAGE_ERROR_MESSAGES,
  safeUsageParams,
  isUsageErrorCode,
} from "../usageErrors";

export const SPEECH_SYNTHESIS_PATH = "/api/speech-synthesis" as const;

type GeneratedSpeechSynthesisRequest =
  components["schemas"]["SpeechSynthesisRequestBody"];

export type SpeechSynthesisRequest = Omit<
  GeneratedSpeechSynthesisRequest,
  "output_format"
> & {
  output_format?: GeneratedSpeechSynthesisRequest["output_format"];
};

export type SpeechSynthesisProviders =
  components["schemas"]["SpeechSynthesisProvidersResponse"];
export type SpeechSynthesisProviderId =
  SpeechSynthesisProviders["providers"][number];

const isProviderId = (value: unknown): value is SpeechSynthesisProviderId =>
  value === "edge" ||
  value === "deepgram" ||
  value === "kitten" ||
  value === "worker";

export type SpeechSynthesisRequestOptions = {
  signal?: AbortSignal;
  fetchImplementation?: FetchImplementation;
};

export type SpeechSynthesisPlaybackFormat = {
  extension: "mp3" | "wav";
  pcmS16le: {
    sampleRateHz: number;
    channels: number;
  } | null;
};

type HeadersReader = Pick<Headers, "get">;

export type SpeechSynthesisErrorPayload = {
  error: string;
  message?: string;
  params?: Record<string, unknown>;
  retryable?: boolean;
  request_id?: string;
};

const SPEECH_SYNTHESIS_ERROR_MESSAGES = {
  ...USAGE_ERROR_MESSAGES,
  "speech.synthesis.request.invalid":
    "Check the text and voice settings, then try again.",
  "speech.synthesis.capability.unsupported":
    "This speech option isn't available. Choose another voice or format.",
  "speech.synthesis.disabled":
    "Speech isn't available with the current service settings.",
  "speech.synthesis.provider.not.configured":
    "Speech isn't available with the current service settings.",
  "speech.synthesis.protocol.mismatch":
    "Speech isn't available with the current service settings.",
  "speech.synthesis.capacity.exhausted":
    "The speech service is busy. Wait a moment and try again.",
  "speech.synthesis.provider.unavailable":
    "The speech service is temporarily unavailable. Try again.",
  "speech.synthesis.provider.timeout":
    "The speech service took too long to respond. Try again.",
  "speech.synthesis.failed":
    "The speech service couldn't generate audio. Try again.",
} as const;

type SpeechSynthesisErrorCode = keyof typeof SPEECH_SYNTHESIS_ERROR_MESSAGES;

function getSafeSpeechSynthesisErrorCode(
  value: unknown,
): SpeechSynthesisErrorCode {
  return typeof value === "string" &&
    Object.hasOwn(SPEECH_SYNTHESIS_ERROR_MESSAGES, value)
    ? (value as SpeechSynthesisErrorCode)
    : "speech.synthesis.failed";
}

export class SpeechSynthesisApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds: number | null;
  readonly retryable: boolean;
  readonly requestId?: string;
  readonly response: Response;
  readonly params: Readonly<Record<string, unknown>>;

  constructor(
    response: Response,
    code: string,
    message: string,
    retryAfterSeconds: number | null,
    retryable: boolean,
    requestId?: string,
    params: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = "SpeechSynthesisApiError";
    this.status = response.status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.retryable = retryable;
    this.requestId = requestId;
    this.response = response;
    this.params = params;
  }
}

function optionalPositiveInteger(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function requiredPositiveInteger(headers: HeadersReader, name: string): number {
  const value = headers.get(name);
  const parsed = Number(value);
  if (!value || !Number.isInteger(parsed) || parsed <= 0) {
    throw new Error("The speech service returned invalid audio metadata.");
  }
  return parsed;
}

export function resolveSpeechSynthesisPlaybackFormat(
  headers: HeadersReader,
): SpeechSynthesisPlaybackFormat {
  const mediaType = (headers.get("content-type") ?? "")
    .split(";", 1)[0]
    .trim()
    .toLowerCase();

  if (mediaType === "audio/mpeg" || mediaType === "audio/mp3") {
    return { extension: "mp3", pcmS16le: null };
  }
  if (mediaType === "audio/wav" || mediaType === "audio/x-wav") {
    return { extension: "wav", pcmS16le: null };
  }
  if (mediaType === "audio/x-pcm") {
    return {
      extension: "wav",
      pcmS16le: {
        sampleRateHz: requiredPositiveInteger(
          headers,
          "x-lumora-audio-sample-rate-hz",
        ),
        channels: requiredPositiveInteger(headers, "x-lumora-audio-channels"),
      },
    };
  }
  throw new Error("The speech service returned an unsupported audio format.");
}

function writeAscii(target: Uint8Array, offset: number, value: string): void {
  for (let index = 0; index < value.length; index += 1) {
    target[offset + index] = value.charCodeAt(index);
  }
}

export function createPcmS16leWavHeader(
  dataBytes: number,
  sampleRateHz: number,
  channels: number,
): Uint8Array<ArrayBuffer> {
  const blockAlign = channels * 2;
  const riffSize = dataBytes + 36;
  if (
    !Number.isInteger(dataBytes) ||
    dataBytes < 0 ||
    riffSize > 0xffffffff ||
    !Number.isInteger(sampleRateHz) ||
    sampleRateHz <= 0 ||
    !Number.isInteger(channels) ||
    channels <= 0 ||
    blockAlign > 0xffff ||
    sampleRateHz * blockAlign > 0xffffffff
  ) {
    throw new Error("The speech service returned invalid audio metadata.");
  }

  const header = new Uint8Array(44);
  const view = new DataView(header.buffer);
  writeAscii(header, 0, "RIFF");
  view.setUint32(4, riffSize, true);
  writeAscii(header, 8, "WAVE");
  writeAscii(header, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRateHz, true);
  view.setUint32(28, sampleRateHz * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeAscii(header, 36, "data");
  view.setUint32(40, dataBytes, true);
  return header;
}

export async function requireSpeechSynthesisSuccess(
  response: Response,
): Promise<Response> {
  if (response.ok) return response;

  let code: SpeechSynthesisErrorCode = "speech.synthesis.failed";
  let retryable = response.status >= 500 || response.status === 429;
  let requestId: string | undefined;
  let params: Record<string, unknown> = {};
  try {
    const payload =
      (await response.json()) as Partial<SpeechSynthesisErrorPayload>;
    code = getSafeSpeechSynthesisErrorCode(payload.error);
    if (isUsageErrorCode(code)) params = safeUsageParams(payload.params);
    retryable = payload.retryable === true;
    requestId =
      typeof payload.request_id === "string" && payload.request_id.trim()
        ? payload.request_id.trim()
        : undefined;
  } catch {
    // Preserve the stable local fallback for malformed service responses.
  }

  throw new SpeechSynthesisApiError(
    response,
    code,
    SPEECH_SYNTHESIS_ERROR_MESSAGES[code],
    optionalPositiveInteger(response.headers.get("retry-after")),
    retryable,
    requestId,
    params,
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
  listProviders(
    options: { signal?: AbortSignal } = {},
  ): Promise<SpeechSynthesisProviders> {
    return runWithRequestDeadline(
      async (signal) => {
        const data = await authService.get<SpeechSynthesisProviders>(
          `${SPEECH_SYNTHESIS_PATH}/providers`,
          { signal },
        );
        if (
          !data ||
          !Array.isArray(data.providers) ||
          !data.providers.every(isProviderId) ||
          (data.default_provider !== null &&
            !isProviderId(data.default_provider))
        ) {
          throw new Error("Invalid speech provider configuration");
        }
        return {
          default_provider: data.default_provider,
          providers: [...new Set(data.providers)],
        };
      },
      10_000,
      options.signal,
    );
  },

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
