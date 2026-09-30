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
  retryKey?: number;
  onImageClick?: (src: string, alt?: string, caption?: string) => void;
  children: (view: ImageView) => ReactNode;
};

/** Only advertised originals use the cache transport. Legacy/large assets keep
 * their native authorized URL behavior, without a speculative fetch first. */
export default function OriginalReaderImage(props: Props) {
  return isOriginalImageDeliverySource(props.src) ? (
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
  const [loadedUri, setLoadedUri] = useState<string | null>(null);
  const [previewUri, setPreviewUri] = useState<string | null>(null);
  const model = useWebCachedImage(src, visible);
  const { uri, status } = model.data;
  const actions = useRef(model.actions);
  useLayoutEffect(() => {
    actions.current = model.actions;
  }, [model.actions]);
  const previousRetry = useRef(retryKey);
  useEffect(() => {
    if (previousRetry.current === retryKey) return;
    previousRetry.current = retryKey;
    setLoadedUri(null);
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
  const ready = !!uri && loadedUri === uri;
  const unavailable = status === "denied" || status === "unavailable";
  return (
    <>
      {children({
        ready,
        unavailable,
        retry: () => {
          setLoadedUri(null);
          void model.actions.retry();
        },
        open: () => {
          if (ready) setPreviewUri(uri);
        },
        image: (
          <img
            {...props}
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
                event.currentTarget.getAttribute("src") !== uri ||
                event.currentTarget.naturalWidth <= 0
              )
                return;
              setLoadedUri(uri);
              onLoad?.(event);
            }}
            onError={() => {
              setLoadedUri(null);
              model.actions.failed();
              // Managed failure stays with this owner, never a parent probe/fallback.
            }}
          />
        ),
      })}
      {previewUri &&
        previewUri === uri &&
        ready &&
        createPortal(
          <Lightbox
            src={uri}
            alt={alt}
            caption={caption}
            onClose={() => setPreviewUri(null)}
          />,
          document.body,
        )}
    </>
  );
}
