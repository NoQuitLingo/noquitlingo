import type { SourceShelfItem, SourceType } from "@lumoralingo/api";
import { resolveSourceListCoverUrl } from "../sourceCoverUrl";
import { spacingTokens } from "../../../styles/tokens";

/** All native anchors use window coordinates, never list-cell coordinates. */
export type CoverRect = { x: number; y: number; width: number; height: number };
export type CoverArtwork = "image" | "generated";
export type BookCoverAnchor = {
  coordinateSpace: "window";
  itemId: number;
  identity: string;
  artwork: CoverArtwork;
  rect: CoverRect;
  /** Recycled, scrolled, resized and detached anchors immediately retire. */
  isCurrent: () => boolean;
  watch: (onInvalidated: () => void) => () => void;
};

export function getBookCoverIdentity(item: SourceShelfItem, type?: SourceType) {
  return JSON.stringify([
    type ?? null,
    item.item_db_id,
    item.item_id,
    item.source_format ?? null,
    resolveSourceListCoverUrl(item) ?? null,
    item.cover?.version ?? null,
  ]);
}

export function isVisibleCover(rect: CoverRect, viewport: CoverRect) {
  return (
    Object.values(rect).every(Number.isFinite) &&
    Object.values(viewport).every(Number.isFinite) &&
    rect.width > 0 &&
    rect.height > 0 &&
    viewport.width > 0 &&
    viewport.height > 0 &&
    rect.x >= viewport.x - 1 &&
    rect.y >= viewport.y - 1 &&
    rect.x + rect.width <= viewport.x + viewport.width + 1 &&
    rect.y + rect.height <= viewport.y + viewport.height + 1
  );
}

export function coverInModal(anchor: BookCoverAnchor, host: CoverRect) {
  if (!anchor.isCurrent() || !isVisibleCover(anchor.rect, host)) return null;
  return {
    ...anchor.rect,
    x: anchor.rect.x - host.x,
    y: anchor.rect.y - host.y,
  };
}

export function getBookModeLayout({
  width,
  height,
  fontScale,
  labels,
}: {
  width: number;
  height: number;
  fontScale: number;
  labels: string[];
}) {
  const availableWidth = Math.max(0, width - spacingTokens.xl * 2);
  const count = labels.length;
  const slotWidth =
    (availableWidth - Math.max(0, count - 1) * spacingTokens.md) /
    Math.max(1, count);
  const fitsLabel = (label: string, slot: number) =>
    // CJK glyphs generally need a full em; Latin labels average half an em.
    Array.from(label).reduce(
      (total, glyph) => total + (glyph.codePointAt(0)! > 255 ? 16 : 8),
      0,
    ) *
      fontScale <=
    slot - spacingTokens.lg * 2;
  const arc =
    count >= 2 &&
    count <= 4 &&
    height >= 640 &&
    fontScale <= 1.2 &&
    slotWidth >= 96 &&
    labels.every((label) => fitsLabel(label, slotWidth));
  const columns =
    !arc &&
    count > 1 &&
    fontScale <= 1.3 &&
    availableWidth >= 336 &&
    labels.every((label) =>
      fitsLabel(label, availableWidth / 2 - spacingTokens.sm),
    )
      ? 2
      : 1;
  return {
    // Reserve readable title/actions first; the book yields to short viewports
    // and Dynamic Type, and the body can scroll rather than clipping controls.
    bookWidth: Math.max(
      88,
      Math.min(
        220,
        availableWidth * 0.52,
        height * (fontScale > 1.2 ? 0.18 : 0.25),
      ),
    ),
    arc,
    columns,
    modeOffsets: labels.map((_, index) => {
      if (!arc || count <= 2) return 0;
      const position = (index / (count - 1)) * 2 - 1;
      return spacingTokens.lg * position * position;
    }),
  };
}
