import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { authService } from "@lumoralingo/api";
import { useMediaReadModel } from "@lumoralingo/shared";
import {
  createMediaDescriptor,
  isManagedCoverDeliveryUrl,
  isManagedOriginalImageDeliveryUrl,
  isOriginalImageDeliveryCandidate,
} from "@lumoralingo/shared/client-cache";
import {
  getMobileMediaCache,
  getMobilePageImageCache,
} from "../lib/mobileClientCache";
import { createMobileImageResource } from "../lib/mobileImageResource";

export function useMobileCachedImage(
  uri: string,
  version?: string | number,
  kind: "covers" | "pages" = "covers",
  allowOnlineFallback = true,
  cacheOnly = false,
) {
  const backend = authService.getBaseUrl();
  const cache =
    kind === "pages" ? getMobilePageImageCache() : getMobileMediaCache();
  // Lease/status updates do not change these lexical URL decisions. Keep
  // admission and resource ownership live, outside this per-view memo.
  const { managedCover, managedOriginal, managedImage, warmKey } =
    useMemo(() => {
      const managedCover =
        kind === "covers" && isManagedCoverDeliveryUrl(uri, backend);
      const managedOriginal =
        kind === "pages" && isManagedOriginalImageDeliveryUrl(uri, backend);
      return {
        managedCover,
        managedOriginal,
        // Invalid/foreign original delivery attempts must not reach a native URL sink.
        managedImage: managedCover || isOriginalImageDeliveryCandidate(uri),
        warmKey:
          kind === "covers"
            ? createMediaDescriptor(uri, backend, version)
            : null,
      };
    }, [uri, backend, version, kind]);
  const [displayEpoch, setDisplayEpoch] = useState(0);
  useLayoutEffect(
    () =>
      cache.subscribe((change) => {
        // No raster resource key exists for an ordinary source SVG. Preserve a
        // distinct display lifetime across a batched scope-wide invalidation.
        if (
          change.kind === "scope" ||
          (change.scope === cache.getScope() && !change.key)
        )
          setDisplayEpoch((value) => value + 1);
      }),
    [cache],
  );
  const model = useMediaReadModel({
    cache,
    identity: JSON.stringify([kind, uri, backend, version ?? null]),
    fallbackUri: allowOnlineFallback && !managedImage ? uri : null,
    cacheOnly,
    warmKey,
    resource: () => createMobileImageResource(uri, backend, kind, version),
  });
  const actions = useRef(model.actions);
  actions.current = model.actions;
  useEffect(() => {
    if (cacheOnly) return;
    let last = 0;
    const refresh = () => {
      if (
        !focusManager.isFocused() ||
        !onlineManager.isOnline() ||
        Date.now() - last < 30_000
      )
        return;
      last = Date.now();
      void actions.current.revalidate();
    };
    // App root already owns the native listeners. Subscribe to that owner,
    // not one AppState / network listener for every mounted cover.
    const focus = focusManager.subscribe(refresh);
    const online = onlineManager.subscribe(refresh);
    return () => {
      focus();
      online();
    };
  }, [cacheOnly]);
  return {
    ...model,
    scope: cache.getScope(),
    admission: cache.getAdmission(),
    displayEpoch,
    managedCover,
    managedOriginal,
  };
}
