import {
  authFetch,
  authService,
  type FetchImplementation,
} from "@noquitlingo/api";
import {
  CacheReadError,
  type NavigationRequest,
} from "@noquitlingo/shared/client-cache";

/** Native global fetch buffers JSON and exposes no body reader. Capture the
 * request owner before authentication, including its refresh/retry path. */
export function createMobileStreamingFetch(
  current: () => boolean,
): FetchImplementation {
  return async (target, options) => {
    if (!current()) throw new CacheReadError("obsolete");
    const { fetch } = await import("expo/fetch");
    if (!current()) throw new CacheReadError("obsolete");
    const response = await (fetch as FetchImplementation)(target, options);
    if (!current()) {
      await response.body?.cancel().catch(() => undefined);
      throw new CacheReadError("obsolete");
    }
    return response;
  };
}

export const mobileStreamingRequest: NavigationRequest = (url, init) => {
  const isCurrent = authService.captureRuntimeGuard();
  return authFetch(
    url,
    init,
    createMobileStreamingFetch(() => isCurrent() && !init.signal?.aborted),
  );
};
