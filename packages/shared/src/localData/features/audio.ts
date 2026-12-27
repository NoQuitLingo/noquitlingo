import {
  audiobookApi,
  bindAudiobookContentReader,
  type AudiobookBook,
  type AudiobookChapter,
  type AudiobookTrackTranscript,
} from "@noquitlingo/api";
import type { ClientReadCache } from "../../clientCache/clientReadCache";
import { CacheReadError } from "../../clientCache/errors";
import { fetchConditionalCacheJson } from "../../clientCache/conditionalJson";
import {
  cacheSafeResourceUrl,
  type NavigationRequest,
} from "../../clientCache/resources/navigation";
import {
  playerCoreResource,
  type PlayerCoreOptions,
} from "../../clientCache/resources/playerCore";
import type { CacheReadResult, CacheResource } from "../../clientCache/types";
import {
  LocalDataError,
  type LocalResource,
  type LocalCursor,
} from "../contracts";
import { localInputDigest } from "../identity";
import {
  projectedRecord,
  readRecord,
  readRecords,
  recordObject,
} from "../records";
import { defineFeatureData } from "../registry";
import {
  getLocalDataRuntime,
  readLocalResource,
  type LocalDataRuntime,
} from "../runtime";

export const audioData = defineFeatureData({
  id: "audio-content",
  preparation: {
    mode: "coordinated",
    owner: "registerAudioContent",
    detail:
      "Prepare active book chapter metadata and retained transcript text; audio acquisition stays with download owners.",
  },
  resources: [
    {
      id: "books-chapters",
      policy: "synced-records",
      owner: "audiobook-catalog",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "completed-transcripts",
      policy: "versioned-content",
      owner: "client-content",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "audio-files",
      policy: "versioned-content",
      owner: "audio-downloads",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
  ],
  commands: [
    { id: "resume", mode: "delegated", owner: "audiobook-progress" },
    { id: "download", mode: "delegated", owner: "audio-downloads" },
    {
      id: "transcribe",
      mode: "online",
      owner: "transcription",
      reason:
        "New transcription requires an available engine and owned source bytes.",
    },
  ],
});
const invalid = (): never => {
  throw new LocalDataError("invalid-data");
};
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : invalid();
const str = (v: unknown, max = 4000): string =>
  typeof v === "string" && v.length <= max ? v : invalid();
const num = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : invalid();
const int = (v: unknown): number =>
  Number.isSafeInteger(num(v)) ? Number(v) : invalid();
const rev = (v: unknown): string | null =>
  v == null ? null : /^[a-f0-9]{64}$/.test(str(v, 64)) ? String(v) : invalid();

export function projectAudiobookBook(
  value: unknown,
  id: string,
): AudiobookBook {
  const row = obj(value);
  if (
    row.id !== id ||
    !Array.isArray(row.chapters) ||
    row.chapters.length > 10000
  )
    invalid();
  const result: AudiobookBook = {
    id,
    title: str(row.title, 300),
    chapters: (row.chapters as unknown[]).map((value): AudiobookChapter => {
      const c = obj(value),
        status = String(c.transcript_status);
      if (
        !["available", "removed"].includes(String(c.availability)) ||
        ![
          "missing",
          "preparing",
          "queued",
          "generating",
          "ready",
          "failed",
        ].includes(status)
      )
        invalid();
      const start =
          c.start_time_seconds == null ? 0 : num(c.start_time_seconds),
        end = c.end_time_seconds == null ? null : num(c.end_time_seconds);
      if (end != null && end <= start) invalid();
      return {
        track_id: str(c.track_id, 80),
        track_index: int(c.track_index),
        display_order: int(c.display_order),
        title: str(c.title, 300),
        duration_seconds:
          c.duration_seconds == null ? null : num(c.duration_seconds),
        start_time_seconds: start,
        end_time_seconds: end,
        file_size_bytes:
          c.file_size_bytes == null ? null : int(c.file_size_bytes),
        mime_type: c.mime_type == null ? null : str(c.mime_type, 120),
        availability: c.availability as AudiobookChapter["availability"],
        transcript_status: status as AudiobookChapter["transcript_status"],
        media_revision: rev(c.media_revision),
      };
    }),
  };
  if (
    new Set(result.chapters.map((c) => c.track_id)).size !==
      result.chapters.length ||
    new Set(result.chapters.map((c) => c.track_index)).size !==
      result.chapters.length
  )
    invalid();
  for (const key of [
    "author",
    "publisher",
    "description",
    "language",
    "canonical_id",
    "provenance_label",
    "transcript_status",
  ] as const)
    if (row[key] != null) result[key] = str(row[key]);
  for (const key of ["has_subtitles", "managed", "subscribed"] as const)
    if (row[key] != null) {
      if (typeof row[key] !== "boolean") invalid();
      result[key] = row[key] as boolean;
    }
  if (row.source_kind != null) {
    if (!["operator", "managed", "rss"].includes(String(row.source_kind)))
      invalid();
    result.source_kind = row.source_kind as AudiobookBook["source_kind"];
  }
  if (row.feed_id != null) result.feed_id = int(row.feed_id);
  result.track_count = result.chapters.length;
  result.cover_image_url = cacheSafeResourceUrl(row.cover_image_url) ?? null;
  return result;
}

export function audiobookBookResource(
  id: string,
): LocalResource<AudiobookBook> {
  if (!id || id.length > 160) invalid();
  const key = `audio-book:${localInputDigest(id)}`;
  return {
    feature: "audio-content",
    id: key,
    collections: ["library-items", "library-units"],
    async read(context) {
      const root = await readRecord(context, "library-items", key);
      if (!root) return { complete: false };
      const value = root.value as unknown as {
        book: Omit<AudiobookBook, "chapters">;
        pages: string[];
      };
      if (!Array.isArray(value.pages) || value.pages.length > 100)
        return { complete: false };
      // At most 100 immutable pages fit in one bounded native query. SQL order
      // is not chapter order; reconstruct using the published page sequence.
      const pages = new Map(
        (await readRecords(context, "library-units", value.pages)).map(
          (page) => [page.id, page],
        ),
      );
      const chapters: AudiobookChapter[] = [];
      for (const pageId of value.pages) {
        const page = pages.get(pageId);
        const pageChapters = recordObject(page)?.chapters;
        if (
          !page ||
          page.revision !== root.revision ||
          !Array.isArray(pageChapters)
        )
          return { complete: false };
        chapters.push(...(pageChapters as AudiobookChapter[]));
      }
      return {
        data: projectAudiobookBook({ ...value.book, chapters }, id),
        complete: true,
      };
    },
    async synchronize(context) {
      const book = projectAudiobookBook(
        await audiobookApi.fetchBookDetails(id, { signal: context.signal }),
        id,
      );
      const { chapters, ...metadata } = book,
        revision = localInputDigest(book),
        pages: string[] = [];
      for (let offset = 0; offset < chapters.length; offset += 100) {
        const pageId = `${key}:${revision}:${offset}`;
        await context.commit({
          origin: "remote",
          upserts: [
            projectedRecord(
              "library-units",
              pageId,
              { chapters: chapters.slice(offset, offset + 100) },
              { parent: key, revision },
            ),
          ],
        });
        pages.push(pageId);
      }
      await context.commit({
        origin: "remote",
        upserts: [
          projectedRecord(
            "library-items",
            key,
            { book: metadata, pages },
            { parent: "audio-books", revision, search: book.title },
          ),
        ],
      });
      // Old immutable chapter pages are reusable artifacts, not pending writes.
      let after: LocalCursor | undefined;
      do {
        const old = await context.query({
          collection: "library-units",
          parent: key,
          after,
          limit: 200,
        });
        const obsolete = old.records
          .filter((row) => row.revision !== revision)
          .map((row) => ({ collection: "library-units" as const, id: row.id }));
        if (obsolete.length)
          await context.commit({ origin: "remote", removals: obsolete });
        after = old.next ?? undefined;
      } while (after);
    },
  };
}

export function audiobookTranscriptResource(
  request: NavigationRequest,
  book: string,
  track: string,
): CacheResource<AudiobookTrackTranscript> {
  if (!book || book.length > 160 || !track || track.length > 80) invalid();
  const project = (value: unknown): AudiobookTrackTranscript => {
    const row = obj(value);
    if (
      row.track_id !== track ||
      !["missing", "queued", "generating", "ready", "failed"].includes(
        String(row.status),
      ) ||
      !Array.isArray(row.segments)
    )
      invalid();
    const source = rev(row.source_revision),
      revision = rev(row.transcript_revision);
    if (row.status === "ready" && (!source || !revision)) invalid();
    return {
      track_id: track,
      content_language:
        typeof row.content_language === "string" ? row.content_language : "und",
      audio_language:
        typeof row.audio_language === "string" ? row.audio_language : "und",
      source_revision: source,
      transcript_revision: revision,
      status: row.status as AudiobookTrackTranscript["status"],
      job: null,
      segments: (row.segments as unknown[]).map((value) => {
        const segment = obj(value),
          start = num(segment.start_time),
          end = num(segment.end_time);
        if (end <= start) invalid();
        return {
          start_time: start,
          end_time: end,
          text: str(segment.text, 20000),
        };
      }),
    };
  };
  return {
    domain: "player-core",
    representation: "audiobook-transcript-v1",
    id: `${book}/${track}`,
    validate: (value): value is AudiobookTrackTranscript => {
      try {
        return JSON.stringify(project(value)) === JSON.stringify(value);
      } catch {
        return false;
      }
    },
    fetch: ({ signal, validators }) =>
      fetchConditionalCacheJson({
        signal,
        validators,
        project,
        maxResponseBytes: 8 * 1024 * 1024,
        content: {
          key: `audiobook-transcript/${encodeURIComponent(`${book}/${track}`)}/v1`,
          revisionOf: (value) =>
            `${value.source_revision}:${value.transcript_revision}`,
        },
        request: (init) =>
          request(
            `/api/content/audiobook/books/${encodeURIComponent(book)}/chapters/${encodeURIComponent(track)}/transcription?retained_result=true`,
            init,
          ),
      }),
  };
}

type AudioRequest = (path: string, init: RequestInit) => Promise<Response>;

async function podcastTranscriptMissing(
  request: AudioRequest,
  contentId: string,
  signal: AbortSignal,
) {
  const status = await fetchConditionalCacheJson({
    signal,
    validators: {},
    maxResponseBytes: 64 * 1024,
    request: ({ signal }) =>
      request("/api/podcast/transcription-jobs/batch", {
        method: "POST",
        cache: "no-store",
        signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ episode_ids: [Number(contentId)] }),
      }),
    project: (value) => {
      const transcript = obj(obj(obj(value).transcripts)[contentId]);
      if (
        typeof transcript.available !== "boolean" ||
        !/^(missing|legacy|[a-f0-9]{64})$/.test(str(transcript.revision, 64)) ||
        transcript.available !== (transcript.revision !== "missing")
      )
        invalid();
      return transcript.revision === "missing";
    },
  });
  if (status.status !== "modified")
    throw new CacheReadError("invalid-response");
  return status.data;
}

