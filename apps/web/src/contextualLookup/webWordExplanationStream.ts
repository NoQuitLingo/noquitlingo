import {
  authFetch,
  apiErrorFromResponse,
  ApiError,
  isUsageErrorCode,
  safeUsageParams,
} from "@lumoralingo/api";
import type {
  ExplainWordPayload,
  WordExplanationPrefetcher,
  WordExplanationStreamer,
} from "@lumoralingo/shared";

import { readJsonSseResponse } from "./webContextualLookupStreamClient";

const EXPLAIN_WORD_PATH = "/api/sentence-study/explain-word";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export const streamWebExplanation: WordExplanationStreamer = (
  payload,
  handlers,
) => {
  const controller = new AbortController();
  let cancelled = false;
  let completed = false;
  let reportedError = false;

  const cleanup = () => {
    if (cancelled) return;
    cancelled = true;
    controller.abort();
  };

  void (async () => {
    try {
      const response = await authFetch(EXPLAIN_WORD_PATH, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
        isCurrent: handlers.isCurrent,
      });
      if (cancelled || !handlers.isCurrent()) return;
      if (!response.ok) {
        reportedError = true;
        handlers.onError(
          await apiErrorFromResponse(
            response,
            "Initial AI explanation is unavailable.",
          ),
        );
        return;
      }

      await readJsonSseResponse(response, {
        signal: controller.signal,
        onRecord(value) {
          if (cancelled || !handlers.isCurrent() || completed) return false;
          if (!isRecord(value) || typeof value.type !== "string") {
            throw new Error("Invalid initial explanation stream.");
          }
          if (value.type === "chunk" && typeof value.content === "string") {
            handlers.onChunk(value.content);
            return true;
          }
          if (value.type === "image_check") {
            if (
              value.suitable === true &&
              typeof value.image_prompt === "string"
            ) {
              handlers.onImagePrompt(value.image_prompt);
            }
            return true;
          }
          if (value.type === "error") {
            if (!reportedError) {
              reportedError = true;
              handlers.onError(
                isUsageErrorCode(value.code)
                  ? new ApiError(429, "AI unavailable", undefined, {
                      code: value.code,
                      params: safeUsageParams(value.params),
                      retryable: false,
                    })
                  : new Error(
                      typeof value.message === "string"
                        ? value.message
                        : "Initial AI explanation failed.",
                    ),
              );
            }
            return true;
          }
          if (value.type === "done") {
            completed = true;
            handlers.onDone();
            return false;
          }
          throw new Error("Unknown initial explanation stream event.");
        },
      });

      if (!cancelled && handlers.isCurrent() && !completed && !reportedError) {
        reportedError = true;
        handlers.onError(
          new Error("Initial AI explanation stream ended unexpectedly."),
        );
      }
    } catch (error) {
      if (
        cancelled ||
        controller.signal.aborted ||
        !handlers.isCurrent() ||
        reportedError
      ) {
        return;
      }
      reportedError = true;
      handlers.onError(
        error instanceof Error
          ? error
          : new Error("Initial AI explanation failed."),
      );
    }
  })();

  return cleanup;
};

export const prefetchWebExplanation: WordExplanationPrefetcher = async (
  payload: ExplainWordPayload,
) => {
  const response = await authFetch(EXPLAIN_WORD_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok)
    throw await apiErrorFromResponse(response, "AI explanation unavailable");
  await readJsonSseResponse(response, {
    signal: new AbortController().signal,
    onRecord(value) {
      if (
        isRecord(value) &&
        value.type === "error" &&
        isUsageErrorCode(value.code)
      )
        throw new ApiError(429, "AI unavailable", undefined, {
          code: value.code,
          params: safeUsageParams(value.params),
          retryable: false,
        });
    },
  });
};
