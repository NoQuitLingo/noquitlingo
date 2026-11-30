import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { Image, type ImageProps, type ImageSource } from "expo-image";
import { useMobileCachedImage } from "../hooks/useMobileCachedImage";
import {
  miniPlayerArtworkFromLease,
  type MiniPlayerEdgeArtwork,
} from "./ui/miniPlayerEdgeArtwork";

type Props = ImageProps & {
  version?: string | number;
  /** Hidden neighboring cards may restore files, never download/fallback. */
  cacheOnly?: boolean;
  /** A prior onDisplay receipt is no longer valid for the current image material. */
  onDisplayReset?: () => void;
  /** Native display or terminal unavailability; not a provider-fallback signal. */
  onSettled?: () => void;
  /** Withdrawn/missing artwork; show a local placeholder, never a provider fallback. */
  onUnavailable?: () => void;
  /** Optional passive paint shares this owner's live admission; null retires it. */
  onMaterialArtwork?: (artwork: MiniPlayerEdgeArtwork | undefined) => void;
};

function RemoteCover({
  source,
  version,
  cacheOnly,
  ...props
}: Omit<Props, "source"> & { source: ImageSource & { uri: string } }) {
  const model = useMobileCachedImage(
    source.uri,
    version,
    "covers",
    true,
    cacheOnly,
  );
  return (
    <CachedCoverImageView
      {...props}
      source={source}
      version={version}
      model={model}
    />
  );
}

/** Render a live cache model without acquiring a second lease. This keeps the
 * same native cache identity when a selected thumbnail enters the full player. */
export function CachedCoverImageView({
  model,
  source,
  version,
  onError,
  onDisplay,
  onDisplayReset,
  onSettled,
  onUnavailable,
  onMaterialArtwork,
  ...props
}: Omit<Props, "source" | "cacheOnly"> & {
  source: ImageSource & { uri: string };
  model: ReturnType<typeof useMobileCachedImage>;
}) {
  const handlers = useRef({ onError, onSettled, onUnavailable });
  useEffect(() => {
    handlers.current = { onError, onSettled, onUnavailable };
  }, [onError, onSettled, onUnavailable]);
  useEffect(() => {
    if (model.data.status === "unavailable" && !model.managedCover) {
      handlers.current.onError?.({ error: "cover_unavailable" });
    }
    // Managed delivery owns any permitted fallback. Neither its failures nor
    // denial may escape to the parent's alternate provider/raw-image source.
    if (model.data.status === "unavailable" || model.data.status === "denied") {
      handlers.current.onUnavailable?.();
      handlers.current.onSettled?.();
    }
  }, [model.data.status, model.managedCover]);
  const uri = model.data.uri;
  const transient = model.data.transient === true;
  const identity = JSON.stringify([model.scope, source.uri, version ?? null]);
  const materialIdentity = JSON.stringify([identity, uri, model.displayEpoch]);
  useLayoutEffect(() => {
    onDisplayReset?.();
  }, [materialIdentity, onDisplayReset]);
  useLayoutEffect(() => {
    if (!onMaterialArtwork) return;
    onMaterialArtwork(miniPlayerArtworkFromLease(uri, materialIdentity));
    return () => onMaterialArtwork(undefined);
  }, [uri, materialIdentity, onMaterialArtwork]);
  const display = useRef({ identity, uri });
  display.current = { identity, uri };
  // expo-image is pure: a lease/status-only update need not update its native
  // source or handlers. URI, credentials and cache eligibility still invalidate.
  const nativeSource = useMemo(
    () =>
      uri
        ? {
            ...source,
            uri,
            headers: uri === source.uri ? source.headers : undefined,
            cacheKey: transient ? undefined : JSON.stringify([identity, uri]),
          }
        : null,
    [source, uri, identity, transient],
  );
  const handleDisplay = useCallback(() => {
    if (
      !uri ||
      display.current.identity !== identity ||
      display.current.uri !== uri
    )
      return;
    onDisplay?.();
    onSettled?.();
  }, [uri, identity, onDisplay, onSettled]);
  const { failed } = model.actions;
  const handleError = useCallback(() => {
    failed();
  }, [failed]);
  return (
    <Image
      {...props}
      source={nativeSource}
      // The scoped owner handles disk and network exactly once. Display-only
      // response bytes must not enter a second native cache.
      cachePolicy={transient || model.managedCover ? "none" : "memory"}
      recyclingKey={identity}
      onDisplay={handleDisplay}
      onError={handleError}
    />
  );
}

/** Cover images only: explicit media downloads and full document page assets
 * keep their existing owners. FlatList mounting bounds background image work. */
export function CachedCoverImage({
  source,
  version,
  cacheOnly,
  onSettled,
  onUnavailable,
  onDisplayReset,
  onDisplay,
  onError,
  onMaterialArtwork,
  ...props
}: Props) {
  const image = typeof source === "string" ? { uri: source } : source;
  const directUri =
    image &&
    typeof image === "object" &&
    !Array.isArray(image) &&
    "uri" in image &&
    typeof image.uri === "string" &&
    !/^https?:\/\//i.test(image.uri)
      ? image.uri
      : null;
  useLayoutEffect(() => {
    if (directUri) onDisplayReset?.();
  }, [directUri, onDisplayReset]);
  useLayoutEffect(() => {
    if (!directUri || !onMaterialArtwork) return;
    onMaterialArtwork(miniPlayerArtworkFromLease(directUri, directUri));
    return () => onMaterialArtwork(undefined);
  }, [directUri, onMaterialArtwork]);
  if (
    image &&
    typeof image === "object" &&
    !Array.isArray(image) &&
    "uri" in image &&
    typeof image.uri === "string" &&
    /^https?:\/\//i.test(image.uri)
  ) {
    return (
      <RemoteCover
        {...props}
        source={{ ...image, uri: image.uri }}
        version={version}
        cacheOnly={cacheOnly}
        onDisplay={onDisplay}
        onDisplayReset={onDisplayReset}
        onError={onError}
        onSettled={onSettled}
        onUnavailable={onUnavailable}
        onMaterialArtwork={onMaterialArtwork}
      />
    );
  }
  return (
    <Image
      {...props}
      source={source}
      onDisplay={
        onSettled
          ? () => {
              onDisplay?.();
              onSettled();
            }
          : onDisplay
      }
      onError={
        onSettled || onUnavailable
          ? (event) => {
              onError?.(event);
              onUnavailable?.();
              onSettled?.();
            }
          : onError
      }
    />
  );
}