function activeAudioTarget(options: PlayerCoreOptions) {
  return {
    sourceType: options.sourceType,
    contentId: options.contentId,
    trackIndex: options.trackIndex ?? 0,
  };
}

type AudioPreparationFence = {
  admission: ReturnType<ClientReadCache["getAdmission"]>;
  denied: boolean;
  foregroundRetry?: {
    target: ReturnType<typeof activeAudioTarget>;
    settled: Promise<void>;
    consumed: boolean;
  };
  checkPublication?: boolean;
};
const audioPreparationFences = new WeakMap<
  ClientReadCache,
  AudioPreparationFence
>();
function audioPreparationFence(cache: ClientReadCache) {
  const admission = cache.getAdmission();
  let fence = audioPreparationFences.get(cache);
  if (!fence || fence.admission !== admission) {
    fence = { admission, denied: false };
    audioPreparationFences.set(cache, fence);
  }
  return fence;
}

/** The foreground owns this Retry's acquisition. Preparation consumes its saved
 * result for the exact target, including a failure, instead of acquiring again. */
export async function retryActiveAudioPreparation<T>(
  cache: ClientReadCache,
  options: PlayerCoreOptions,
  refresh: () => T,
): Promise<Awaited<T>> {
  let settle!: () => void;
  const fence: AudioPreparationFence = {
    admission: cache.getAdmission(),
    denied: false,
    foregroundRetry: {
      target: activeAudioTarget(options),
      settled: new Promise<void>((resolve) => {
        settle = resolve;
      }),
      consumed: false,
    },
  };
  audioPreparationFences.set(cache, fence);
  try {
    return await refresh();
  } finally {
    settle();
    if (
      cache.getAdmission() === fence.admission &&
      audioPreparationFences.get(cache) === fence &&
      !fence.denied
    )
      getLocalDataRuntime(cache)?.wakeRecipe("audio:active");
  }
}

