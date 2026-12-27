import {
  identifyLexicalItem,
  isLearningLanguage,
  type LearningLanguage,
} from "@noquitlingo/language-core";

export const AUDIOBOOK_STUDY_DOCUMENT_SCHEMA_VERSION = 2 as const;

export function studyBasketLexicalIdentity(
  text: string,
  learningLanguage: LearningLanguage,
) {
  const { itemType: kind, canonicalText } = identifyLexicalItem(
    text,
    learningLanguage,
  );
  return {
    key: JSON.stringify(["v2", learningLanguage, kind, canonicalText]),
    learningLanguage,
    kind,
    canonicalText,
  };
}

function legacyLookupKey(key: string) {
  // Schema 1 used the English-only kind:display representation. Never resolve
  // a stored operation against today's active transcript or preference.
  const separator = key.indexOf(":");
  const identity = studyBasketLexicalIdentity(key.slice(separator + 1), "en");
  if (separator < 1 || identity.kind !== key.slice(0, separator))
    throw new Error("Unverifiable Study Basket reference");
  return identity;
}

export function restoreStudyBasketLookup(item: {
  key: string;
  text: string;
  kind: string;
  learningLanguage?: unknown;
  canonicalText?: unknown;
}) {
  const legacy =
    item.learningLanguage === undefined && item.canonicalText === undefined;
  const identity = legacy
    ? legacyLookupKey(item.key)
    : isLearningLanguage(item.learningLanguage)
      ? studyBasketLexicalIdentity(item.text, item.learningLanguage)
      : null;
  if (
    !identity ||
    identity.kind !== item.kind ||
    (legacy
      ? identity.key !==
        studyBasketLexicalIdentity(item.text, identity.learningLanguage).key
      : identity.key !== item.key ||
        identity.canonicalText !== item.canonicalText)
  )
    throw new Error("Conflicting Study Basket identity");
  return identity;
}

export type AudiobookStudyOrigin = "local" | "remote";
export type AudiobookStudyCollectionName =
  "lookup_items" | "bookmarked_sentences" | "unclear_marks";

export interface AudiobookStudyIdentity {
  bookId: string;
  origin: AudiobookStudyOrigin;
  chapterId: string;
  mediaRevision: string | null;
  transcriptRevision: string | null;
}

export interface AudiobookStudyReference {
  key: string;
  sentence: string;
  sentenceIndex: number;
  sourceId: string;
  chapterId: string;
  mediaRevision: string | null;
  transcriptRevision: string | null;
  startTime: number;
  endTime: number;
}

export interface AudiobookStudyLookupItem extends AudiobookStudyReference {
  learningLanguage: LearningLanguage;
  canonicalText: string;
  kind: "word" | "phrase";
  text: string;
  count: number;
}

export interface AudiobookStudySentenceItem extends AudiobookStudyReference {}

export interface AudiobookStudyUnclearMark extends AudiobookStudyReference {
  markedAtTime: number;
  markCount: number;
  jumpCount: number;
  lastMarkedAt: string;
  autoReplayCountUsed: number;
}

export interface AudiobookStudyCollections {
  lookupItems: AudiobookStudyLookupItem[];
  bookmarkedSentences: AudiobookStudySentenceItem[];
  unclearMarks: AudiobookStudyUnclearMark[];
}

export interface AudiobookStudyItemRef {
  collection: AudiobookStudyCollectionName;
  key: string;
}

export interface PendingAudiobookStudyMutation {
  mutationId: string;
  sequence: number;
  basisVersion: number;
}

export interface LocalAudiobookStudyDocument {
  schema: typeof AUDIOBOOK_STUDY_DOCUMENT_SCHEMA_VERSION;
  ownerScope: string;
  scopeId: string;
  identity: AudiobookStudyIdentity;
  serverVersion: number;
  localSequence: number;
  localUpdatedAt: number;
  pending: PendingAudiobookStudyMutation | null;
  removedItems: AudiobookStudyItemRef[];
  revivedItems: AudiobookStudyItemRef[];
  collections: AudiobookStudyCollections;
}

export interface AudiobookStudyServerSnapshot {
  version: number;
  collections: AudiobookStudyCollections;
}

const finiteNonNegative = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

function scopePart(value: string): string {
  return `${value.length}:${value}`;
}

/**
 * Stable server scope for private audiobook learning state. Revisions are item
 * evidence, not part of the scope, so transcript replacement cannot orphan a
 * user's selections. Chapter identity must be the provider's stable track ID.
 */
export function buildAudiobookStudyScopeId(
  identity: Pick<AudiobookStudyIdentity, "bookId" | "origin" | "chapterId">,
): string {
  return `audiobook-chapter-v1|${identity.origin}|${scopePart(identity.bookId)}|${scopePart(identity.chapterId)}`;
}

