import { useEffect, useRef } from "react";
import { Image, type ImageProps, type ImageSource } from "expo-image";
import { useMobileCachedImage } from "../hooks/useMobileCachedImage";

type Props = ImageProps & {
  version?: string | number;
  /** Hidden neighboring cards may restore files, never download/fallback. */
  cacheOnly?: boolean;
  /** Native display or terminal unavailability; not a provider-fallback signal. */
  onSettled?: () => void;
};

function RemoteCover({
  source,
  version,
  cacheOnly,
  onError,
  onDisplay,
  onSettled,
  ...props
}: Omit<Props, "source"> & { source: ImageSource & { uri: string } }) {
  const model = useMobileCachedImage(
    source.uri,
    version,
    "covers",
    true,
    cacheOnly,
  );
  const handlers = useRef({ onError, onSettled });
  useEffect(() => {
    handlers.current = { onError, onSettled };
  }, [onError, onSettled]);
  useEffect(() => {
    if (model.data.status === "unavailable" && !model.managedCover) {
      handlers.current.onError?.({ error: "cover_unavailable" });
    }
    // Managed delivery owns any permitted fallback. Neither its failures nor
    // denial may escape to the parent's alternate provider/raw-image source.
    if (model.data.status === "unavailable" || model.data.status === "denied") {
      handlers.current.onSettled?.();
    }
  }, [model.data.status, model.managedCover]);
  const uri = model.data.uri;
  const transient = model.data.transient === true;
  const identity = JSON.stringify([model.scope, source.uri, version ?? null]);
  return (
    <Image
      {...props}
      source={
        uri
          ? {
              ...source,
              uri,
              headers: uri === source.uri ? source.headers : undefined,
              cacheKey: transient ? undefined : JSON.stringify([identity, uri]),
            }
          : null
      }
      // The scoped owner handles disk and network exactly once. Display-only
      // response bytes must not enter a second native cache.
      cachePolicy={transient || model.managedCover ? "none" : "memory"}
      recyclingKey={identity}
      onDisplay={
        onSettled
          ? () => {
              onDisplay?.();
              onSettled();
            }
          : onDisplay
      }
      onError={() => {
        model.actions.failed();
      }}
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
  onDisplay,
  onError,
  ...props
}: Props) {
  const image = typeof source === "string" ? { uri: source } : source;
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
        onError={onError}
        onSettled={onSettled}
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
        onSettled
          ? (event) => {
              onError?.(event);
              onSettled();
            }
          : onError
      }
    />
  );
}
