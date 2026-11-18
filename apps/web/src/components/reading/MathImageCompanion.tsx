import { Loader2, Maximize2, RotateCcw } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";
import type { MathImageCompanion as CompanionImage } from "@lumoralingo/shared";
import OriginalReaderImage from "../OriginalReaderImage";
import { buildContentImageUrl } from "../../utils/mediaUrl";

interface Props {
  companion: CompanionImage;
  sourceId: string;
  documentRevision?: string;
  imageDeliveryUrls?: unknown;
}

/** One presentation companion; the existing formula text/token owner is untouched. */
export function MathImageCompanion({
  companion,
  sourceId,
  documentRevision,
  imageDeliveryUrls,
}: Props) {
  const { t } = useI18n();
  const label = t("reading:math.sourceImage");
  const src = buildContentImageUrl(sourceId, companion.imagePath, {
    kind: "epub",
    documentRevision,
    imageDeliveryUrls,
  });
  return (
    <OriginalReaderImage
      src={src}
      alt={companion.alt || label}
      caption={label}
      formulaDimensions={companion}
      width={companion.width}
      height={companion.height}
      loading="lazy"
      className="!m-0 absolute inset-0 block h-full w-full object-contain"
      style={{
        filter: "none",
        backgroundColor: "var(--color-surface-publisherCanvas)",
      }}
    >
      {({ image, ready, unavailable, retry, open }) => (
        <figure
          data-testid="math-image-companion"
          className="not-prose my-3 overflow-hidden rounded border border-border"
          onClick={(event) => event.stopPropagation()}
        >
          <figcaption
            dir="auto"
            className="flex min-h-11 items-center gap-2 px-3 text-xs text-text-secondary"
          >
            <span className="min-w-0 flex-1">{label}</span>
            <button
              type="button"
              aria-label={
                unavailable
                  ? t("reading:pageReader.tryImageAgain")
                  : t("reading:actions.imagePreview")
              }
              disabled={!ready && !unavailable}
              onClick={unavailable ? retry : open}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded hover:bg-surface-raisedHover disabled:opacity-50"
            >
              {unavailable ? (
                <RotateCcw aria-hidden="true" className="h-4 w-4" />
              ) : (
                <Maximize2 aria-hidden="true" className="h-4 w-4" />
              )}
            </button>
          </figcaption>
          <div
            aria-busy={!ready && !unavailable}
            className="relative mx-auto overflow-hidden bg-surface-publisherCanvas"
            style={{
              width: companion.width,
              maxWidth: "100%",
              minHeight: 48,
              maxHeight: 360,
              aspectRatio: `${companion.width} / ${companion.height}`,
            }}
          >
            {image}
            {!ready && (
              <div
                className="absolute inset-0 flex items-center justify-center px-2 text-center text-xs text-text-publisherInk"
                role={unavailable ? "status" : undefined}
              >
                {unavailable ? (
                  t("reading:math.imageUnavailable")
                ) : (
                  <Loader2
                    aria-hidden="true"
                    className="h-4 w-4 animate-spin"
                  />
                )}
              </div>
            )}
          </div>
        </figure>
      )}
    </OriginalReaderImage>
  );
}