export function buildAudiobookStudySourceId(
  identity: AudiobookStudyIdentity,
  sentenceIndex: number,
): string {
  return `${buildAudiobookStudyScopeId(identity)}|segment:${Math.max(0, Math.floor(sentenceIndex))}`;
}

function itemRefs(collections: AudiobookStudyCollections) {
  const refs = new Map<string, AudiobookStudyItemRef>();
  const add = (
    collection: AudiobookStudyCollectionName,
    items: readonly { key: string }[],
  ) => {
    for (const item of items) {
      refs.set(`${collection}\u0000${item.key}`, { collection, key: item.key });
    }
  };
  add("lookup_items", collections.lookupItems);
  add("bookmarked_sentences", collections.bookmarkedSentences);
  add("unclear_marks", collections.unclearMarks);
  return refs;
}

function refKey(ref: AudiobookStudyItemRef) {
  return `${ref.collection}\u0000${ref.key}`;
}

function dedupeRefs(refs: readonly AudiobookStudyItemRef[]) {
  return [...new Map(refs.map((ref) => [refKey(ref), ref])).values()];
}

function mergeCollection<T extends { key: string }>(
  server: readonly T[],
  local: readonly T[],
  removed: ReadonlySet<string>,
  collection: AudiobookStudyCollectionName,
): T[] {
  const merged = new Map(server.map((item) => [item.key, item]));
  for (const item of local) merged.set(item.key, item);
  for (const key of removed) {
    const [removedCollection, removedKey] = key.split("\u0000", 2);
    if (removedCollection === collection) merged.delete(removedKey);
  }
  return [...merged.values()];
}

export function isLocalAudiobookStudyDocument(
  value: unknown,
): value is LocalAudiobookStudyDocument {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const document = value as Partial<LocalAudiobookStudyDocument>;
  return (
    document.schema === AUDIOBOOK_STUDY_DOCUMENT_SCHEMA_VERSION &&
    typeof document.ownerScope === "string" &&
    typeof document.scopeId === "string" &&
    !!document.identity &&
    typeof document.identity.bookId === "string" &&
    (document.identity.origin === "local" ||
      document.identity.origin === "remote") &&
    typeof document.identity.chapterId === "string" &&
    Number.isSafeInteger(document.serverVersion) &&
    Number(document.serverVersion) >= 0 &&
    Number.isSafeInteger(document.localSequence) &&
    Number(document.localSequence) >= 0 &&
    finiteNonNegative(document.localUpdatedAt) &&
    !!document.collections &&
    Array.isArray(document.collections.lookupItems) &&
    document.collections.lookupItems.every(
      (item) =>
        !!item &&
        isLearningLanguage(item.learningLanguage) &&
        typeof item.canonicalText === "string",
    ) &&
    Array.isArray(document.collections.bookmarkedSentences) &&
    Array.isArray(document.collections.unclearMarks) &&
    Array.isArray(document.removedItems) &&
    Array.isArray(document.revivedItems) &&
    (document.pending === null ||
      (!!document.pending &&
        typeof document.pending.mutationId === "string" &&
        Number.isSafeInteger(document.pending.sequence) &&
        Number.isSafeInteger(document.pending.basisVersion)))
  );
}

/** Convert before validation. An unverifiable document must block a rewrite,
 * not look like a missing chapter that can be overwritten by a fresh GET. */
export function restoreAudiobookStudyDocument(
  value: unknown,
  ownerScope: string,
  scopeId?: string,
): LocalAudiobookStudyDocument {
  let restored = value;
  if (
    value &&
    typeof value === "object" &&
    "schema" in value &&
    value.schema === 1
  ) {
    const legacy = value as Omit<LocalAudiobookStudyDocument, "schema"> & {
      schema: 1;
    };
    const upgradeRef = (ref: AudiobookStudyItemRef) =>
      ref.collection === "lookup_items"
        ? { ...ref, key: legacyLookupKey(ref.key).key }
        : ref;
    restored = {
      ...legacy,
      schema: AUDIOBOOK_STUDY_DOCUMENT_SCHEMA_VERSION,
      collections: {
        ...legacy.collections,
        lookupItems: legacy.collections.lookupItems.map((item) => ({
          ...item,
          ...restoreStudyBasketLookup(item),
        })),
      },
      removedItems: legacy.removedItems.map(upgradeRef),
      revivedItems: legacy.revivedItems.map(upgradeRef),
    };
  }
  if (
    !isLocalAudiobookStudyDocument(restored) ||
    restored.ownerScope !== ownerScope ||
    restored.scopeId !== buildAudiobookStudyScopeId(restored.identity) ||
    (scopeId != null && restored.scopeId !== scopeId)
  )
    throw new Error("Invalid Study Basket document");
  const keys = new Set<string>();
  for (const item of restored.collections.lookupItems) {
    const { key } = restoreStudyBasketLookup(item);
    if (keys.has(key)) throw new Error("Duplicate Study Basket lookup");
    keys.add(key);
  }
  for (const ref of [...restored.removedItems, ...restored.revivedItems]) {
    if (ref.collection !== "lookup_items") continue;
    const parts: unknown = JSON.parse(ref.key);
    if (
      !Array.isArray(parts) ||
      !isLearningLanguage(parts[1]) ||
      typeof parts[3] !== "string" ||
      studyBasketLexicalIdentity(parts[3], parts[1]).key !== ref.key
    )
      throw new Error("Invalid Study Basket reference");
  }
  if (
    restored.removedItems.some(
      (ref) => ref.collection === "lookup_items" && keys.has(ref.key),
    ) ||
    dedupeRefs([...restored.removedItems, ...restored.revivedItems]).length !==
      restored.removedItems.length + restored.revivedItems.length
  )
    throw new Error("Conflicting Study Basket references");
  return restored;
}

