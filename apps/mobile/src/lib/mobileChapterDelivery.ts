import { authService, type FetchImplementation } from "@lumoralingo/api";
import {
  CacheReadError,
  type ChapterDeliveryTransport,
  type NavigationRequest,
} from "@lumoralingo/shared/client-cache";

async function request(
  url: string,
  init: RequestInit,
  authenticated: boolean,
): Promise<Response> {
  const runtimeCurrent = authService.captureRuntimeGuard();
  const current = () => runtimeCurrent() && !init.signal?.aborted;
  // Capture before the lazy native import AND before authFetch's async work.
  // Guard inside its implementation too: authFetch may reject a late response
  // itself, before this caller has an opportunity to cancel the response body.
  const streamingFetch: FetchImplementation = async (target, options) => {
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
  try {
    if (!current()) throw new CacheReadError("obsolete");
    const response = await (authenticated
      ? authService.authFetch(url, init, streamingFetch)
      : streamingFetch(url, init));
    if (!current()) {
      await response.body?.cancel().catch(() => undefined);
      throw new CacheReadError("obsolete");
    }
    return response;
  } catch (error) {
    if (!current()) throw new CacheReadError("obsolete");
    throw error;
  }
}

/** Protected negotiation needs streaming too; RN's global fetch has no reader. */
export const mobileReadingRequest: NavigationRequest = (url, init) =>
  request(url, init, true);

export const mobileChapterDelivery: ChapterDeliveryTransport = {
  async sha256(bytes) {
    const { CryptoDigestAlgorithm, digest } = await import("expo-crypto");
    // Copy only this byte view, never its potentially larger backing buffer.
    const result = await digest(
      CryptoDigestAlgorithm.SHA256,
      new Uint8Array(bytes).buffer,
    );
    return Array.from(new Uint8Array(result), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  },
  edgeRequest(url, init) {
    const supplied = new Headers(init.headers);
    const headers = new Headers();
    for (const name of ["Accept", "X-Lumora-Delivery-Capability"]) {
      const value = supplied.get(name);
      if (value !== null) headers.set(name, value);
    }
    // These are requested transport restrictions, not native qualification.
    // Expo's cookie/referrer/redirect enforcement remains unqualified; shared
    // delivery validation must keep rejecting redirected or malformed results.
    return request(
      url,
      {
        method: "GET",
        headers,
        signal: init.signal,
        credentials: "omit",
        redirect: "manual",
        cache: "no-store",
        referrer: "",
        referrerPolicy: "no-referrer",
      },
      false,
    );
  },
};
