import type {
  ReviewWorkspaceBook,
  ReviewWorkspaceTask,
  ReviewWorkspaceUnit,
} from "@noquitlingo/api";

export function reviewBookFixture(
  units: ReviewWorkspaceUnit[],
): ReviewWorkspaceBook {
  const first = units[0];
  if (!first) throw new Error("A fixture book needs a chapter");
  return {
    id: first.source_id,
    material_status: "canonical",
    title: first.source_title,
    cover_url: first.cover_url,
    index_initial: "B",
    sort_key: first.source_title,
    unit_count: units.length,
    entry_count: units.reduce((sum, unit) => sum + unit.entry_count, 0),
    eligible_task_count: units.reduce(
      (sum, unit) => sum + unit.eligible_task_count,
      0,
    ),
    units,
  };
}

export const reviewWorkspaceTask: ReviewWorkspaceTask = {
  learning_language: "en",
  key: "reading_target:00000000-0000-4000-8000-000000000012",
  kind: "reading_target",
  item_id: "00000000-0000-4000-8000-000000000012",
  source_id: "book:1",
  unit_id: "epub:book:0",
  eligible: true,
  cycle: 0,
  due_at: null,
  queue_kind: null,
};

/** Small catalog fixture shared by the native browse and cover integration checks. */
export function reviewWorkspaceFixture(path: string, title = "Book one") {
  const url = new URL(path, "https://hub.test");
  const podcast = url.searchParams.get("category") === "podcast";
  const task: ReviewWorkspaceTask = podcast
    ? {
        ...reviewWorkspaceTask,
        key: "podcast_clip:12",
        kind: "podcast_clip",
        item_id: 12,
        source_id: "podcast:1",
        unit_id: "episode:81",
        queue_kind: "due",
      }
    : reviewWorkspaceTask;
  const source = (id: string, name: string) => ({
    id,
    title: name,
    cover_url: null,
    index_initial: "B",
    sort_key: name,
    unit_count: 1,
    entry_count: 2,
    eligible_task_count: 1,
  });
  let items: unknown[];
  if (url.pathname.endsWith("/sources")) {
    items = podcast
      ? [source("podcast:1", "Book podcast")]
      : [source("book:1", title), source("book:2", "Book two")];
  } else if (
    url.pathname.endsWith("/units") ||
    url.pathname.endsWith("/books")
  ) {
    const units: ReviewWorkspaceUnit[] = [
      {
        id: podcast ? "episode:81" : "epub:book:0",
        material_status: "canonical",
        source_id: task.source_id,
        source_title: podcast ? "Book podcast" : title,
        title: podcast ? "Episode one" : "Chapter one",
        source_type: podcast ? "podcast" : "epub",
        unit_index: 0,
        episode_id: podcast ? 81 : null,
        cover_url:
          "/api/content/asset?source_id=epub%3Abook%3A0&path=cover-thumb",
        revision: "revision",
        entry_count: 2,
        eligible_task_count: 1,
        preview: "A curious fox jumped.",
      },
    ];
    items = url.pathname.endsWith("/books")
      ? [reviewBookFixture(units)]
      : units;
  } else if (url.pathname.endsWith("/entries")) {
    items = [
      {
        id: "entry:1",
        task,
        kind: podcast ? "clip" : "word",
        text: "curious",
        context: "A curious fox jumped.",
        sentence_index: 2,
        revision: "revision",
      },
    ];
  } else if (url.pathname.endsWith("/tasks")) {
    items = [task];
  } else {
    throw new Error(`Unexpected fixture request: ${url.pathname}`);
  }
  return {
    items,
    total_count: items.length,
    entry_count: 2,
    eligible_task_count: 1,
    next_cursor: null,
    complete: true,
    version: `fixture:${title}`,
    initials: url.pathname.endsWith("/sources") ? { B: podcast ? 1 : 2 } : {},
  };
}

export const reviewWorkspaceReply = (path: string, title?: string) =>
  Response.json(reviewWorkspaceFixture(path, title), {
    headers: { "cache-control": "private, max-age=0" },
  });
