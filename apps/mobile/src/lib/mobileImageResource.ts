import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { createMobileTransientCover } from "./mobileTransientCover";
import { authService, type FetchImplementation } from "@lumoralingo/api";
import {
  CacheReadError,
  createMediaDescriptor,
  createPageImageDescriptor,
  fetchConditionalImage,
  isManagedCoverDeliveryUrl,
  MEDIA_CACHE_LIMITS,
  PAGE_IMAGE_CACHE_LIMITS,
  type MediaResource,
} from "@lumoralingo/shared/client-cache";

const streamingFetch: FetchImplementation = async (url, options) => {
  const { fetch } = await import("expo/fetch");
  return (fetch as FetchImplementation)(url, options);
};

export async function createMobileImageResource(
  uri: string,
  backend: string,
  kind: "covers" | "pages" = "covers",
  version?: string | number,
): Promise<MediaResource | null> {
  const descriptor =
    kind === "pages"
      ? createPageImageDescriptor(uri, backend)
      : createMediaDescriptor(uri, backend, version);
  if (!descriptor) return null;
  const managedCover =
    kind === "covers" && isManagedCoverDeliveryUrl(uri, backend);
  const current = managedCover ? authService.captureRuntimeGuard() : () => true;
  const key = await digestStringAsync(CryptoDigestAlgorithm.SHA256, descriptor);
  const url = new URL(uri, backend);
  const base = new URL(backend);
  const own =
    url.origin === base.origin &&
    url.pathname.startsWith(`${base.pathname.replace(/\/+$/, "")}/`);
  if (own) {
    url.searchParams.delete("token");
    url.searchParams.delete("access_token");
    if (managedCover)
      for (const parameter of ["local_profile", "local_profile_id", "_auth"])
        url.searchParams.delete(parameter);
  }
  if (!current()) throw new CacheReadError("obsolete");
  const request = async (
    target: string,
    init: RequestInit,
    authenticated: boolean,
  ): Promise<Response> => {
    if (!current() || init.signal?.aborted)
      throw new CacheReadError("obsolete");
    try {
      const response = await (authenticated
        ? authService.authFetch(target, init, streamingFetch)
        : streamingFetch(target, {
            ...init,
            credentials: "omit",
            referrerPolicy: "no-referrer",
          }));
      if (!current() || init.signal?.aborted) {
        await response.body?.cancel().catch(() => undefined);
        throw new CacheReadError("obsolete");
      }
      return response;
    } catch (error) {
      if (!current() || init.signal?.aborted)
        throw new CacheReadError("obsolete");
      throw error;
    }
  };
  return {
    key,
    ...(kind === "covers"
      ? { createTransientFile: createMobileTransientCover }
      : {}),
    fetch: async ({ signal, validators, imageSession }) => {
      try {
        const result = await fetchConditionalImage({
          signal,
          validators,
          imageSession,
          limits:
            kind === "pages" ? PAGE_IMAGE_CACHE_LIMITS : MEDIA_CACHE_LIMITS,
          ...(managedCover
            ? {
                delivery: {
                  url: url.href,
                  backend,
                  sessionRequest: (target: string, init: RequestInit) =>
                    request(target, init, true),
                  edgeRequest: (target: string, init: RequestInit) =>
                    request(target, init, false),
                },
              }
            : {}),
          request: (init) => request(url.href, init, own),
        });
        if (!current() || signal.aborted) throw new CacheReadError("obsolete");
        return result;
      } catch (error) {
        if (!current() || signal.aborted) throw new CacheReadError("obsolete");
        throw error;
      }
    },
  };
}
