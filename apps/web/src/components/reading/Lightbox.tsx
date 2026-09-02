import { memo } from "react";
import type { MouseEvent } from "react";
import { X } from "lucide-react";
import { useModalFocus } from "../../hooks/useModalFocus";

interface LightboxProps {
  src: string;
  alt?: string;
  caption?: string;
  onClose: () => void;
}

/**
 * Lightbox Component - Full-screen image viewer
 */
const Lightbox = memo(function Lightbox({
  src,
  alt,
  caption,
  onClose,
}: LightboxProps) {
  const dialogRef = useModalFocus<HTMLDivElement>({
    open: true,
    onClose,
  });

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={alt ? `Image preview: ${alt}` : "Image preview"}
      tabIndex={-1}
      className="fixed inset-0 z-[100] bg-surface-canvas/95 flex items-center justify-center"
      onClick={onClose}
    >
      <button
        type="button"
        aria-label="Close image preview"
        className="absolute top-4 right-4 p-3 text-text-secondary hover:text-text-primary border border-border hover:border-text-secondary transition-colors"
        onClick={onClose}
      >
        <X className="w-6 h-6" />
      </button>

      <div
        className="max-w-[90vw] max-h-[90vh] flex flex-col items-center"
        onClick={(e: MouseEvent<HTMLDivElement>) => e.stopPropagation()}
      >
        <img
          src={src}
          alt={alt || ""}
          className="max-w-full max-h-[80vh] object-contain border border-border"
        />
        {caption && (
          <p className="mt-4 text-center text-text-secondary font-mono text-sm max-w-xl">
            {caption}
          </p>
        )}
      </div>

      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 text-text-muted text-xs font-mono">
        Press Escape or click outside to close
      </div>
    </div>
  );
});

export default Lightbox;
