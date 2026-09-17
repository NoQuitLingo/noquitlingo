import React, { useState, useRef, useEffect, memo } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { ImageOff, Loader2, RotateCcw, ZoomIn } from "lucide-react";
import type { ImageBlockProps } from "../types";

/**
 * 图片渲染组件
 *
 * 功能：
 * - 懒加载 (Intersection Observer)
 * - 点击放大
 * - 加载状态
 * - 错误处理
 */
export const ImageBlock = memo(function ImageBlock({
  src,
  alt,
  caption,
  onImageClick,
}: ImageBlockProps) {
  const { t } = useI18n();
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const imgRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    setLoaded(false);
    setError(false);
    setAttempt(0);
  }, [src]);

  // 懒加载
  useEffect(() => {
    if (error) return;
    if (typeof IntersectionObserver === "undefined") {
      if (imgRef.current) imgRef.current.src = src;
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && imgRef.current) {
          imgRef.current.src = src;
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );

    if (imgRef.current) {
      observer.observe(imgRef.current);
    }

    return () => observer.disconnect();
  }, [attempt, error, src]);

  const retry = () => {
    setLoaded(false);
    setError(false);
    setAttempt((value) => value + 1);
  };

  return (
    <figure className="group my-8 flex flex-col items-center">
      {error ? (
        <div
          role="status"
          className="flex min-h-36 w-full max-w-xl flex-col items-center justify-center rounded-xl border border-border bg-surface-card px-5 py-6 text-center"
        >
          <ImageOff aria-hidden="true" className="h-6 w-6 text-text-muted" />
          <p className="mt-2 text-sm font-medium text-text-primary">
            {t("content:generic.imageLoadFailed")}
          </p>
          <button
            type="button"
            onClick={retry}
            className="mt-3 inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-semibold text-text-secondary transition-colors hover:bg-surface-raisedHover hover:text-text-primary"
          >
            <RotateCcw aria-hidden="true" className="h-4 w-4" />
            {t("content:generic.retryImage")}
          </button>
        </div>
      ) : (
        <div
          className="relative max-w-full cursor-pointer"
          onClick={() => onImageClick?.(src, alt, caption)}
        >
          {!loaded && (
            <div
              role="status"
              aria-label={t("content:generic.loadingImage")}
              className="absolute inset-0 flex items-center justify-center bg-surface-card"
            >
              <Loader2
                aria-hidden="true"
                className="h-6 w-6 animate-spin text-text-muted"
              />
            </div>
          )}
          <img
            key={attempt}
            ref={imgRef}
            alt={alt || ""}
            className={`block transition-opacity duration-300 ${
              loaded ? "opacity-100" : "opacity-0"
            }`}
            style={{ width: "auto", maxWidth: "100%", height: "auto" }}
            onLoad={() => setLoaded(true)}
            onError={() => setError(true)}
          />
          {/* Zoom icon overlay */}
          <div className="absolute bottom-2 right-2 bg-surface-canvas/50 p-2 text-action-primary-bg opacity-0 transition-opacity group-hover:opacity-100">
            <ZoomIn aria-hidden="true" className="h-4 w-4" />
          </div>
        </div>
      )}
      {caption && (
        <figcaption className="mt-2 text-sm text-text-secondary font-mono italic px-2">
          {caption}
        </figcaption>
      )}
    </figure>
  );
});

export default ImageBlock;