export function acceptAudiobookStudyServerSnapshot(input: {
  ownerScope: string;
  identity: AudiobookStudyIdentity;
  server: AudiobookStudyServerSnapshot;
  previous?: LocalAudiobookStudyDocument | null;
  now?: number;
}): LocalAudiobookStudyDocument {
  return {
    schema: AUDIOBOOK_STUDY_DOCUMENT_SCHEMA_VERSION,
    ownerScope: input.ownerScope,
    scopeId: buildAudiobookStudyScopeId(input.identity),
    identity: input.identity,
    serverVersion: input.server.version,
    localSequence: input.previous?.localSequence ?? 0,
    localUpdatedAt: input.now ?? Date.now(),
    pending: null,
    removedItems: [],
    revivedItems: [],
    collections: input.server.collections,
  };
}

export function stageAudiobookStudyMutation(input: {
  previous: LocalAudiobookStudyDocument | null;
  ownerScope: string;
  identity: AudiobookStudyIdentity;
  collections: AudiobookStudyCollections;
  mutationId: string;
  now?: number;
}): LocalAudiobookStudyDocument {
  const scopeId = buildAudiobookStudyScopeId(input.identity);
  const previous =
    input.previous?.ownerScope === input.ownerScope &&
    input.previous.scopeId === scopeId
      ? input.previous
      : null;
  const before = itemRefs(
    previous?.collections ?? {
      lookupItems: [],
      bookmarkedSentences: [],
      unclearMarks: [],
    },
  );
  const after = itemRefs(input.collections);
  const removed = new Map(
    (previous?.removedItems ?? []).map((ref) => [refKey(ref), ref]),
  );
  const revived = new Map(
    (previous?.revivedItems ?? []).map((ref) => [refKey(ref), ref]),
  );

  for (const [key, ref] of before) {
    if (!after.has(key)) {
      removed.set(key, ref);
      revived.delete(key);
    }
  }
  for (const [key, ref] of after) {
    if (removed.has(key)) {
      removed.delete(key);
      revived.set(key, ref);
    }
  }

  const sequence = (previous?.localSequence ?? 0) + 1;
  return {
    schema: AUDIOBOOK_STUDY_DOCUMENT_SCHEMA_VERSION,
    ownerScope: input.ownerScope,
    scopeId,
    identity: input.identity,
    serverVersion: previous?.serverVersion ?? 0,
    localSequence: sequence,
    localUpdatedAt: input.now ?? Date.now(),
    pending: {
      mutationId: input.mutationId,
      sequence,
      basisVersion: previous?.serverVersion ?? 0,
    },
    removedItems: dedupeRefs([...removed.values()]),
    revivedItems: dedupeRefs([...revived.values()]),
    collections: input.collections,
  };
}

/**
 * ACKs are sequence-aware. A late response may contribute other-device items,
 * but it cannot erase a newer local edit or its removal tombstones.
 */
function nonNegative(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, number) : 0;
}

