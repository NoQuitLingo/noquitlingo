import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";
import { useMediaReadModel } from "@lumoralingo/shared";
import {
  CacheReadError,
  createMediaDescriptor,
  createOriginalImageDescriptor,
  fetchConditionalImage,
  isManagedCoverDeliveryUrl,
  isManagedOriginalImageDeliveryUrl,
  type MediaResource,
} from "@lumoralingo/shared/client-cache";
import { getWebMediaCache } from "../lib/webClientCache";
import { resolveBackendOrigin } from "../utils/backendEndpoint";
import { isOriginalImageDeliverySource } from "../utils/mediaUrl";
import { createWebTransientCover } from "../lib/webTransientCover";
import type { ImageRequestAdmission } from "./useImageRequestAdmission";

export function useWebCachedImage(
  uri: string,
  enabled: boolean,
  version?: string | number,
  requestAdmission?: ImageRequestAdmission,
) {
  const backend = resolveBackendOrigin();
  const originalCandidate = isOriginalImageDeliverySource(uri);
  const managedOriginal = isManagedOriginalImageDeliveryUrl(uri, backend);
  const descriptor = originalCandidate
    ? createOriginalImageDescriptor(uri, backend)
    : createMediaDescriptor(uri, backend, version);
  const managedCover = isManagedCoverDeliveryUrl(uri, backend);
  const managedImage = managedCover || originalCandidate;
  const imageStatus = useRef<string>("idle");
  const [foreground, setForeground] = useState(() => ({
    visible:
      typeof document === "undefined" || document.visibilityState !== "hidden",
    epoch: 0,
  }));
  useLayoutEffect(() => {
    if (!originalCandidate) return;
    const update = (visible: boolean) => {
      // A terminal owner has no lease to retire. Keep its denial identity so
      // returning to the foreground cannot become an implicit retry.
      if (["denied", "unavailable"].includes(imageStatus.current)) return;
      setForeground((previous) =>
        previous.visible === visible
          ? previous
          : { visible, epoch: previous.epoch + 1 },
      );
    };
    const visibility = () => update(document.visibilityState !== "hidden");
    const hide = () => update(false);
    const show = () => visibility();
    visibility();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
    };
  }, [originalCandidate]);
  const model = useMediaReadModel({
    cache: getWebMediaCache(),
    identity: JSON.stringify([
      uri,
      backend,
      version ?? null,
      originalCandidate ? foreground.epoch : null,
    ]),
    // Negotiated images (including invalid attempts) never escape this owner.
    fallbackUri: managedImage ? null : uri,
    warmKey: originalCandidate ? null : descriptor,
    enabled: enabled && (!originalCandidate || foreground.visible),
    resource: async (): Promise<MediaResource | null> => {
      if (!descriptor || !globalThis.crypto?.subtle) return null;
      const current = managedImage
        ? authService.captureRuntimeGuard()
        : () => true;
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(descriptor),
      );
      const key = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
      const url = new URL(uri, backend);
      const base = new URL(backend);
      const own =
        url.origin === base.origin &&
        url.pathname.startsWith(`${base.pathname.replace(/\/+$/, "")}/`);
      if (own) {
        // The stable descriptor only admits token fallbacks on ordinary backend
        // assets. Use fresh auth headers for fetching, never a stale URL token.
        url.searchParams.delete("access_token");
        url.searchParams.delete("token");
        if (managedImage)
          for (const parameter of [
            "local_profile",
            "local_profile_id",
            "_auth",
          ])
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
        } catch (error) {
          if (!current() || init.signal?.aborted)
            throw new CacheReadError("obsolete");
          throw error;
        }
      };
      return {
        key,
        createTransientFile: createWebTransientCover,
        fetch: async ({ signal, validators, imageSession }) => {
          const release = await requestAdmission?.(signal);
          try {
            const result = await fetchConditionalImage({
              signal,
              validators,
              imageSession,
              ...(managedImage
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
            if (!current() || signal.aborted)
              throw new CacheReadError("obsolete");
            return result;
          } catch (error) {
            if (!current() || signal.aborted)
              throw new CacheReadError("obsolete");
            throw error;
          } finally {
            release?.();
          }
        },
      };
    },
  });
  const currentModel = useRef(model);
  useLayoutEffect(() => {
    imageStatus.current = model.data.status;
    currentModel.current = model;
  }, [model]);
  useEffect(() => {
    if (!enabled) return;
    let last = 0;
    const refresh = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < 30_000)
        return;
      last = Date.now();
      if (
        managedImage &&
        ["denied", "unavailable"].includes(currentModel.current.data.status)
      )
        return;
      // Original leases retire on background; foreground entry owns a new read.
      if (!originalCandidate) void currentModel.current.actions.revalidate();
    };
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [enabled, managedImage, originalCandidate]);
  return { ...model, managedCover, managedOriginal, managedImage };
}
