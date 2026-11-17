import { apiGet } from "../auth";
import type { components } from "../schema";

export type ReviewWorkspaceEntry =
  components["schemas"]["ReviewWorkspaceEntry"];
export type ReviewWorkspaceTask = components["schemas"]["ReviewWorkspaceTask"];
export type ReviewWorkspaceContribution =
  components["schemas"]["ReviewWorkspaceContribution"];
export type ReviewWorkspaceSource =
  components["schemas"]["ReviewWorkspaceSource"];
export type ReviewWorkspaceUnit = components["schemas"]["ReviewWorkspaceUnit"];
export type ReviewWorkspaceBook = components["schemas"]["ReviewWorkspaceBook"];
export type ReviewCategory = "reading" | "podcast";
export interface ReviewWorkspaceScope {
  category: ReviewCategory;
  source_id?: string;
  unit_id?: string;
  query?: string;
  source_query?: string;
  initial?: string;
}
export interface ReviewWorkspaceRows {
  sources: ReviewWorkspaceSource;
  books: ReviewWorkspaceBook;
  units: ReviewWorkspaceUnit;
  entries: ReviewWorkspaceEntry;
  tasks: ReviewWorkspaceTask;
}
export type ReviewWorkspaceView = keyof ReviewWorkspaceRows;
export interface ReviewWorkspacePage<T> {
  items: T[];
  total_count: number;
  entry_count: number;
  eligible_task_count: number;
  next_cursor?: string | null;
  version: string;
  complete?: boolean;
  initials?: Record<string, number>;
  contributions?: ReviewWorkspaceContribution[];
}
export function reviewWorkspacePath(
  view: ReviewWorkspaceView,
  scope: ReviewWorkspaceScope,
  cursor?: string | null,
  limit = 24,
  probeTaskKeys: readonly string[] = [],
) {
  const params = new URLSearchParams({
    category: scope.category,
    limit: String(limit),
  });
  for (const [key, value] of Object.entries(scope)) {
    if (
      value &&
      !(view === "sources" && ["query", "source_id", "unit_id"].includes(key))
    )
      params.set(key, value);
  }
  if (cursor) params.set("cursor", cursor);
  for (const key of probeTaskKeys) params.append("probe_task_keys", key);
  return `/api/review-workspace/${view}?${params}`;
}
export const reviewWorkspaceApi = {
  page<V extends ReviewWorkspaceView>(
    view: V,
    scope: ReviewWorkspaceScope,
    cursor?: string | null,
    limit = 24,
    options?: RequestInit,
  ): Promise<ReviewWorkspacePage<ReviewWorkspaceRows[V]>> {
    return apiGet(reviewWorkspacePath(view, scope, cursor, limit), options);
  },
};
