import type { ReviewWorkspaceUnit } from "@lumoralingo/api";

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
  for (const [sourceId, group] of bySource) {
    const id = reviewSourceRowId(sourceId);
    rows.push({
      kind: "source",
      id,
      unit: group[0],
      entryCount: group.reduce((sum, unit) => sum + unit.entry_count, 0),
      expanded: open.has(id),
    });
    if (!open.has(id)) continue;
    group.forEach((unit, index) => {
      rows.push({
        kind: "unit",
        id: unit.id,
        unit,
        lastInSource: index === group.length - 1,
      });
    });
  }
  return rows;
}
