import {
  runWithRequestDeadline,
  type components,
  type ContentProgressRequest,
} from "@noquitlingo/api";
import { CacheReadError, cacheReadErrorForStatus } from "../clientCache/errors";
import type { ReadingCore } from "../clientCache/resources/readingCore";
import type { NavigationRequest } from "../clientCache/resources/navigation";

export type ReadingState = components["schemas"]["ReadingStateResponse"];
export interface ReadingStateOptions {
  sourceId: string;
  includeCollocationBootstrap?: boolean;
  collocationAnchorIndex?: number;
}
function invalid(): never {
  throw new CacheReadError("invalid-response");
}
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
const string = (value: unknown): string =>
  typeof value === "string" ? value : invalid();
const integer = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : invalid();
const boolean = (value: unknown): boolean =>
  typeof value === "boolean" ? value : invalid();
const array = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : invalid();

function collocations(
  value: unknown,
): NonNullable<ReadingState["collocation_bootstrap"]> {
  const raw = object(value);
  const anchorSource = raw.anchor_source;
  if (
    anchorSource !== "client_hint" &&
    anchorSource !== "server_resume" &&
    anchorSource !== "start"
  )
    invalid();
  const result: NonNullable<ReadingState["collocation_bootstrap"]> = {
    anchor_source: anchorSource,
    anchor_index: integer(raw.anchor_index),
    start_index: integer(raw.start_index),
    end_index: integer(raw.end_index),
    requested_sentence_count: integer(raw.requested_sentence_count),
    cache_hit_count: integer(raw.cache_hit_count),
    cache_miss_count: integer(raw.cache_miss_count),
    entries: array(raw.entries).map((value) => {
      const item = object(value);
      return {
        sentence_index: integer(item.sentence_index),
        collocations: array(item.collocations).map((value) => {
          const row = object(value);
          const start = integer(row.start_word_idx),
            end = integer(row.end_word_idx);
          const difficulty = row.difficulty ?? 2;
          if (
            end < start ||
            (difficulty !== 1 && difficulty !== 2 && difficulty !== 3)
          )
            invalid();
          const projected: components["schemas"]["CollocationBootstrapCollocation"] =
            {
              text: string(row.text),
              start_word_idx: start,
              end_word_idx: end,
              difficulty,
            };
          if (row.reasoning != null)
            projected.reasoning = string(row.reasoning);
          if (row.key_word != null) projected.key_word = string(row.key_word);
          if (row.confidence != null) {
            if (
              typeof row.confidence !== "number" ||
              !Number.isFinite(row.confidence) ||
              row.confidence < 0 ||
              row.confidence > 1
            )
              invalid();
            projected.confidence = row.confidence;
          }
          return projected;
        }),
      };
    }),
  };
  if (result.end_index < result.start_index) invalid();
  return result;
}

/** Live state only: no cache resource/TTL and no permission to persist progress. */
export function projectReadingState(
  input: unknown,
  sourceId: string,
): ReadingState {
  const raw = object(input);
  if (raw.requested_source_id !== sourceId) invalid();
  const type = raw.source_type;
  const id = string(raw.id),
    revision = string(raw.core_revision);
  if (
    (type !== "epub" && type !== "plain_text") ||
    !id.startsWith(`${type}:`) ||
    !sourceId.startsWith(`${type}:`) ||
    !/^[a-f0-9]{64}$/.test(revision)
  )
    invalid();
  const boot = object(raw.reader_bootstrap),
    versions = object(boot.revisions),
    navigation = object(boot.navigation),
    lookup = object(boot.lookup);
  if (boot.schema_version !== 1 || versions.core !== revision) invalid();
  const neighbor = (value: unknown) => {
    if (value === null) return null;
    const row = object(value);
    return { source_id: string(row.source_id), title: string(row.title) };
  };
  const metadata = object(raw.metadata);
  const highlights = array(raw.study_highlights).map(string);
  const projected: ReadingState = {
    requested_source_id: sourceId,
    id,
    source_type: type,
    core_revision: revision,
    study_highlights: highlights,
    unclear_sentences: array(raw.unclear_sentences).map((value) => {
      const row = object(value);
      return {
        sentence_index: integer(row.sentence_index),
        max_simplify_stage: integer(row.max_simplify_stage),
        ...(row.unclear_choice != null
          ? { unclear_choice: string(row.unclear_choice) }
          : {}),
      };
    }),
    metadata: {},
    reader_bootstrap: {
      schema_version: 1,
      navigation: {
        previous: neighbor(navigation.previous ?? null),
        next: neighbor(navigation.next ?? null),
      },
      lookup: { count: integer(lookup.count), capped: boolean(lookup.capped) },
      revisions: { core: revision, study: string(versions.study) },
    },
  };
  if (raw.lookup_highlight_indices != null) {
    let previous = -1;
    projected.lookup_highlight_indices = array(
      raw.lookup_highlight_indices,
    ).map((value) => {
      const index = integer(value);
      if (index <= previous || index >= highlights.length) invalid();
      previous = index;
      return index;
    });
  }
  if (metadata.resume_anchor != null) {
    const anchor = object(metadata.resume_anchor);
    if (anchor.kind !== "sentence" && anchor.kind !== "page") invalid();
    projected.metadata.resume_anchor = {
      kind: anchor.kind,
      index: integer(anchor.index),
    };
  }
  for (const key of [
    "resume_progress_current",
    "resume_progress_total",
  ] as const)
    if (metadata[key] != null) projected.metadata[key] = integer(metadata[key]);
  if (raw.collocation_bootstrap != null)
    projected.collocation_bootstrap = collocations(raw.collocation_bootstrap);
  return projected;
}

