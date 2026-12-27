import type {
  ReviewCategory,
  ReviewWorkspaceScope,
  ReviewWorkspaceTask,
  ReviewWorkspaceEntry,
} from "@noquitlingo/api";
import { canonicalizeLexicalText } from "./lexicalIdentity";

/** Mastery is lexical and account-wide, unlike an individual review cycle. */
export function reviewLexicalTerm(entry: ReviewWorkspaceEntry): string {
  if (
    entry.task.kind !== "reading_target" ||
    entry.material_status === "unresolved" ||
    (entry.kind !== "word" && entry.kind !== "phrase")
  )
    return "";
  return canonicalizeLexicalText(entry.text);
}

export function filterReviewChapterEntries(
  entries: readonly ReviewWorkspaceEntry[],
  currentTask: ReviewWorkspaceTask,
): ReviewWorkspaceEntry[] {
  return entries.filter((entry) => entry.task.unit_id === currentTask.unit_id);
}

export interface ReviewBrowseLocation {
  category: ReviewCategory;
  source?: string;
  initial?: string;
  query: string;
  density: "context" | "compact";
  view: "chapters" | "book";
}
type Params = URLSearchParams | Record<string, unknown>;
const value = (params: Params, key: string): string => {
  const result =
    params instanceof URLSearchParams ? params.get(key) : params[key];
  return typeof result === "string" ? result : "";
};
export function parseReviewBrowseLocation(
  params: Params,
): ReviewBrowseLocation {
  const category =
    value(params, "category") === "podcast" ||
    value(params, "tab") === "podcast"
      ? "podcast"
      : "reading";
  const source = value(params, "source").slice(0, 256) || undefined;
  const initial = value(params, "initial");
  return {
    category,
    source,
    ...(!source && /^[A-Z#]$/.test(initial) ? { initial } : {}),
    query: value(params, "query").slice(0, 200),
    density: value(params, "density") === "compact" ? "compact" : "context",
    view: value(params, "view") === "book" ? "book" : "chapters",
  };
}
export function reviewBrowseHref(location: ReviewBrowseLocation) {
  const params = new URLSearchParams({ category: location.category });
  if (location.source) params.set("source", location.source);
  else if (location.initial) params.set("initial", location.initial);
  if (location.query) params.set("query", location.query);
  if (location.density !== "context") params.set("density", location.density);
  if (location.view !== "chapters") params.set("view", location.view);
  return `/review?${params}`;
}
export function reviewPodcastParams(
  episodeId: number,
  options: {
    clipId?: number;
    query?: string;
    scope?: ReviewWorkspaceScope;
    returnTo?: string;
  } = {},
): Record<string, string> {
  return {
    episode: String(episodeId),
    ...(options.clipId ? { clip: String(options.clipId) } : {}),
    ...(options.query ? { query: options.query } : {}),
    ...(options.returnTo ? { returnTo: options.returnTo } : {}),
    ...(options.scope
      ? {
          review_scope: "selection",
          ...(options.scope.source_id
            ? { review_source: options.scope.source_id }
            : {}),
        }
      : {}),
  };
}
export function parseReviewPodcastLocation(params: Params) {
  const episodeId = Number(value(params, "episode"));
  const clipId = Number(value(params, "clip"));
  const query = value(params, "query").slice(0, 200) || undefined;
  const returnTo = value(params, "returnTo");
  return {
    episodeId,
    invalid:
      !Number.isSafeInteger(episodeId) ||
      episodeId < 1 ||
      Boolean(
        value(params, "clip") && (!Number.isSafeInteger(clipId) || clipId < 1),
      ),
    initialClipId:
      Number.isSafeInteger(clipId) && clipId > 0 ? clipId : undefined,
    query,
    scope:
      value(params, "review_scope") === "selection"
        ? {
            category: "podcast" as const,
            source_id:
              value(params, "review_source").slice(0, 256) || undefined,
            query,
          }
        : undefined,
    returnTo:
      /^\/review(?:\?|$)/.test(returnTo) && returnTo.length <= 1600
        ? returnTo
        : "/review?category=podcast",
  };
}
export function reviewChapterParams(
  scope: ReviewWorkspaceScope,
  unitId: string,
  task?: ReviewWorkspaceTask,
  entryId?: string,
  returnTo?: string,
): Record<string, string> {
  return {
    source_id: unitId,
    review_workspace: "1",
    ...(scope.source_id ? { review_source: scope.source_id } : {}),
    ...(scope.unit_id ? { review_unit: scope.unit_id } : {}),
    ...(scope.query ? { review_query: scope.query } : {}),
    ...(task ? { review_task: task.key } : {}),
    ...(entryId ? { review_entry: entryId } : {}),
    ...(returnTo ? { review_return: returnTo } : {}),
  };
}
export function parseReviewChapterLocation(params: Params) {
  if (value(params, "review_workspace") !== "1") return null;
  const taskKey = value(params, "review_task");
  const entryId = value(params, "review_entry");
  const returnTo = value(params, "review_return");
  return {
    scope: {
      category: "reading" as const,
      source_id: value(params, "review_source").slice(0, 256) || undefined,
      unit_id: value(params, "review_unit").slice(0, 512) || undefined,
      query: value(params, "review_query").slice(0, 200) || undefined,
    },
    unitId: value(params, "source_id") || value(params, "id"),
    taskKey: taskKey.slice(0, 256) || undefined,
    entryId: entryId.slice(0, 513) || undefined,
    invalid:
      Boolean(!value(params, "source_id") && !value(params, "id")) ||
      Boolean(
        taskKey &&
        !/^reading_target:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
          taskKey,
        ),
      ) ||
      entryId.length > 512,
    returnTo:
      /^\/review(?:\?|$)/.test(returnTo) && returnTo.length <= 1600
        ? returnTo
        : "/review?category=reading",
  };
}
