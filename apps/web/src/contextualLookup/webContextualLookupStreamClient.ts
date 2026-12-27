import {
  contextualLookupApi,
  authService,
  apiErrorFromResponse,
  isUsageErrorCode,
  safeUsageParams,
} from "@noquitlingo/api";
import {
  ContextualLookupSseProtocolError,
  parseContextualLookupSseEvent,
  type ContextualLookupStreamClient,
  type ContextualLookupStreamHandlers,
  type ContextualLookupTransportError,
  type ContextualLookupTurnRequest,
} from "@noquitlingo/shared";

export interface JsonSseReaderOptions {
  signal?: AbortSignal;
  /** Return false to stop consuming after this record. */
  onRecord(record: unknown): boolean | void;
}

function parseSseBlock(block: string): unknown | undefined {
  const dataLines = block
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).replace(/^ /, ""));
  if (dataLines.length === 0) return undefined;
  const data = dataLines.join("\n");
  if (!data.trim()) return undefined;
  try {
    return JSON.parse(data);
  } catch {
    throw new ContextualLookupSseProtocolError("Malformed SSE JSON event.");
  }
}

/**
 * Consume JSON SSE records while preserving delimiters split across arbitrary
 * network chunks. This intentionally owns no product event semantics.
 */
export async function readJsonSseResponse(
  response: Response,
  { signal, onRecord }: JsonSseReaderOptions,
): Promise<void> {
  if (!response.body || typeof response.body.getReader !== "function") {
    throw new ContextualLookupSseProtocolError(
      "Streaming response body missing.",
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const processCompleteBlocks = async (atEof = false): Promise<boolean> => {
    while (true) {
      const delimiter = /\r?\n\r?\n/.exec(buffer);
      if (!delimiter) break;
      const block = buffer.slice(0, delimiter.index);
      buffer = buffer.slice(delimiter.index + delimiter[0].length);
      const record = parseSseBlock(block);
      if (record !== undefined && onRecord(record) === false) {
        await reader.cancel().catch(() => undefined);
        return false;
      }
    }

    if (atEof && buffer.trim()) {
      const record = parseSseBlock(buffer);
      buffer = "";
      if (record !== undefined && onRecord(record) === false) {
        return false;
      }
    }
    return true;
  };

  try {
    while (!signal?.aborted) {
      const { done, value } = await reader.read();
      if (value) buffer += decoder.decode(value, { stream: !done });
      if (!(await processCompleteBlocks(done))) return;
      if (done) return;
    }
    await reader.cancel().catch(() => undefined);
  } finally {
    reader.releaseLock();
  }
}

function httpError(status: number): ContextualLookupTransportError {
  if (status === 404) {
    return {
      code: "feature_unavailable",
      retryable: false,
    };
  }
  if (status === 401 || status === 403) {
    return {
      code: "invalid_request",
      retryable: false,
    };
  }
  if (status === 400 || status === 422) {
    return {
      code: "invalid_request",
      retryable: false,
    };
  }
  return {
    code: "upstream_error",
    retryable: true,
  };
}

export type WebContextualLookupRequest = (
  request: ContextualLookupTurnRequest,
  signal: AbortSignal,
) => Promise<Response>;

export function createWebContextualLookupStreamClient(
  requestStream: WebContextualLookupRequest = (request, signal) =>
    contextualLookupApi.streamFollowUp(request, signal),
): ContextualLookupStreamClient {
  return createWebFollowUpStreamClient(requestStream);
}

export function createWebFollowUpStreamClient<TRequest>(
  requestStream: (request: TRequest, signal: AbortSignal) => Promise<Response>,
  confirmUse?: () => Promise<boolean>,
) {
  return {
    streamTurn(request: TRequest, handlers: ContextualLookupStreamHandlers) {
      const runtimeCurrent = authService.captureRuntimeGuard();
      const controller = new AbortController();
      let closed = false;
      let sawDone = false;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        controller.abort();
      };

      void (async () => {
        try {
          if (confirmUse) {
            const allowed = await confirmUse();
            if (closed || !runtimeCurrent()) {
              cleanup();
              return;
            }
            if (!allowed) {
              closed = true;
              handlers.onTransportError({
                code: "feature_unavailable",
                retryable: false,
              });
              return;
            }
          }
          const response = await requestStream(request, controller.signal);
          if (closed || !runtimeCurrent()) {
            cleanup();
            return;
          }
          if (!response.ok) {
            closed = true;
            const failure = await apiErrorFromResponse(
              response,
              "AI explanation unavailable",
            );
            handlers.onTransportError(
              isUsageErrorCode(failure.code)
                ? {
                    code: failure.code,
                    params: safeUsageParams(failure.params),
                    retryable: false,
                  }
                : httpError(response.status),
            );
            return;
          }

          await readJsonSseResponse(response, {
            signal: controller.signal,
            onRecord(record) {
              if (closed || sawDone || !runtimeCurrent()) {
                cleanup();
                return false;
              }
              const event = parseContextualLookupSseEvent(record);
              handlers.onEvent(event);
              if (event.type === "done") {
                sawDone = true;
                closed = true;
                return false;
              }
              return true;
            },
          });

          if (!closed && !sawDone) {
            closed = true;
            handlers.onTransportError({
              code: "protocol_error",
              retryable: true,
            });
          }
        } catch (error) {
          if (closed || controller.signal.aborted) return;
          closed = true;
          handlers.onTransportError(
            error instanceof ContextualLookupSseProtocolError
              ? {
                  code: "protocol_error",
                  retryable: true,
                }
              : {
                  code: "network_error",
                  retryable: true,
                },
          );
        }
      })();

      return cleanup;
    },
  };
}

export const webContextualLookupStreamClient =
  createWebContextualLookupStreamClient();
