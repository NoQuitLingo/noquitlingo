import {
  CacheReadError,
  type ChapterDeliveryTransport,
} from "@noquitlingo/shared/client-cache";

/** The loader supplies its original runtime/route owner, never a fresh scope. */
export function createWebChapterDelivery(
  readCurrent: () => boolean,
): ChapterDeliveryTransport {
  return {
    async edgeRequest(url, init) {
      if (!readCurrent() || init.signal?.aborted)
        throw new CacheReadError("obsolete");
      const supplied = new Headers(init.headers);
      const headers = new Headers();
      for (const name of ["Accept", "X-NoQuitLingo-Delivery-Capability"]) {
        const value = supplied.get(name);
        if (value !== null) headers.set(name, value);
      }
      try {
        // Never use authFetch here: no session, cookie or Local-Only headers.
        const response = await globalThis.fetch(url, {
          method: "GET",
          headers,
          signal: init.signal,
          credentials: "omit",
          // Manual exposes opaqueredirect to the shared refusal check. With
          // 'error', Fetch disguises redirects as fallback-eligible network errors.
          redirect: "manual",
          cache: "no-store",
          referrer: "",
          referrerPolicy: "no-referrer",
        });
        if (!readCurrent() || init.signal?.aborted) {
          await response.body?.cancel().catch(() => undefined);
          throw new CacheReadError("obsolete");
        }
        return response;
      } catch (error) {
        if (!readCurrent() || init.signal?.aborted)
          throw new CacheReadError("obsolete");
        throw error;
      }
    },
  };
}
