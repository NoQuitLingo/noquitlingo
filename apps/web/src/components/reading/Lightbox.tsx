import { memo } from "react";
import type { MouseEvent } from "react";
import { X } from "lucide-react";
import { useI18n } from "@noquitlingo/i18n/react";
import { useModalFocus } from "../../hooks/useModalFocus";

interface LightboxProps {
  src: string;
  alt?: string;
  caption?: string;
  formulaDimensions?: { width: number; height: number };
  onClose: () => void;
}

/**
 * Lightbox Component - Full-screen image viewer
 */
const Lightbox = memo(function Lightbox({
  src,
  alt,
  caption,
  formulaDimensions,
  onClose,
}: LightboxProps) {
  const { t } = useI18n();
  const dialogRef = useModalFocus<HTMLDivElement>({
    open: true,
    onClose,
  });

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={
        alt
          ? t("reading:actions.imagePreviewWithAlt", { alt })
          : t("reading:actions.imagePreview")
      }
      tabIndex={-1}
      className="fixed inset-0 z-[100] bg-surface-canvas/95 flex items-center justify-center"
      onClick={onClose}
    >
      <button
        type="button"
        aria-label={t("reading:actions.closeImagePreview")}
        className="absolute top-4 end-4 p-3 text-text-secondary hover:text-text-primary border border-border hover:border-text-secondary transition-colors"
        onClick={onClose}
      >
        <X className="w-6 h-6" />
      </button>

      <div
        className={
          formulaDimensions
            ? "max-w-[90vw] max-h-[80vh] overflow-auto rounded bg-surface-publisherCanvas p-4"
            : "max-w-[90vw] max-h-[90vh] flex flex-col items-center"
        }
        onClick={(e: MouseEvent<HTMLDivElement>) => e.stopPropagation()}
        dir={formulaDimensions ? "ltr" : undefined}
      >
        <img
          src={src}
          alt={alt || ""}
          className={
            formulaDimensions
              ? "block object-contain"
              : "max-w-full max-h-[80vh] object-contain border border-border"
          }
          style={
            formulaDimensions
              ? {
                  width: Math.min(4096, formulaDimensions.width * 2),
                  minWidth: "100%",
                  maxWidth: "none",
                  maxHeight: 4096,
                  height: "auto",
                  backgroundColor: "var(--color-surface-publisherCanvas)",
                  filter: "none",
                }
              : undefined
          }
        />
        {caption && (
          <p
            dir={formulaDimensions ? "auto" : undefined}
            className={
              formulaDimensions
                ? "mt-4 text-center text-text-publisherInk text-sm max-w-xl"
                : "mt-4 text-center text-text-secondary font-mono text-sm max-w-xl"
            }
          >
            {caption}
          </p>
        )}
      </div>

      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 text-text-muted text-xs font-mono">
        {t("reading:actions.closeImagePreviewHint")}
      </div>
    </div>
  );
});

export default Lightbox;
