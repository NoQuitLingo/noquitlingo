import React, { useState, useRef, useEffect, memo } from "react";
import { Loader2, ZoomIn } from "lucide-react";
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
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);

  // 懒加载
  useEffect(() => {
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
  }, [src]);

  if (error) return null;

  return (
    <figure className="my-8 group flex flex-col items-center">
      <div
        className="relative max-w-full cursor-pointer"
        onClick={() => onImageClick?.(src, alt, caption)}
      >
        {!loaded && (
          <div className="absolute inset-0 flex items-center justify-center bg-surface-card">
            <Loader2 className="w-6 h-6 animate-spin text-text-muted" />
          </div>
        )}
        <img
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
        <div className="absolute bottom-2 right-2 p-2 bg-surface-canvas/50 text-action-primary-bg opacity-0 group-hover:opacity-100 transition-opacity">
          <ZoomIn className="w-4 h-4" />
        </div>
      </div>
      {caption && (
        <figcaption className="mt-2 text-sm text-text-secondary font-mono italic px-2">
          {caption}
        </figcaption>
      )}
    </figure>
  );
});

export default ImageBlock;
