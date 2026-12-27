import { useI18n } from "@noquitlingo/i18n/react";

import type { ContentOcrRegion, ContentOcrResult } from "../../api/comic";

const clampPercentage = (value: number) => Math.min(100, Math.max(0, value));

const getOcrRegionStyle = (
  result: ContentOcrResult,
  region: ContentOcrRegion,
) => {
  const bbox = region.bbox;
  if (
    !bbox ||
    ![bbox.x, bbox.y, bbox.width, bbox.height].every(Number.isFinite) ||
    bbox.width <= 0 ||
    bbox.height <= 0
  )
    return null;

  const isRelative = result.coordinate_unit === "relative";
  if (
    !isRelative &&
    (!Number.isFinite(result.image_width) ||
      !Number.isFinite(result.image_height) ||
      result.image_width <= 0 ||
      result.image_height <= 0)
  )
    return null;
  if (
    !isRelative &&
    result.coordinate_space !== "original_image_pixels" &&
    !result.geometry_backprojected
  )
    return null;

  const xRatio = isRelative ? bbox.x : bbox.x / result.image_width;
  const yRatio = isRelative ? bbox.y : bbox.y / result.image_height;
  const widthRatio = isRelative ? bbox.width : bbox.width / result.image_width;
  const heightRatio = isRelative
    ? bbox.height
    : bbox.height / result.image_height;
  const left = clampPercentage(xRatio * 100);
  const top = clampPercentage(yRatio * 100);
  const width = Math.min(clampPercentage(widthRatio * 100), 100 - left);
  const height = Math.min(clampPercentage(heightRatio * 100), 100 - top);
  if (width <= 0 || height <= 0) return null;
  return {
    left: `${left}%`,
    top: `${top}%`,
    width: `${width}%`,
    height: `${height}%`,
  };
};

export function PdfOcrTextLayer({
  result,
  onRegionClick,
}: {
  result: ContentOcrResult | null;
  onRegionClick: (region: ContentOcrRegion) => void;
}) {
  const { t } = useI18n();
  if (result?.status !== "ready" || !result.regions?.length) return null;

  return (
    <div
      className="pointer-events-none absolute inset-0 z-20"
      aria-label={t("content:pdf.ocrTextLayer")}
    >
      {result.regions.map((region) => {
        const regionStyle = getOcrRegionStyle(result, region);
        if (!regionStyle || !region.text.trim()) return null;
        return (
          <button
            key={region.id}
            type="button"
            aria-label={t("content:pdf.ocrText", {
              text: region.text.trim(),
            })}
            title={region.text.trim()}
            onClick={(event) => {
              event.stopPropagation();
              onRegionClick(region);
            }}
            className="pointer-events-auto absolute rounded-sm border border-action-primary-bg/35 bg-action-primary-bg/10 text-transparent transition-colors active:bg-action-primary-bg/20"
            style={regionStyle}
          >
            {region.text}
          </button>
        );
      })}
    </div>
  );
}
