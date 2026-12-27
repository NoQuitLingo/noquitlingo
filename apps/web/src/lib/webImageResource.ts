import { authService } from "@noquitlingo/api";
import {
  CacheReadError,
  createMediaDescriptor,
  createOriginalImageDescriptor,
  createPageImageDescriptor,
  pageImageRetentionKey,
  PAGE_IMAGE_CACHE_LIMITS,
  fetchConditionalImage,
  isManagedCoverDeliveryUrl,
  isManagedOriginalImageDeliveryUrl,
  isOriginalImageDeliveryCandidate,
  podcastArtworkRetentionKey,
  type MediaResource,
} from "@noquitlingo/shared/client-cache";
import { createWebTransientCover } from "./webTransientCover";
import type { ImageRequestAdmission } from "../hooks/useImageRequestAdmission";

/** Common transport for visible images and bounded preparation. */
export async function createWebImageResource(
  uri: string,
  backend: string,
  version?: string | number,
  requestAdmission?: ImageRequestAdmission,
): Promise<MediaResource | null> {
  const original = isOriginalImageDeliveryCandidate(uri);
  if (original && !isManagedOriginalImageDeliveryUrl(uri, backend))
    throw new CacheReadError("delivery-terminal");
  const pageDescriptor = createPageImageDescriptor(uri, backend);
  const descriptor = original
    ? createOriginalImageDescriptor(uri, backend)
    : (pageDescriptor ?? createMediaDescriptor(uri, backend, version));
  if (!descriptor || !globalThis.crypto?.subtle) return null;
  const managed = original || isManagedCoverDeliveryUrl(uri, backend);
  const current = authService.captureRuntimeGuard();
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(descriptor),
  );
  const key = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const url = new URL(uri, backend),
    base = new URL(backend);
  const own =
    url.origin === base.origin &&
    url.pathname.startsWith(`${base.pathname.replace(/\/+$/, "")}/`);
  if (own) {
    url.searchParams.delete("access_token");
    url.searchParams.delete("token");
    if (managed)
      for (const name of ["local_profile", "local_profile_id", "_auth"])
        url.searchParams.delete(name);
  }
  if (!current()) throw new CacheReadError("obsolete");
  const request = async (
    target: string,
    init: RequestInit,
    authenticated: boolean,
  ) => {
    if (!current() || init.signal?.aborted)
      throw new CacheReadError("obsolete");
    const response = await (authenticated
      ? authService.authFetch(target, {
          ...init,
          referrerPolicy: "no-referrer",
        })
      : fetch(target, {
          ...init,
          credentials: "omit",
          referrerPolicy: "no-referrer",
        }));
    if (!current() || init.signal?.aborted) {
      await response.body?.cancel().catch(() => undefined);
      throw new CacheReadError("obsolete");
    }
    return response;
  };
  return {
    key,
    createTransientFile: createWebTransientCover,
    async fetch({ signal, validators, imageSession }) {
      const release = await requestAdmission?.(signal);
      try {
        const contentKey = managed
          ? undefined
          : (pageImageRetentionKey(uri, backend) ??
            podcastArtworkRetentionKey(uri, backend));
        const result = await fetchConditionalImage({
          signal,
          validators,
          imageSession,
          ...(pageDescriptor || original
            ? { limits: PAGE_IMAGE_CACHE_LIMITS }
            : {}),
          ...(contentKey
            ? {
                content: {
                  key: contentKey,
                  async sha256(bytes: Uint8Array) {
                    const hash = await crypto.subtle.digest(
                      "SHA-256",
                      new Uint8Array(bytes).buffer,
                    );
                    return Array.from(new Uint8Array(hash), (byte) =>
                      byte.toString(16).padStart(2, "0"),
                    ).join("");
                  },
                },
              }
            : {}),
          ...(managed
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
      } finally {
        release?.();
      }
    },
  };
}
