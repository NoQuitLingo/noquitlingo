import type { PodcastCurrentListResponse } from "@noquitlingo/api";

type LoadPodcastCurrentList = (
  limit: number,
) => Promise<PodcastCurrentListResponse>;

type RetryOptions = {
  retryDelaysMs?: number[];
  sleep?: (delayMs: number) => Promise<void>;
};

const DEFAULT_CURRENT_LIST_RETRY_DELAYS_MS = [350, 900];
const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 502, 503, 504]);

function defaultSleep(delayMs: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

function getErrorStatus(error: unknown) {
  if (!error || typeof error !== "object") return null;
  const payload = error as {
    response?: { status?: unknown };
    status?: unknown;
  };
  const status = Number(payload.status ?? payload.response?.status ?? NaN);
  return Number.isFinite(status) ? status : null;
}

export function isTransientPodcastCurrentListError(error: unknown) {
  const status = getErrorStatus(error);
  if (status !== null) {
    return TRANSIENT_HTTP_STATUSES.has(status);
  }

  const message = error instanceof Error ? error.message.toLowerCase() : "";
  return (
    message.includes("network") ||
    message.includes("timeout") ||
    message.includes("http 429") ||
    message.includes("http 502") ||
    message.includes("http 503") ||
    message.includes("http 504")
  );
}

export async function loadPodcastCurrentListWithRetry(
  loadCurrentList: LoadPodcastCurrentList,
  limit: number,
  options: RetryOptions = {},
) {
  const retryDelaysMs =
    options.retryDelaysMs ?? DEFAULT_CURRENT_LIST_RETRY_DELAYS_MS;
  const sleep = options.sleep ?? defaultSleep;

  for (let attemptIndex = 0; ; attemptIndex += 1) {
    try {
      return await loadCurrentList(limit);
    } catch (error) {
      const retryDelayMs = retryDelaysMs[attemptIndex];
      if (
        retryDelayMs === undefined ||
        !isTransientPodcastCurrentListError(error)
      ) {
        throw error;
      }
      await sleep(retryDelayMs);
    }
  }
}