export function normalizeAudiobookStudyServerSnapshot(
  value: unknown,
  identity: AudiobookStudyIdentity,
): AudiobookStudyServerSnapshot {
  const response =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const array = (key: string) =>
    Array.isArray(response[key])
      ? (response[key] as Record<string, unknown>[]).filter(
          (item) => !!item && typeof item === "object",
        )
      : [];
  const reference = (item: Record<string, unknown>) => ({
    key: String(item.key ?? ""),
    sentence: String(item.sentence ?? ""),
    sentenceIndex: Math.max(0, Math.floor(nonNegative(item.sentence_index))),
    sourceId: String(item.source_id ?? ""),
    chapterId: String(item.chapter_id ?? identity.chapterId),
    mediaRevision:
      typeof item.media_revision === "string" ? item.media_revision : null,
    transcriptRevision:
      typeof item.transcript_revision === "string"
        ? item.transcript_revision
        : null,
    startTime: nonNegative(item.start_time),
    endTime: nonNegative(item.end_time),
  });
  return {
    version: Math.max(0, Math.floor(nonNegative(response.version))),
    collections: {
      lookupItems: array("lookup_items").map((item) => {
        if (
          !isLearningLanguage(item.learning_language) ||
          typeof item.text !== "string"
        )
          throw new Error("Invalid Study Basket response");
        return {
          ...reference(item),
          ...restoreStudyBasketLookup({
            key: String(item.key),
            kind: String(item.kind),
            text: item.text,
            learningLanguage: item.learning_language,
            canonicalText: item.canonical_text,
          }),
          text: item.text,
          count: Math.max(1, Math.floor(nonNegative(item.count) || 1)),
        };
      }),
      bookmarkedSentences: array("bookmarked_sentences")
        .map(reference)
        .filter((item) => item.key.length > 0),
      unclearMarks: array("unclear_marks")
        .map((item) => ({
          ...reference(item),
          markedAtTime: nonNegative(item.marked_at_time ?? item.start_time),
          markCount: Math.max(1, Math.floor(nonNegative(item.mark_count) || 1)),
          jumpCount: Math.max(0, Math.floor(nonNegative(item.jump_count))),
          lastMarkedAt:
            typeof item.last_marked_at === "string"
              ? item.last_marked_at
              : new Date(0).toISOString(),
          autoReplayCountUsed: Math.max(
            0,
            Math.floor(nonNegative(item.auto_replay_count_used)),
          ),
        }))
        .filter((item) => item.key.length > 0),
    },
  };
}

export function buildAudiobookStudySyncPayload(
  record: LocalAudiobookStudyDocument,
) {
  const reference = (item: AudiobookStudySentenceItem) => ({
    key: item.key,
    sentence: item.sentence,
    sentence_index: item.sentenceIndex,
    source_id: item.sourceId,
    chapter_id: item.chapterId,
    media_revision: item.mediaRevision,
    transcript_revision: item.transcriptRevision,
    start_time: item.startTime,
    end_time: item.endTime,
  });
  return {
    lookup_items: record.collections.lookupItems.map((item) => ({
      ...reference(item),
      learning_language: item.learningLanguage,
      canonical_text: item.canonicalText,
      kind: item.kind,
      text: item.text,
      count: item.count,
    })),
    bookmarked_sentences: record.collections.bookmarkedSentences.map(reference),
    unclear_marks: record.collections.unclearMarks.map((item) => ({
      ...reference(item),
      marked_at_time: item.markedAtTime,
      mark_count: item.markCount,
      jump_count: item.jumpCount,
      last_marked_at: item.lastMarkedAt,
      auto_replay_count_used: item.autoReplayCountUsed,
    })),
    base_version: record.pending?.basisVersion ?? record.serverVersion,
    mutation_id: record.pending?.mutationId,
    removed_items: record.removedItems,
    revived_items: record.revivedItems,
  };
}

export function acknowledgeAudiobookStudyMutation(input: {
  record: LocalAudiobookStudyDocument;
  mutationId: string;
  server: AudiobookStudyServerSnapshot;
  now?: number;
}): LocalAudiobookStudyDocument {
  if (input.record.pending?.mutationId === input.mutationId) {
    return acceptAudiobookStudyServerSnapshot({
      ownerScope: input.record.ownerScope,
      identity: input.record.identity,
      server: input.server,
      previous: input.record,
      now: input.now,
    });
  }

  // A delayed response cannot change a newer operation's bytes or basis.
  // The next successful ACK will carry the authoritative merged collection.
  if (
    input.record.pending ||
    input.server.version <= input.record.serverVersion
  )
    return input.record;
  const removed = new Set(input.record.removedItems.map(refKey));
  return {
    ...input.record,
    serverVersion: Math.max(input.record.serverVersion, input.server.version),
    localUpdatedAt: input.now ?? Date.now(),
    pending: null,
    collections: {
      lookupItems: mergeCollection(
        input.server.collections.lookupItems,
        input.record.collections.lookupItems,
        removed,
        "lookup_items",
      ),
      bookmarkedSentences: mergeCollection(
        input.server.collections.bookmarkedSentences,
        input.record.collections.bookmarkedSentences,
        removed,
        "bookmarked_sentences",
      ),
      unclearMarks: mergeCollection(
        input.server.collections.unclearMarks,
        input.record.collections.unclearMarks,
        removed,
        "unclear_marks",
      ),
    },
  };
}
