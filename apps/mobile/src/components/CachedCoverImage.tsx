import { useEffect, useRef } from "react";
import { Image, type ImageProps, type ImageSource } from "expo-image";
import { authService } from "@lumoralingo/api";
import { createMediaDescriptor } from "@lumoralingo/shared/client-cache";
import { useMobileCachedImage } from "../hooks/useMobileCachedImage";

type Props = ImageProps & {
  version?: string | number;
  /** Paint an approved credential-free URL while its scoped cache lookup is pending. */
  eagerCredentialFreeFallback?: boolean;
  /** Native display or terminal unavailability; not a provider-fallback signal. */
  onSettled?: () => void;
};

const isCredentialFreeEagerSource = (
  source: ImageSource & { uri: string },
  backend: string,
) => {
  if (source.headers != null) return false;
  try {
    const base = new URL(backend.endsWith("/") ? backend : `${backend}/`);
    const url = new URL(source.uri, base);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      createMediaDescriptor(source.uri, backend) == null
    ) {
      return false;
    }
    if (url.origin !== base.origin) return true;

    // These routes serve only public podcast artwork. Keep every other backend
    // asset behind the authenticated cache owner, and reject tokenized URLs.
    const basePath = base.pathname.replace(/\/+$/, "");
    const path = url.pathname.slice(basePath.length);
    return (
      /^\/api\/podcast\/(?:feed|episode)\/\d+\/artwork$/.test(path) &&
      [...url.searchParams.keys()].every((key) => key === "variant")
    );
  } catch {
    return false;
  }
};

function RemoteCover({
  source,
  version,
  eagerCredentialFreeFallback = false,
  onError,
  onDisplay,
  onSettled,
  ...props
}: Omit<Props, "source"> & { source: ImageSource & { uri: string } }) {
  const model = useMobileCachedImage(source.uri, version);
  const handlers = useRef({ onError, onSettled });
  useEffect(() => {
    handlers.current = { onError, onSettled };
  }, [onError, onSettled]);
  useEffect(() => {
    if (model.data.status === "unavailable") {
      handlers.current.onError?.({ error: "cover_unavailable" });
    }
    // Denial settles the loading surface, never the parent's provider fallback.
    if (model.data.status === "unavailable" || model.data.status === "denied") {
      handlers.current.onSettled?.();
    }
  }, [model.data.status]);
  const eagerUri =
    eagerCredentialFreeFallback &&
    model.scope &&
    (model.data.status === "idle" || model.data.status === "loading") &&
    isCredentialFreeEagerSource(source, authService.getBaseUrl())
      ? source.uri
      : null;
  const isEagerFallback = model.data.uri == null && eagerUri != null;
  const uri = model.data.uri ?? eagerUri;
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
              cacheKey: JSON.stringify([identity, uri]),
            }
          : null
      }
      // The scoped file/index service owns persistence. Expo retains only decoded
      // memory images, with account-specific keys and explicit cell recycling.
      cachePolicy="memory"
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
        // The scoped cache request may still produce a local file. Only a
        // settled source failure is authoritative for provider fallback.
        if (!isEagerFallback) model.actions.failed();
      }}
    />
  );
}

/** Cover images only: explicit media downloads and full document page assets
 * keep their existing owners. FlatList mounting bounds background image work. */
export function CachedCoverImage({
  source,
  version,
  eagerCredentialFreeFallback,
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
        eagerCredentialFreeFallback={eagerCredentialFreeFallback}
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