export async function rememberActiveAudio(
  cache: ClientReadCache,
  options: PlayerCoreOptions,
) {
  const runtime = getLocalDataRuntime(cache);
  let fence = audioPreparationFence(cache);
  const admission = fence.admission;
  if (!runtime || !admission.scope || fence.denied) return;
  const target = activeAudioTarget(options);
  if (
    fence.foregroundRetry &&
    localInputDigest(fence.foregroundRetry.target) !== localInputDigest(target)
  ) {
    // Navigation to another admitted player retires an older Retry's handoff.
    fence = { admission, denied: false };
    audioPreparationFences.set(cache, fence);
  }
  const context = await runtime.context();
  const current = () =>
    cache.getAdmission() === admission &&
    audioPreparationFences.get(cache) === fence &&
    !fence.denied;
  if (!current()) return;
  await context.commit({
    origin: "local",
    upserts: [projectedRecord("open-targets", "audio:active", target)],
  });
  if (current()) runtime.wakeRecipe("audio:active");
}

export function registerAudioContent(
  runtime: LocalDataRuntime,
  cache: ClientReadCache,
  request: AudioRequest,
) {
  audioPreparationFence(cache);
  const unsubscribe = cache.subscribe((change) => {
    if (
      change.kind === "denied" &&
      change.scope === cache.getScope() &&
      (!change.domains || change.domains.includes("player-core"))
    )
      audioPreparationFence(cache).denied = true;
    if (
      change.kind === "invalidate" &&
      change.scope === cache.getScope() &&
      change.mode === "refresh" &&
      change.domains?.includes("podcast-catalog")
    ) {
      // Feed/job owners signal publication through the catalog. Recheck its
      // lightweight state before acquiring a previously missing transcript.
      audioPreparationFence(cache).checkPublication = true;
      runtime.wakeRecipe("audio:active");
    }
  });
  const unbind = bindAudiobookContentReader({
    book: (id, options) =>
      readLocalResource(runtime, audiobookBookResource(id), options),
    transcript: async (book, track, options) =>
      (
        await cache.read(audiobookTranscriptResource(request, book, track), {
          signal: options.signal,
          force: options.refresh,
        })
      ).data,
  });
  const unregister = runtime.registerRecipe({
    id: "audio:active",
    feature: "audio-content",
    kind: "asset",
    async run(context) {
      const fence = audioPreparationFence(cache);
      if (fence.denied) return false;
      const check = () => {
        if (
          context.signal.aborted ||
          context.scope !== fence.admission.scope ||
          cache.getAdmission() !== fence.admission ||
          audioPreparationFences.get(cache) !== fence ||
          fence.denied
        )
          throw new CacheReadError("obsolete", "runtime-fence");
      };
      check();
      const retry = fence.foregroundRetry?.consumed
        ? undefined
        : fence.foregroundRetry;
      if (retry) {
        await retry.settled;
        check();
      }
      const active =
        retry?.target ??
        ((await readRecord(context, "open-targets", "audio:active"))
          ?.value as unknown as Omit<PlayerCoreOptions, "locale"> | undefined);
      check();
      if (!active) return false;
      if (retry) {
        await context.commit({
          origin: "local",
          upserts: [projectedRecord("open-targets", "audio:active", active)],
        });
        check();
        retry.consumed = true;
      }
      let resource: CacheResource<unknown>;
      if (
        active.sourceType === "audiobook" &&
        active.contentId.startsWith("rss-")
      ) {
        const book = await readLocalResource(
          runtime,
          audiobookBookResource(active.contentId),
        );
        const track = book.chapters.find(
          (c) =>
            c.track_index === active.trackIndex &&
            c.availability === "available",
        );
        if (!track) return false;
        resource = audiobookTranscriptResource(
          request,
          book.id,
          track.track_id,
        );
      } else
        resource = playerCoreResource(request, { ...active, locale: "en-US" });
      check();
      let restored: CacheReadResult<unknown> | undefined;
      try {
        restored = await cache.read(resource, {
          cacheOnly: true,
          signal: context.signal,
        });
      } catch (error) {
        if (!(error instanceof CacheReadError) || error.code !== "unavailable")
          throw error;
      }
      check();
      if (!restored?.retained || restored.stale) {
        const previous = await context.checkpoint("audio:active");
        check();
        const missing =
          previous?.snapshot === localInputDigest(active) &&
          (previous.cursor as { transcript?: unknown } | null)?.transcript ===
            "missing";
        // A fresh foreground read can resume preparation after publication.
        // Catalog publication checks metadata first; Retry already tried core.
        if (missing && (!restored || restored.stale)) {
          if (!retry) {
            if (!fence.checkPublication) return false;
            fence.checkPublication = false;
            let stillMissing: boolean;
            try {
              stillMissing = await podcastTranscriptMissing(
                request,
                active.contentId,
                context.signal,
              );
            } catch (error) {
              check();
              fence.checkPublication = true;
              throw error;
            }
            check();
            if (stillMissing) return false;
          }
        }
        try {
          if (!retry)
            await cache.prefetch(resource, { signal: context.signal });
          else if (!restored || restored.stale)
            throw new CacheReadError("unavailable");
        } catch (error) {
          if (
            active.sourceType !== "podcast" ||
            !(error instanceof CacheReadError) ||
            error.code !== "unavailable"
          )
            throw error;
          check();
          // A 400 or network failure alone is not evidence of missing subtitles.
          // Confirm the published state without storing live job data.
          const missing = await podcastTranscriptMissing(
            request,
            active.contentId,
            context.signal,
          );
          check();
          if (!missing) throw error;
          await context.commit({
            origin: "remote",
            checkpoint: {
              id: "audio:active",
              recipe: 1,
              snapshot: localInputDigest(active),
              cursor: { transcript: "missing" },
              coverage: "partial",
              synchronizedAt: Date.now(),
            },
          });
          return false;
        }
        check();
        restored = await cache.read(resource, {
          cacheOnly: true,
          signal: context.signal,
        });
        check();
      }
      await context.commit({
        origin: "remote",
        checkpoint: {
          id: "audio:active",
          recipe: 1,
          snapshot: localInputDigest(active),
          cursor: null,
          coverage: restored.retained ? "complete" : "partial",
          synchronizedAt: Date.now(),
        },
      });
      return false;
    },
  });
  return () => {
    unsubscribe();
    audioPreparationFences.delete(cache);
    unbind();
    unregister();
  };
}
