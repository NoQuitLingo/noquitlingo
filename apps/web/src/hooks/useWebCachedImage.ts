import { useEffect, useRef } from "react";
import { authService } from "@lumoralingo/api";
import { useMediaReadModel } from "@lumoralingo/shared";
import {
  createMediaDescriptor,
  fetchConditionalImage,
  type MediaResource,
} from "@lumoralingo/shared/client-cache";
import { getWebMediaCache } from "../lib/webClientCache";
import { resolveBackendOrigin } from "../utils/backendEndpoint";
import { createWebTransientCover } from "../lib/webTransientCover";
import type { ImageRequestAdmission } from "./useImageRequestAdmission";

export function useWebCachedImage(
  uri: string,
  enabled: boolean,
  version?: string | number,
  requestAdmission?: ImageRequestAdmission,
) {
  const backend = resolveBackendOrigin();
  const descriptor = createMediaDescriptor(uri, backend, version);
  const model = useMediaReadModel({
    cache: getWebMediaCache(),
    identity: JSON.stringify([uri, backend, version ?? null]),
    fallbackUri: uri,
    warmKey: descriptor,
    enabled,
    resource: async (): Promise<MediaResource | null> => {
      if (!descriptor || !globalThis.crypto?.subtle) return null;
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
      }
      return {
        key,
        createTransientFile: createWebTransientCover,
        fetch: async ({ signal, validators }) => {
          const release = await requestAdmission?.(signal);
          try {
            return await fetchConditionalImage({
              signal,
              validators,
              request: (init) =>
                own
                  ? authService.authFetch(url.href, {
                      ...init,
                      referrerPolicy: "no-referrer",
                    })
                  : fetch(url.href, {
                      ...init,
                      credentials: "omit",
                      referrerPolicy: "no-referrer",
                    }),
            });
          } finally {
            release?.();
          }
        },
      };
    },
  });
  const actions = useRef(model.actions);
  useEffect(() => {
    actions.current = model.actions;
  }, [model.actions]);
  useEffect(() => {
    if (!enabled) return;
    let last = 0;
    const refresh = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < 30_000)
        return;
      last = Date.now();
      void actions.current.revalidate();
    };
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [enabled]);
  return model;
}
