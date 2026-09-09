import { useEffect, useRef, useState, type ImgHTMLAttributes } from "react";
import { useWebCachedImage } from "../hooks/useWebCachedImage";

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, "src"> & {
  src: string;
  version?: string | number;
  onSettled?: () => void;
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
  ...props
}: Props) {
  const element = useRef<HTMLImageElement>(null);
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
  const model = useWebCachedImage(src, visible, version);
  const settled = useRef(onSettled);
  useEffect(() => {
    settled.current = onSettled;
  }, [onSettled]);
  useEffect(() => {
    if (model.data.status === "denied" || model.data.status === "unavailable")
      settled.current?.();
  }, [model.data.status]);
  return (
    <img
      {...props}
      ref={element}
      src={model.data.uri ?? undefined}
      loading={loading}
      data-client-media-source={
        model.data.uri
          ? /^(blob:|lumoralingo-cover:)/.test(model.data.uri)
            ? "local"
            : "remote"
          : undefined
      }
      onLoad={(event) => {
        settled.current?.();
        onLoad?.(event);
      }}
      onError={(event) => {
        if (!model.actions.failed()) {
          settled.current?.();
          onError?.(event);
        }
      }}
    />
  );
}
