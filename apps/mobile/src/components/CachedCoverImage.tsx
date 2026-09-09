import { useEffect, useRef } from "react";
import { Image, type ImageProps, type ImageSource } from "expo-image";
import { useMobileCachedImage } from "../hooks/useMobileCachedImage";

type Props = ImageProps & { version?: string | number };

function RemoteCover({
  source,
  version,
  onError,
  ...props
}: Omit<Props, "source"> & { source: ImageSource & { uri: string } }) {
  const model = useMobileCachedImage(source.uri, version);
  const errorHandler = useRef(onError);
  errorHandler.current = onError;
  useEffect(() => {
    if (model.data.status === "unavailable") {
      errorHandler.current?.({ error: "cover_unavailable" });
    }
    // Confirmed authorization denials deliberately do not walk the parent's
    // provider-URL fallbacks. A missing image is an empty frame, not an auth bypass.
  }, [model.data.status]);
  const uri = model.data.uri;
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
      onError={() => {
        model.actions.failed();
      }}
    />
  );
}

/** Cover images only: explicit media downloads and full document page assets
 * keep their existing owners. FlatList mounting bounds background image work. */
export function CachedCoverImage({ source, version, ...props }: Props) {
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
      />
    );
  }
  return <Image {...props} source={source} />;
}
