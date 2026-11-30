import type {
  ReviewWorkspaceBook,
  ReviewWorkspaceUnit,
} from "@lumoralingo/api";

// Keep the header IDs stored in existing Reading checkpoints.
export const reviewSourceRowId = (sourceId: string) =>
  sourceId.startsWith("podcast:") ? sourceId : `book:${sourceId}`;

export type ReviewBrowseRow =
  | {
      kind: "source";
      id: string;
      unit: ReviewWorkspaceUnit;
      entryCount: number;
      expanded: boolean;
    }
  | {
      kind: "unit";
      id: string;
      unit: ReviewWorkspaceUnit;
      lastInSource: boolean;
    };

function appendSource(
  rows: ReviewBrowseRow[],
  units: ReviewWorkspaceUnit[],
  open: Set<string>,
  limit: number,
) {
  if (units.length === 0) return;
  const id = reviewSourceRowId(units[0].source_id);
  rows.push({
    kind: "source",
    id,
    unit: units[0],
    entryCount: units.reduce((sum, unit) => sum + unit.entry_count, 0),
    expanded: open.has(id),
  });
  if (!open.has(id)) return;
  for (let i = 0; i < units.length && rows.length < limit; i++) {
    const unit = units[i];
    rows.push({
      kind: "unit",
      id: unit.id,
      unit,
      lastInSource: i === units.length - 1,
    });
  }
}

/** The same rows as browsing, without building or flattening offscreen chapters. */
export function reviewBookViewportRows(
  books: ReviewWorkspaceBook[],
  expanded: string[],
  limit: number,
) {
  const rows: ReviewBrowseRow[] = [];
  const open = new Set(expanded);
  for (const { units } of books) {
    if (rows.length >= limit) break;
    appendSource(rows, units, open, limit);
  }
  return rows;
}

/** Chapters and episodes stay individually virtualized within their source. */
export function reviewBrowseRows(
  units: ReviewWorkspaceUnit[],
  expanded: string[],
): ReviewBrowseRow[] {
  const bySource = new Map<string, ReviewWorkspaceUnit[]>();
  for (const unit of units) {
    const group = bySource.get(unit.source_id);
    if (group) group.push(unit);
    else bySource.set(unit.source_id, [unit]);
  }
  const open = new Set(expanded);
  const rows: ReviewBrowseRow[] = [];
  for (const group of bySource.values())
    appendSource(rows, group, open, Infinity);
  return rows;
}
