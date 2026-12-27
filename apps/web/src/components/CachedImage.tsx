import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ImgHTMLAttributes,
} from "react";
import { useWebCachedImage } from "../hooks/useWebCachedImage";
import {
  useImageRequestAdmission,
  type ImageRequestAdmission,
} from "../hooks/useImageRequestAdmission";

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, "src"> & {
  src: string;
  version?: string | number;
  onSettled?: () => void;
  onUnavailable?: () => void;
  cacheOnly?: boolean;
  /** Refresh owning metadata, never retry this obsolete image URL. */
  onRevisionChanged?: () => void;
  requestAdmission?: ImageRequestAdmission;
  /** Opt into readback for the desktop's admitted local cover capability. */
  canvasReadable?: boolean;
};

/** Visibility admission stays with the DOM, while cache/auth/expiry stay in the
 * shared model. A long shelf must not become an eager whole-library download. */
export default function CachedImage({
  src,
  version,
  loading = "lazy",
  onLoad,
  onError,
  onSettled,
  onUnavailable,
  onRevisionChanged,
  requestAdmission,
  cacheOnly = false,
  canvasReadable = false,
  style,
  ...props
}: Props) {
  const element = useRef<HTMLImageElement>(null);
  const [loadedUri, setLoadedUri] = useState<string | null>(null);
  const [visible, setVisible] = useState(loading === "eager");
  useEffect(() => {
    if (loading === "eager" || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    if (element.current) observer.observe(element.current);
    return () => observer.disconnect();
  }, [loading]);
  const model = useWebCachedImage(
    src,
    visible,
    version,
    requestAdmission,
    false,
    cacheOnly,
  );
  const browserRequest = useImageRequestAdmission(
    model.data.uri,
    requestAdmission,
  );
  const imageUri = browserRequest.uri;
  const displayed =
    imageUri && (loadedUri === imageUri || model.wasCoverDisplayed);
  useLayoutEffect(() => {
    const image = element.current;
    // Reveal an already-decoded warm URI before paint, not one passive effect
    // later. New/failed images still stay hidden until a successful load.
    setLoadedUri(
      imageUri && image?.complete && image.naturalWidth > 0 ? imageUri : null,
    );
  }, [imageUri]);
  const settled = useRef(onSettled);
  const unavailable = useRef(onUnavailable);
  const revisionChanged = useRef(onRevisionChanged);
  useEffect(() => {
    settled.current = onSettled;
    unavailable.current = onUnavailable;
    revisionChanged.current = onRevisionChanged;
  }, [onSettled, onUnavailable, onRevisionChanged]);
  useEffect(() => {
    if (model.managedCover && model.revisionChanged)
      revisionChanged.current?.();
  }, [src, model.managedCover, model.revisionChanged]);
  useEffect(() => {
    if (model.data.status === "denied" || model.data.status === "unavailable") {
      settled.current?.();
      unavailable.current?.();
    }
  }, [model.data.status]);
  return (
    <img
      {...props}
      ref={element}
      crossOrigin={
        canvasReadable && imageUri?.startsWith("noquitlingo-cover:")
          ? "anonymous"
          : props.crossOrigin
      }
      src={imageUri ?? undefined}
      // Visibility admission already bounded cold work. Do not defer decoding a
      // local warm hit behind a second browser lazy-loading check.
      loading={imageUri ? "eager" : loading}
      // Keep the image's layout/observer/alt semantics, but never paint the
      // browser's broken-image fallback while the local URI or image is loading.
      style={{
        ...style,
        opacity: displayed ? style?.opacity : 0,
      }}
      data-client-media-state={
        model.data.status === "denied" || model.data.status === "unavailable"
          ? "unavailable"
          : displayed
            ? "ready"
            : "loading"
      }
      data-client-media-source={
        model.data.uri
          ? /^(blob:|noquitlingo-cover:)/.test(model.data.uri)
            ? "local"
            : "remote"
          : undefined
      }
      onLoad={(event) => {
        browserRequest.complete();
        if (event.currentTarget.naturalWidth > 0) {
          const uri = event.currentTarget.getAttribute("src");
          model.markCoverDisplayed(uri);
          setLoadedUri(uri);
        }
        settled.current?.();
        onLoad?.(event);
      }}
      onError={(event) => {
        browserRequest.complete();
        setLoadedUri(null);
        if (!model.actions.failed()) {
          settled.current?.();
          unavailable.current?.();
          // Negotiated images must not turn decode failure into a parent read.
          if (!model.managedImage) onError?.(event);
        }
      }}
    />
  );
}
