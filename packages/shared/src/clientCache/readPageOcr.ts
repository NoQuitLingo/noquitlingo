import { ApiError, type ContentOcrResponse } from "@noquitlingo/api";
import type { ClientReadCache } from "./clientReadCache";
import { CacheReadError } from "./errors";
import { CLIENT_CACHE_LIMITS } from "./policies";
import type { CacheReadResult } from "./types";
import type { NavigationRequest } from "./resources/navigation";
import { pageOcrResource, type PageOcrIdentity } from "./resources/pageOcr";

export interface PageOcrReadOptions {
  signal?: AbortSignal | null;
  /** Display a completed projection before the current status request settles.
   * This is not a live job-completion notification. */
  onCached?: (response: ContentOcrResponse) => void;
  /** Only a successful current HTTP observation may finish a tracked job. */
  onLive?: (response: ContentOcrResponse) => void;
  /** Requires a UI-owned signal; age never restarts on a failed refresh. */
  onExpired?: () => void;
}

/** Imperative reader seam for existing OCR UI/activity owners. The durable
 * owner coalesces transport and fences each consumer's cancellation/scope.
 * Entry/status polling always refreshes the mutable latest-result slot. */
export async function readPageOcr(
  cache: ClientReadCache,
  request: NavigationRequest,
  identity: PageOcrIdentity,
  options: PageOcrReadOptions = {},
): Promise<ContentOcrResponse> {
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  const clearExpiry = () => {
    clearTimeout(expiryTimer);
    options.signal?.removeEventListener("abort", clearExpiry);
  };
  const ownDisplayAge = (result: CacheReadResult<ContentOcrResponse>) => {
    clearExpiry();
    if (
      !options.signal ||
      !options.onExpired ||
      result.retained ||
      options.signal.aborted ||
      (result.data.status !== "ready" && result.data.status !== "no_text")
    )
      return;
    expiryTimer = setTimeout(
      () => {
        clearExpiry();
        if (!options.signal?.aborted) options.onExpired?.();
      },
      Math.max(
        0,
        result.updatedAt +
          CLIENT_CACHE_LIMITS.domains["ocr-result"].displayMs -
          Date.now(),
      ),
    );
    options.signal.addEventListener("abort", clearExpiry, { once: true });
  };
  try {
    const result = await cache.read(pageOcrResource(request, identity), {
      force: true,
      signal: options.signal ?? undefined,
      onCached: (cached) => {
        ownDisplayAge(cached);
        options.onCached?.(cached.data);
      },
    });
    ownDisplayAge(result);
    if (!result.refreshFailed && result.source !== "disk")
      options.onLive?.(result.data);
    return result.data;
  } catch (error) {
    clearExpiry();
    if (!(error instanceof CacheReadError)) throw error;
    if (error.code === "obsolete") {
      const aborted = new Error("OCR read no longer active");
      aborted.name = "AbortError";
      throw aborted;
    }
    // Preserve the existing reader's status-based withdrawal/retry boundary;
    // never propagate provider diagnostics as product error copy.
    const status =
      error.code === "unauthorized"
        ? 401
        : error.code === "forbidden"
          ? 403
          : error.code === "not-found"
            ? 404
            : error.code === "revision-changed"
              ? 409
              : 502;
    throw new ApiError(status, "OCR result unavailable");
  }
}
