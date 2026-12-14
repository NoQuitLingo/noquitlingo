import {
  DEFAULT_LEARNING_LANGUAGE,
  isLearningLanguage,
  type LearningLanguage,
} from "@lumoralingo/language-core";
import { authFetch, authService } from "../auth";

export interface HighlightEntries {
  words: string[];
  phrases: string[];
}

export interface HighlightStateResponse {
  schema_version: 3;
  learning_language: LearningLanguage;
  revision: string;
  generated_at: string;
  wordbook: HighlightEntries;
  unfamiliar: HighlightEntries;
  mastered: HighlightEntries;
}

export interface HighlightStateResult {
  notModified: boolean;
  etag: string | null;
  snapshot: HighlightStateResponse;
}

const isHighlightEntries = (value: unknown): value is HighlightEntries => {
  if (!value || typeof value !== "object") return false;
  const entries = value as Partial<HighlightEntries>;
  return (
    Array.isArray(entries.words) &&
    entries.words.every(
      (item) => typeof item === "string" && item.length > 0,
    ) &&
    Array.isArray(entries.phrases) &&
    entries.phrases.every((item) => typeof item === "string" && item.length > 0)
  );
};

export function parseHighlightStateResponse(
  value: unknown,
  expectedLanguage?: LearningLanguage,
): HighlightStateResponse {
  if (!value || typeof value !== "object") {
    throw new Error("Highlight state response is invalid.");
  }
  const snapshot = value as Partial<HighlightStateResponse>;
  if (
    snapshot.schema_version !== 3 ||
    !isLearningLanguage(snapshot.learning_language) ||
    (expectedLanguage !== undefined &&
      snapshot.learning_language !== expectedLanguage) ||
    typeof snapshot.revision !== "string" ||
    !/^v3:sha256:[0-9a-f]{64}$/.test(snapshot.revision) ||
    typeof snapshot.generated_at !== "string" ||
    !Number.isFinite(Date.parse(snapshot.generated_at)) ||
    !isHighlightEntries(snapshot.wordbook) ||
    !isHighlightEntries(snapshot.unfamiliar) ||
    !isHighlightEntries(snapshot.mastered)
  ) {
    throw new Error("Highlight state schema version is unsupported.");
  }
  return snapshot as HighlightStateResponse;
}

let localHighlights:
  ((language: LearningLanguage) => Promise<HighlightStateResult>) | undefined;
export function bindLocalHighlights(
  reader: NonNullable<typeof localHighlights>,
) {
  localHighlights = reader;
  return () => {
    if (localHighlights === reader) localHighlights = undefined;
  };
}

// Only a full remote representation from this runtime can authorize a 304.
// The durable owner may overlay edits; its local revision is never an HTTP ETag.
const remoteOwners = new WeakMap<HighlightStateResponse, () => boolean>();
const remoteTag = (snapshot: HighlightStateResponse) =>
  `W/"highlight-state-v3-${snapshot.revision.slice("v3:sha256:".length)}"`;

function cachedTag(
  cached: HighlightStateResult | undefined,
  language: LearningLanguage,
) {
  if (
    !cached?.snapshot ||
    !cached.etag ||
    !remoteOwners.get(cached.snapshot)?.()
  )
    return null;
  try {
    const snapshot = parseHighlightStateResponse(cached.snapshot, language);
    return cached.etag === remoteTag(snapshot) ? cached.etag : null;
  } catch {
    // A caller may have evicted part of a mutable snapshot. Recover by GET.
    return null;
  }
}

export const highlightStateApi = {
  async get(
    learningLanguage: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
    cached?: HighlightStateResult,
  ): Promise<HighlightStateResult> {
    if (!isLearningLanguage(learningLanguage))
      throw new Error("Unsupported learning language.");
    if (localHighlights) return localHighlights(learningLanguage);
    return highlightStateApi.fetchRemote(learningLanguage, undefined, cached);
  },
  async fetchRemote(
    learningLanguage: LearningLanguage,
    signal?: AbortSignal,
    cached?: HighlightStateResult,
  ): Promise<HighlightStateResult> {
    if (!isLearningLanguage(learningLanguage))
      throw new Error("Unsupported learning language.");
    const current = authService.captureRuntimeGuard();
    const url = `/api/learning/highlight-state?learning_language=${encodeURIComponent(learningLanguage)}`;
    const prior = cached?.snapshot;
    const etag = cachedTag(cached, learningLanguage);
    let response = await authFetch(url, {
      signal,
      headers: etag ? { "If-None-Match": etag } : undefined,
    });
    if (!current()) throw new Error("highlight_runtime_retired");
    if (response.status === 304) {
      const tag = response.headers.get("ETag");
      if (
        etag &&
        prior &&
        cached?.snapshot === prior &&
        cachedTag(cached, learningLanguage) === etag &&
        (!tag || tag === etag)
      )
        return { notModified: true, etag, snapshot: prior };
      response = await authFetch(url, { signal, cache: "no-store" });
    }
    if (!response.ok) {
      throw new Error(`Failed to load highlight state (${response.status})`);
    }
    const snapshot = parseHighlightStateResponse(
      await response.json(),
      learningLanguage,
    );
    if (!current()) throw new Error("highlight_runtime_retired");
    const responseEtag = response.headers.get("ETag");
    if (responseEtag && responseEtag !== remoteTag(snapshot))
      throw new Error("Invalid highlight state ETag.");
    remoteOwners.set(snapshot, current);
    return { notModified: false, etag: responseEtag, snapshot };
  },
};

export const getHighlightState = highlightStateApi.get;
