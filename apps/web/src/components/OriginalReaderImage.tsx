import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ImgHTMLAttributes,
  type ReactElement,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useWebCachedImage } from "../hooks/useWebCachedImage";
import { isOriginalImageDeliverySource } from "../utils/mediaUrl";
import Lightbox from "./reading/Lightbox";

type ImageView = {
  image: ReactElement;
  ready: boolean;
  unavailable: boolean;
  retry: () => void;
  open: () => void;
};
type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "children"> & {
  src: string;
  caption?: string;
  formulaDimensions?: { width: number; height: number };
  retryKey?: number;
  onImageClick?: (src: string, alt?: string, caption?: string) => void;
  children: (view: ImageView) => ReactNode;
};

/** Advertised originals use the cache transport. Formula SVGs share its scoped
 * display owner but keep the admitted legacy URL; they never enter raster storage. */
export default function OriginalReaderImage(props: Props) {
  return isOriginalImageDeliverySource(props.src) || props.formulaDimensions ? (
    <ManagedImage key={props.src} {...props} />
  ) : (
    <LegacyImage key={props.src} {...props} />
  );
}

function LegacyImage({
  src,
  alt,
  caption,
  onImageClick,
  formulaDimensions: _formulaDimensions,
  children,
  retryKey = 0,
  onLoad,
  onError,
  style,
  ...props
}: Props) {
  const [ready, setReady] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setReady(false);
    setUnavailable(false);
  }, [retryKey]);
  return children({
    ready,
    unavailable,
    retry: () => {
      setReady(false);
      setUnavailable(false);
      setAttempt((value) => value + 1);
    },
    open: () => onImageClick?.(src, alt, caption),
    image: (
      <img
        {...props}
        key={`${retryKey}:${attempt}`}
        src={src}
        alt={alt}
        style={{ ...style, opacity: ready ? style?.opacity : 0 }}
        onLoad={(event) => {
          setReady(true);
          onLoad?.(event);
        }}
        onError={(event) => {
          setReady(false);
          setUnavailable(true);
          onError?.(event);
        }}
      />
    ),
  });
}

function ManagedImage({
  src,
  alt,
  caption,
  formulaDimensions,
  children,
  retryKey = 0,
  loading = "lazy",
  onLoad,
  onError: _onError,
  onImageClick: _onImageClick,
  style,
  ...props
}: Props) {
  const element = useRef<HTMLImageElement>(null);
  const [visible, setVisible] = useState(loading === "eager");
  const [loadedIdentity, setLoadedIdentity] = useState<string | null>(null);
  const [previewIdentity, setPreviewIdentity] = useState<string | null>(null);
  const [failedOwner, setFailedOwner] = useState<string | null>(null);
  const isFormula = !!formulaDimensions;
  const model = useWebCachedImage(
    src,
    visible,
    undefined,
    undefined,
    isFormula && !isOriginalImageDeliverySource(src),
  );
  const { uri: suppliedUri, status } = model.data;
  const ownerIdentity = JSON.stringify(
    isFormula
      ? [model.admission, src, model.displayEpoch]
      : [model.admission, src],
  );
  const blocked = isFormula && failedOwner === ownerIdentity;
  const uri = blocked ? null : suppliedUri;
  const displayKey = JSON.stringify([ownerIdentity, uri]);
  const [lifetime, setLifetime] = useState({ key: displayKey, epoch: 0 });
  let displayEpoch = lifetime.epoch;
  if (isFormula && lifetime.key !== displayKey) {
    // The same ordinary SVG URL can return after withdrawal. Its old load/error
    // callbacks and preview must not become current merely because A equals A.
    displayEpoch += 1;
    setLifetime({ key: displayKey, epoch: displayEpoch });
    setLoadedIdentity(null);
    setPreviewIdentity(null);
  }
  const imageIdentity = isFormula
    ? JSON.stringify([displayKey, displayEpoch])
    : displayKey;
  const currentIdentity = useRef(imageIdentity);
  useLayoutEffect(() => {
    currentIdentity.current = imageIdentity;
    setPreviewIdentity(null);
  }, [imageIdentity]);
  useEffect(() => {
    if (!isFormula) return;
    const close = () => setPreviewIdentity(null);
    const visibility = () => {
      if (document.visibilityState === "hidden") close();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", close);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", close);
    };
  }, [isFormula]);
  const actions = useRef(model.actions);
  useLayoutEffect(() => {
    actions.current = model.actions;
  }, [model.actions]);
  const previousRetry = useRef(retryKey);
  useEffect(() => {
    if (previousRetry.current === retryKey) return;
    previousRetry.current = retryKey;
    setFailedOwner(null);
    setLoadedIdentity(null);
    void actions.current.retry();
  }, [retryKey]);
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
  const ready = !!uri && loadedIdentity === imageIdentity;
  const unavailable =
    blocked || status === "denied" || status === "unavailable";
  return (
    <>
      {children({
        ready,
        unavailable,
        retry: () => {
          setFailedOwner(null);
          setLoadedIdentity(null);
          void model.actions.retry();
        },
        open: () => {
          if (ready) setPreviewIdentity(imageIdentity);
        },
        image: (
          <img
            {...props}
            key={imageIdentity}
            ref={element}
            src={uri ?? undefined}
            alt={alt}
            loading={uri ? "eager" : loading}
            style={{ ...style, opacity: ready ? style?.opacity : 0 }}
            data-client-media-state={
              unavailable ? "unavailable" : ready ? "ready" : "loading"
            }
            onLoad={(event) => {
              if (
                !uri ||
                currentIdentity.current !== imageIdentity ||
                event.currentTarget.getAttribute("src") !== uri ||
                event.currentTarget.naturalWidth <= 0
              )
                return;
              setLoadedIdentity(imageIdentity);
              onLoad?.(event);
            }}
            onError={() => {
              if (!uri || currentIdentity.current !== imageIdentity) return;
              if (isFormula) {
                currentIdentity.current = "";
                setFailedOwner(ownerIdentity);
              }
              setPreviewIdentity(null);
              setLoadedIdentity(null);
              model.actions.failed();
              // Managed failure stays with this owner, never a parent probe/fallback.
            }}
          />
        ),
      })}
      {previewIdentity &&
        previewIdentity === imageIdentity &&
        ready &&
        createPortal(
          <Lightbox
            src={uri}
            alt={alt}
            caption={caption}
            formulaDimensions={formulaDimensions}
            onClose={() => setPreviewIdentity(null)}
          />,
          document.body,
        )}
    </>
  );
}
