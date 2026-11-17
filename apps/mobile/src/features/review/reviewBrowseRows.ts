import type { ReviewWorkspaceUnit } from "@lumoralingo/api";

export const reviewBookRowId = (sourceId: string) => `book:${sourceId}`;

export type ReviewBrowseRow =
  | {
      kind: "book";
      id: string;
      unit: ReviewWorkspaceUnit;
      entryCount: number;
      expanded: boolean;
    }
  | {
      kind: "unit";
      id: string;
      unit: ReviewWorkspaceUnit;
      grouped: boolean;
      lastInBook: boolean;
    };

/** Keep chapter cells virtualized, even when a book has many loaded pages. */
export function reviewBrowseRows(
  units: ReviewWorkspaceUnit[],
  category: "reading" | "podcast",
  expanded: string[],
): ReviewBrowseRow[] {
  if (category === "podcast") {
    return units.map((unit) => ({
      kind: "unit",
      id: unit.id,
      unit,
      grouped: false,
      lastInBook: true,
    }));
  }
  const books = new Map<string, ReviewWorkspaceUnit[]>();
  for (const unit of units) {
    const chapters = books.get(unit.source_id);
    if (chapters) chapters.push(unit);
    else books.set(unit.source_id, [unit]);
  }
  const open = new Set(expanded);
  const rows: ReviewBrowseRow[] = [];
  for (const [sourceId, chapters] of books) {
    const id = reviewBookRowId(sourceId);
    rows.push({
      kind: "book",
      id,
      unit: chapters[0],
      entryCount: chapters.reduce((sum, unit) => sum + unit.entry_count, 0),
      expanded: open.has(id),
    });
    if (!open.has(id)) continue;
    chapters.forEach((unit, index) => {
      rows.push({
        kind: "unit",
        id: unit.id,
        unit,
        grouped: true,
        lastInBook: index === chapters.length - 1,
      });
    });
  }
  return rows;
}
