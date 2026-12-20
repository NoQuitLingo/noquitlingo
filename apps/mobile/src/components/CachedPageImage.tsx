import { useEffect, useRef } from "react";
import { Image, type ImageProps, type ImageSource } from "expo-image";
import { authService } from "@lumoralingo/api";
import {
  createOriginalImageDescriptor,
  createPageImageDescriptor,
} from "@lumoralingo/shared/client-cache";
import { useMobileCachedImage } from "../hooks/useMobileCachedImage";

type Props = Omit<ImageProps, "source"> & {
  source: ImageSource & { uri: string };
  cacheOnly?: boolean;
};

/** Visible full-page rasters use the native page owner, not Expo's URL-keyed disk
 * cache. Online fallback still works if SQLite or a file cannot be used. */
export function CachedPageImage({
  source,
  onError,
  cacheOnly = false,
  ...props
}: Props) {
  const backend = authService.getBaseUrl();
  const descriptor =
    createOriginalImageDescriptor(source.uri, backend) ??
    createPageImageDescriptor(source.uri, backend);
  const params = descriptor ? new URL(source.uri, backend).searchParams : null;
  const allowOnlineFallback =
    !descriptor ||
    !!(
      source.headers?.Authorization ||
      params?.get("token") ||
      params?.get("access_token")
    );
  const model = useMobileCachedImage(
    source.uri,
    undefined,
    "pages",
    allowOnlineFallback,
    cacheOnly,
  );
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  useEffect(() => {
    if (
      !cacheOnly &&
      (model.data.status === "denied" || model.data.status === "unavailable")
    )
      onErrorRef.current?.({ error: "page_image_unavailable" });
  }, [cacheOnly, model.data.status]);
  const identity = JSON.stringify([model.admission, descriptor ?? source.uri]);
  const uri = model.data.uri;
  const owned =
    !model.managedOriginal &&
    !model.data.transient &&
    !!descriptor &&
    !!uri?.startsWith("file:");
  return (
    <Image
      {...props}
      source={
        uri
          ? {
              ...source,
              uri,
              headers: uri === source.uri ? source.headers : undefined,
              cacheKey: owned ? JSON.stringify([identity, uri]) : undefined,
            }
          : null
      }
      // Direct/no-store fallback must not create a second opaque image cache.
      cachePolicy={owned ? "memory" : "none"}
      recyclingKey={identity}
      onError={() => {
        model.actions.failed();
      }}
    />
  );
}
