/** A target can wrap without its meaning changing the word's inline advance. */
export interface WordWiseRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WordWiseAnchor {
  id: string;
  term: string;
  rects: WordWiseRect[];
  preferredWidth?: number;
}

/**
 * Extension-style nearest-center slots below the text, never word-sized boxes.
 * Wrapped phrases use their last line. Adjacent hints ellipsize inside their
 * own slots; an explicitly expanded hint may use the whole row above neighbors.
 */
export function layoutWordWiseHints(
  anchors: WordWiseAnchor[],
  width: number,
  activeId: string | null = null,
  gap = 6,
) {
  const positioned = anchors.flatMap((anchor) => {
    const valid = anchor.rects.filter(
      (rect) =>
        [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) &&
        rect.width > 0 &&
        rect.height > 0,
    );
    if (!valid.length || width <= 0) return [];
    const bottom = Math.max(...valid.map((rect) => rect.y + rect.height));
    const lastLine = valid.filter(
      (rect) => Math.abs(rect.y + rect.height - bottom) <= 3,
    );
    const left = Math.max(0, Math.min(...lastLine.map((rect) => rect.x)));
    const right = Math.min(
      width,
      Math.max(...lastLine.map((rect) => rect.x + rect.width)),
    );
    if (right <= left) return [];
    return [
      {
        id: anchor.id,
        term: anchor.term,
        center: (left + right) / 2,
        top: bottom + 2,
        preferredWidth: anchor.preferredWidth ?? width,
      },
    ];
  });
  return positioned.map((item) => {
    const line = positioned
      .filter((other) => Math.abs(other.top - item.top) <= 3)
      .sort(
        (a, b) =>
          a.center - b.center || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
    const index = line.findIndex((other) => other.id === item.id);
    const active = item.id === activeId;
    const left =
      active || index === 0
        ? 0
        : (line[index - 1].center + item.center + gap) / 2;
    const right =
      active || index === line.length - 1
        ? width
        : (item.center + line[index + 1].center - gap) / 2;
    const labelWidth = Math.max(
      0,
      Math.min(active ? width : item.preferredWidth, right - left),
    );
    return {
      ...item,
      left: Math.max(
        left,
        Math.min(right - labelWidth, item.center - labelWidth / 2),
      ),
      width: labelWidth,
      active,
    };
  });
}
