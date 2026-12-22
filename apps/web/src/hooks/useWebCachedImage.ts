import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useMediaReadModel } from "@noquitlingo/shared";
import {
  createMediaDescriptor,
  createPageImageDescriptor,
  createOriginalImageDescriptor,
  isManagedCoverDeliveryUrl,
  isManagedOriginalImageDeliveryUrl,
  type MediaReadResult,
} from "@noquitlingo/shared/client-cache";
import { getWebMediaCache } from "../lib/webClientCache";
import { resolveBackendOrigin } from "../utils/backendEndpoint";
import { isOriginalImageDeliverySource } from "../utils/mediaUrl";
import { createWebImageResource } from "../lib/webImageResource";
import type { ImageRequestAdmission } from "./useImageRequestAdmission";

// Scope display proof to a particular warm lease. A disk hit that has never
// painted, or a replacement URL for the same artwork, is not a display hit.
const displayedNativeCovers = new WeakSet<MediaReadResult>();

export function useWebCachedImage(
  uri: string,
  enabled: boolean,
  version?: string | number,
  requestAdmission?: ImageRequestAdmission,
  directSource = false,
  cacheOnly = false,
) {
  const backend = resolveBackendOrigin();
  const originalCandidate = isOriginalImageDeliverySource(uri);
  const managedOriginal = isManagedOriginalImageDeliveryUrl(uri, backend);
  const pageDescriptor = createPageImageDescriptor(uri, backend);
  const descriptor = originalCandidate
    ? createOriginalImageDescriptor(uri, backend)
    : (pageDescriptor ?? createMediaDescriptor(uri, backend, version));
  const managedCover = isManagedCoverDeliveryUrl(uri, backend);
  const managedImage = managedCover || originalCandidate || !!pageDescriptor;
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
  const cache = getWebMediaCache();
  const [displayEpoch, setDisplayEpoch] = useState(0);
  useLayoutEffect(
    () =>
      cache.subscribe((change) => {
        // An ordinary formula asset has no raster key. Scope-wide withdrawal
        // must retire its presentation even if A -> null -> A is React-batched.
        if (
          change.kind === "scope" ||
          (change.scope === cache.getScope() && !change.key)
        )
          setDisplayEpoch((value) => value + 1);
      }),
    [cache],
  );
  const directAsset = directSource && !managedImage;
  const model = useMediaReadModel({
    cache,
    identity: JSON.stringify([
      uri,
      backend,
      version ?? null,
      originalCandidate ? foreground.epoch : null,
    ]),
    // Negotiated images (including invalid attempts) never escape this owner.
    fallbackUri: managedImage ? null : uri,
    cacheOnly,
    warmKey:
      directAsset || originalCandidate || pageDescriptor ? null : descriptor,
    enabled: enabled && (!originalCandidate || foreground.visible),
    // A non-advertised formula can be SVG. Its scope-admitted browser URI must
    // not first probe SVG through the raster-only storage/decoder transport.
    resource: () =>
      directAsset
        ? Promise.resolve(null)
        : createWebImageResource(uri, backend, version, requestAdmission),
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
  const admission = cache.getAdmission();
  const warmCover =
    descriptor && model.data.uri?.startsWith("lumoralingo-cover:")
      ? cache.warm.peek(descriptor)?.result
      : undefined;
  const sameCover =
    warmCover?.file?.uri === model.data.uri ? warmCover : undefined;
  return {
    ...model,
    admission,
    displayEpoch,
    wasCoverDisplayed: !!sameCover && displayedNativeCovers.has(sameCover),
    markCoverDisplayed: (uri: string | null) => {
      if (
        sameCover &&
        sameCover.file?.uri === uri &&
        cache.getAdmission() === admission
      )
        displayedNativeCovers.add(sameCover);
    },
    managedCover,
    managedOriginal,
    managedImage,
  };
}