export async function readReadingState(
  request: (
    path: string,
    init: Parameters<NavigationRequest>[1] & { cache: "no-store" },
  ) => Promise<Response>,
  options: ReadingStateOptions,
  signal: AbortSignal,
): Promise<ReadingState> {
  const params = new URLSearchParams({ source_id: options.sourceId });
  if (options.includeCollocationBootstrap) {
    params.set("include_collocation_bootstrap", "true");
    if (options.collocationAnchorIndex != null)
      params.set(
        "collocation_anchor_index",
        String(integer(options.collocationAnchorIndex)),
      );
  }
  try {
    return await runWithRequestDeadline(
      async (activeSignal) => {
        const response = await request(`/api/content/reading/state?${params}`, {
          signal: activeSignal,
          headers: {},
          cache: "no-store",
        });
        if (!response.ok) throw cacheReadErrorForStatus(response.status);
        const result = projectReadingState(
          await response.json(),
          options.sourceId,
        );
        if (activeSignal.aborted) throw new CacheReadError("obsolete");
        return result;
      },
      15_000,
      signal,
    );
  } catch (error) {
    if (signal.aborted) throw new CacheReadError("obsolete");
    if (error instanceof CacheReadError) throw error;
    const status = (error as { status?: unknown } | null)?.status;
    throw typeof status === "number"
      ? cacheReadErrorForStatus(status)
      : new CacheReadError("unavailable");
  }
}

export function readingStateMatchesCore(
  core: ReadingCore,
  state: ReadingState,
): boolean {
  return (
    core.requested_source_id === state.requested_source_id &&
    core.id === state.id &&
    core.source_type === state.source_type &&
    core.core_revision === state.core_revision
  );
}

/** Call only after the independent live state resolves. Pending local progress
 * wins over the server cursor only for that exact canonical source. Legacy
 * pending coordinates must pass through the existing server migration owner. */
export function combineReadingCoreState(
  core: ReadingCore,
  state: ReadingState,
  pendingProgress: ContentProgressRequest | null = null,
) {
  if (!readingStateMatchesCore(core, state)) invalid();
  if (
    pendingProgress &&
    (pendingProgress.source_id !== core.id ||
      pendingProgress.source_type !== core.source_type)
  )
    invalid();
  const pendingAnchor = pendingProgress?.anchor;
  if (pendingAnchor) {
    if (pendingAnchor.kind !== "sentence" && pendingAnchor.kind !== "page")
      invalid();
    integer(pendingAnchor.index);
  }
  const metadata: Record<string, unknown> & ReadingState["metadata"] = {
    ...core.metadata,
    ...state.metadata,
    ...(pendingAnchor ? { resume_anchor: pendingAnchor } : {}),
  };
  return {
    ...core,
    study_highlights: state.study_highlights,
    lookupTerms: state.lookup_highlight_indices?.map(
      (index) => state.study_highlights[index]!,
    ),
    unclear_sentences: state.unclear_sentences,
    reader_bootstrap: state.reader_bootstrap,
    ...(state.collocation_bootstrap
      ? { collocation_bootstrap: state.collocation_bootstrap }
      : {}),
    metadata,
  };
}
