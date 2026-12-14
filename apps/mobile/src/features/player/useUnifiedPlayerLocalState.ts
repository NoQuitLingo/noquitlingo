import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { studyBasketApi } from "@lumoralingo/api";
import type { StudyBasketPayload, StudyBasketResponse } from "@lumoralingo/api";

import {
  buildAudiobookStudyScopeId,
  restoreStudyBasketLookup,
  buildAudiobookStudySourceId,
  type AudiobookStudyCollections,
  type AudiobookStudyIdentity,
  type LocalAudiobookStudyDocument,
} from "@lumoralingo/shared";

import {
  migrateLegacyStorageKey,
  resolveScopedPersistenceKey,
} from "../../lib/persistenceScope";
import { mobileStorageAsync } from "../../lib/mmkvStorage";
import { audiobookStudyBasketService } from "../../services/AudiobookStudyBasketService";
import {
  parseStoredBookmarks,
  parseStoredLookupItems,
  parseStoredStudyBasket,
  parseStoredUnclearMarks,
  STORAGE_PREFIX,
} from "./unifiedPlayerStorage";
import type {
  BookmarkedSentence,
  LookupItem,
  SegmentItem,
  StudyBasketItem,
  UnifiedSourceType,
  UnclearMark,
} from "./unifiedPlayerTypes";

type PlayerStorageKeys = {
  lookup: string;
  unclear: string;
  basket: string;
  bookmarks: string;
};

const SERVER_SAVE_DEBOUNCE_MS = 450;
const EMPTY_SEGMENTS: SegmentItem[] = [];

const resolveStateAction = <T>(value: SetStateAction<T>, current: T): T =>
  typeof value === "function" ? (value as (previous: T) => T)(current) : value;

export type UnifiedPlayerLocalState = {
  serverReady: boolean;
  lookupItems: LookupItem[];
  setLookupItems: Dispatch<SetStateAction<LookupItem[]>>;
  unclearMarks: UnclearMark[];
  setUnclearMarks: Dispatch<SetStateAction<UnclearMark[]>>;
  studyBasket: StudyBasketItem[];
  setStudyBasket: Dispatch<SetStateAction<StudyBasketItem[]>>;
  bookmarkedSentences: BookmarkedSentence[];
  setBookmarkedSentences: Dispatch<SetStateAction<BookmarkedSentence[]>>;
};

type UseUnifiedPlayerLocalStateOptions = {
  sourceType: UnifiedSourceType | null;
  contentId?: string | null;
  segments?: SegmentItem[];
  audiobookIdentity?: AudiobookStudyIdentity | null;
};

function fromAudiobookStudyDocument(
  document: LocalAudiobookStudyDocument,
  segments: SegmentItem[],
) {
  const studyBasket: StudyBasketItem[] = [];
  const bookmarkedSentences: BookmarkedSentence[] = [];
  for (const item of document.collections.bookmarkedSentences) {
    const segment = segments.find(
      (candidate) => candidate.segmentIndex === item.sentenceIndex,
    );
    const value = {
      id: segment?.id || item.key,
      basketKey: item.key,
      sourceId: item.sourceId,
      mediaRevision: item.mediaRevision,
      transcriptRevision: item.transcriptRevision,
      text: item.sentence,
      startTime: item.startTime,
      endTime: item.endTime,
      segmentIndex: item.sentenceIndex,
    };
    if (item.key.startsWith("basket:")) studyBasket.push(value);
    else bookmarkedSentences.push(value);
  }
  return {
    lookupItems: document.collections.lookupItems,
    studyBasket,
    bookmarkedSentences,
    unclearMarks: document.collections.unclearMarks.map(
      (item): UnclearMark => ({
        id: item.key,
        basketKey: item.key,
        mediaRevision: item.mediaRevision,
        transcriptRevision: item.transcriptRevision,
        text: item.sentence,
        markTime: item.markedAtTime,
        sentenceIndex: item.sentenceIndex,
        sourceId: item.sourceId,
        startTime: item.startTime,
        endTime: item.endTime,
        markCount: item.markCount,
        jumpCount: item.jumpCount,
        lastMarkedAt: item.lastMarkedAt,
        autoReplayCountUsed: item.autoReplayCountUsed,
      }),
    ),
  };
}

function toAudiobookStudyCollections(input: {
  identity: AudiobookStudyIdentity;
  lookupItems: LookupItem[];
  studyBasket: StudyBasketItem[];
  bookmarkedSentences: BookmarkedSentence[];
  unclearMarks: UnclearMark[];
  segments: SegmentItem[];
}): AudiobookStudyCollections {
  const reference = (item: {
    key: string;
    sentence: string;
    sentenceIndex: number;
    startTime: number;
    endTime: number;
    sourceId?: string;
    mediaRevision?: string | null;
    transcriptRevision?: string | null;
  }) => ({
    key: item.key,
    sentence: item.sentence,
    sentenceIndex: item.sentenceIndex,
    sourceId:
      item.sourceId ||
      buildAudiobookStudySourceId(input.identity, item.sentenceIndex),
    chapterId: input.identity.chapterId,
    mediaRevision:
      item.mediaRevision === undefined
        ? input.identity.mediaRevision
        : item.mediaRevision,
    transcriptRevision:
      item.transcriptRevision === undefined
        ? input.identity.transcriptRevision
        : item.transcriptRevision,
    startTime: Math.max(0, Number(item.startTime) || 0),
    endTime: Math.max(
      Math.max(0, Number(item.startTime) || 0),
      Number(item.endTime) || 0,
    ),
  });
  const sentenceItem = (
    kind: "basket" | "bookmark",
    item: StudyBasketItem | BookmarkedSentence,
  ) => {
    const sourceId =
      item.sourceId ||
      buildAudiobookStudySourceId(input.identity, item.segmentIndex);
    return reference({
      key:
        item.basketKey ??
        (item.id.startsWith(`${kind}:`)
          ? item.id
          : `${kind}:${sourceId}:${item.id}`),
      mediaRevision: item.mediaRevision,
      transcriptRevision: item.transcriptRevision,
      sentence: item.text,
      sentenceIndex: item.segmentIndex,
      sourceId,
      startTime: item.startTime,
      endTime: item.endTime,
    });
  };
  return {
    lookupItems: input.lookupItems.map((item) => {
      const segment = input.segments.find(
        (candidate) => candidate.segmentIndex === item.sentenceIndex,
      );
      return {
        ...reference({
          ...item,
          startTime: item.startTime ?? segment?.startTime ?? 0,
          endTime: item.endTime ?? segment?.endTime ?? 0,
        }),
        learningLanguage: item.learningLanguage,
        canonicalText: item.canonicalText,
        kind: item.kind,
        text: item.text,
        count: item.count,
      };
    }),
    bookmarkedSentences: [
      ...input.studyBasket.map((item) => sentenceItem("basket", item)),
      ...input.bookmarkedSentences.map((item) =>
        sentenceItem("bookmark", item),
      ),
    ],
    unclearMarks: input.unclearMarks.map((mark, index) => {
      const sentenceIndex = clampIndex(mark.sentenceIndex ?? index);
      const markTime = Math.max(0, Number(mark.markTime) || 0);
      const startTime = Math.max(0, Number(mark.startTime ?? markTime) || 0);
      const endTime = Math.max(
        startTime,
        Number(mark.endTime ?? startTime) || startTime,
      );
      return {
        ...reference({
          key:
            mark.basketKey ??
            (mark.id.startsWith("unclear:")
              ? mark.id
              : `unclear:${buildAudiobookStudySourceId(input.identity, sentenceIndex)}:${mark.id}`),
          mediaRevision: mark.mediaRevision,
          transcriptRevision: mark.transcriptRevision,
          sentence: mark.text,
          sentenceIndex,
          sourceId:
            mark.sourceId ||
            buildAudiobookStudySourceId(input.identity, sentenceIndex),
          startTime,
          endTime,
        }),
        markedAtTime: markTime,
        markCount: Math.max(1, Math.floor(Number(mark.markCount) || 1)),
        jumpCount: Math.max(0, Math.floor(Number(mark.jumpCount) || 0)),
        lastMarkedAt: mark.lastMarkedAt || new Date().toISOString(),
        autoReplayCountUsed: Math.max(
          0,
          Math.floor(Number(mark.autoReplayCountUsed) || 0),
        ),
      };
    }),
  };
}

export function useUnifiedPlayerLocalState({
  sourceType,
  contentId,
  segments = EMPTY_SEGMENTS,
  audiobookIdentity = null,
}: UseUnifiedPlayerLocalStateOptions): UnifiedPlayerLocalState {
  const [lookupItems, setLookupItemsState] = useState<LookupItem[]>([]);
  const [unclearMarks, setUnclearMarksState] = useState<UnclearMark[]>([]);
  const [studyBasket, setStudyBasketState] = useState<StudyBasketItem[]>([]);
  const [bookmarkedSentences, setBookmarkedSentences] = useState<
    BookmarkedSentence[]
  >([]);
  const [storageKeys, setStorageKeys] = useState<PlayerStorageKeys | null>(
    null,
  );
  const [storageLoaded, setStorageLoaded] = useState(false);
  const [serverHydrationDone, setServerHydrationDone] = useState(false);
  const [serverHydrationSucceeded, setServerHydrationSucceeded] =
    useState(false);
  const skipNextServerSaveRef = useRef(true);
  const segmentsRef = useRef<SegmentItem[]>(segments);
  const localMutationVersionRef = useRef(0);
  const acknowledgedAudiobookEditRef = useRef<number | null>(null);
  const collectionMutationVersionsRef = useRef({
    lookupItems: 0,
    studyBasket: 0,
    bookmarkedSentences: 0,
    unclearMarks: 0,
  });
  const collectionsRef = useRef({
    lookupItems,
    unclearMarks,
    studyBasket,
    bookmarkedSentences,
  });

  const storageScopeKey = useMemo(() => {
    if (!sourceType || !contentId) return null;
    if (sourceType === "audiobook") {
      return audiobookIdentity
        ? `${sourceType}:${buildAudiobookStudyScopeId(audiobookIdentity)}`
        : null;
    }
    return `${sourceType}:${contentId}`;
  }, [audiobookIdentity, contentId, sourceType]);

  useEffect(() => {
    segmentsRef.current = segments;
  }, [segments]);

  useEffect(() => {
    collectionsRef.current = {
      lookupItems,
      unclearMarks,
      studyBasket,
      bookmarkedSentences,
    };
  }, [bookmarkedSentences, lookupItems, studyBasket, unclearMarks]);

  const setLookupItems = useCallback<Dispatch<SetStateAction<LookupItem[]>>>(
    (value) => {
      localMutationVersionRef.current += 1;
      collectionMutationVersionsRef.current.lookupItems += 1;
      const next = resolveStateAction(
        value,
        collectionsRef.current.lookupItems,
      );
      collectionsRef.current = {
        ...collectionsRef.current,
        lookupItems: next,
      };
      setLookupItemsState(next);
    },
    [],
  );

  const setUnclearMarks = useCallback<Dispatch<SetStateAction<UnclearMark[]>>>(
    (value) => {
      localMutationVersionRef.current += 1;
      collectionMutationVersionsRef.current.unclearMarks += 1;
      const next = resolveStateAction(
        value,
        collectionsRef.current.unclearMarks,
      );
      collectionsRef.current = {
        ...collectionsRef.current,
        unclearMarks: next,
      };
      setUnclearMarksState(next);
    },
    [],
  );

  const setStudyBasket = useCallback<
    Dispatch<SetStateAction<StudyBasketItem[]>>
  >((value) => {
    localMutationVersionRef.current += 1;
    collectionMutationVersionsRef.current.studyBasket += 1;
    const next = resolveStateAction(value, collectionsRef.current.studyBasket);
    collectionsRef.current = {
      ...collectionsRef.current,
      studyBasket: next,
    };
    setStudyBasketState(next);
  }, []);

  const setBookmarkedSentencesPublic = useCallback<
    Dispatch<SetStateAction<BookmarkedSentence[]>>
  >((value) => {
    localMutationVersionRef.current += 1;
    collectionMutationVersionsRef.current.bookmarkedSentences += 1;
    const next = resolveStateAction(
      value,
      collectionsRef.current.bookmarkedSentences,
    );
    collectionsRef.current = {
      ...collectionsRef.current,
      bookmarkedSentences: next,
    };
    setBookmarkedSentences(next);
  }, []);

  useEffect(() => {
    let cancelled = false;

    setStorageKeys(null);
    setStorageLoaded(false);
    setServerHydrationDone(false);
    setServerHydrationSucceeded(false);
    localMutationVersionRef.current = 0;
    acknowledgedAudiobookEditRef.current = null;
    collectionMutationVersionsRef.current = {
      lookupItems: 0,
      studyBasket: 0,
      bookmarkedSentences: 0,
      unclearMarks: 0,
    };
    skipNextServerSaveRef.current = true;
    collectionsRef.current = {
      lookupItems: [],
      unclearMarks: [],
      studyBasket: [],
      bookmarkedSentences: [],
    };
    setLookupItemsState([]);
    setUnclearMarksState([]);
    setStudyBasketState([]);
    setBookmarkedSentences([]);

    if (!storageScopeKey) {
      return () => {
        cancelled = true;
      };
    }

    void (async () => {
      const legacyUnclearKey = `${STORAGE_PREFIX}:unclear:${storageScopeKey}`;
      const legacyBasketKey = `${STORAGE_PREFIX}:basket:${storageScopeKey}`;
      const legacyBookmarkKey = `${STORAGE_PREFIX}:bookmarks:${storageScopeKey}`;
      const legacyLookupKey = `${STORAGE_PREFIX}:lookups:${storageScopeKey}`;

      const [lookupKey, unclearKey, basketKey, bookmarkKey] = await Promise.all(
        [
          resolveScopedPersistenceKey(
            `${STORAGE_PREFIX}:lookups`,
            storageScopeKey,
          ),
          resolveScopedPersistenceKey(
            `${STORAGE_PREFIX}:unclear`,
            storageScopeKey,
          ),
          resolveScopedPersistenceKey(
            `${STORAGE_PREFIX}:basket`,
            storageScopeKey,
          ),
          resolveScopedPersistenceKey(
            `${STORAGE_PREFIX}:bookmarks`,
            storageScopeKey,
          ),
        ],
      );

      await Promise.all([
        migrateLegacyStorageKey(lookupKey, legacyLookupKey),
        migrateLegacyStorageKey(unclearKey, legacyUnclearKey),
        migrateLegacyStorageKey(basketKey, legacyBasketKey),
        migrateLegacyStorageKey(bookmarkKey, legacyBookmarkKey),
      ]);

      const [storedLookups, storedUnclear, storedBasket, storedBookmarks] =
        await Promise.all([
          mobileStorageAsync.getItem(lookupKey),
          mobileStorageAsync.getItem(unclearKey),
          mobileStorageAsync.getItem(basketKey),
          mobileStorageAsync.getItem(bookmarkKey),
        ]);

      if (cancelled) {
        return;
      }

      let lookupDestination = lookupKey;
      let restoredLookups: LookupItem[];
      try {
        restoredLookups = parseStoredLookupItems(storedLookups);
      } catch {
        // Leave ambiguous originals (including normalized-key collisions)
        // intact. Isolate subsequent lookups, not unrelated local collections.
        lookupDestination = await resolveScopedPersistenceKey(
          `${STORAGE_PREFIX}:lookups:v2`,
          storageScopeKey,
        );
        restoredLookups = parseStoredLookupItems(
          await mobileStorageAsync.getItem(lookupDestination),
        );
        if (cancelled) return;
      }
      const nextCollections = {
        lookupItems: restoredLookups,
        unclearMarks: parseStoredUnclearMarks(storedUnclear),
        studyBasket: parseStoredStudyBasket(storedBasket),
        bookmarkedSentences: parseStoredBookmarks(storedBookmarks),
      };

      setStorageKeys({
        lookup: lookupDestination,
        unclear: unclearKey,
        basket: basketKey,
        bookmarks: bookmarkKey,
      });
      collectionsRef.current = nextCollections;
      setLookupItemsState(nextCollections.lookupItems);
      setUnclearMarksState(nextCollections.unclearMarks);
      setStudyBasketState(nextCollections.studyBasket);
      setBookmarkedSentences(nextCollections.bookmarkedSentences);
      setStorageLoaded(true);
    })().catch(() => {
      // An unverifiable legacy collection is not an empty collection. Leave
      // the stored bytes untouched and never trigger a replacement save.
      if (!cancelled) setStorageLoaded(false);
    });

    return () => {
      cancelled = true;
    };
  }, [storageScopeKey]);

  useEffect(() => {
    if (!storageLoaded || !sourceType || !contentId) return;
    let cancelled = false;
    const requestMutationVersion = localMutationVersionRef.current;
    const requestCollectionVersions = {
      ...collectionMutationVersionsRef.current,
    };

    const hydrate = async () => {
      try {
        let hydrated: StudyBasketCollections;
        if (sourceType === "audiobook") {
          if (!audiobookIdentity) return;
          const document = await audiobookStudyBasketService.load({
            identity: audiobookIdentity,
          });
          hydrated = document
            ? fromAudiobookStudyDocument(document, segmentsRef.current)
            : {
                lookupItems: [],
                studyBasket: [],
                bookmarkedSentences: [],
                unclearMarks: [],
              };
        } else {
          hydrated = fromStudyBasketResponse(
            await studyBasketApi.get(sourceType, contentId),
            segmentsRef.current,
          );
        }
        if (cancelled) return;
        const localChangedDuringHydration =
          requestMutationVersion !== localMutationVersionRef.current;
        const localCurrent = collectionsRef.current;
        const shouldMergeLocal =
          localChangedDuringHydration ||
          (!hasAnyStudyBasketData(hydrated) &&
            hasAnyStudyBasketData(localCurrent));
        const next = shouldMergeLocal
          ? reconcileStudyBasketCollections({
              server: hydrated,
              local: localCurrent,
              versionsAtRequest: requestCollectionVersions,
              currentVersions: collectionMutationVersionsRef.current,
              preferLocal: !hasAnyStudyBasketData(hydrated),
            })
          : hydrated;

        skipNextServerSaveRef.current = !shouldMergeLocal;
        collectionsRef.current = next;
        setLookupItemsState(next.lookupItems);
        setStudyBasketState(next.studyBasket);
        setBookmarkedSentences(next.bookmarkedSentences);
        setUnclearMarksState(next.unclearMarks);
        setServerHydrationSucceeded(true);
      } catch {
        if (!cancelled) setServerHydrationSucceeded(false);
      } finally {
        if (!cancelled) setServerHydrationDone(true);
      }
    };
    void hydrate();

    return () => {
      cancelled = true;
    };
  }, [audiobookIdentity, contentId, sourceType, storageLoaded]);

  useEffect(() => {
    if (!storageLoaded || !storageKeys) return;
    void mobileStorageAsync.setItem(
      storageKeys.lookup,
      JSON.stringify(lookupItems),
    );
  }, [lookupItems, storageKeys, storageLoaded]);

  useEffect(() => {
    if (!storageLoaded || !storageKeys) return;
    void mobileStorageAsync.setItem(
      storageKeys.unclear,
      JSON.stringify(unclearMarks),
    );
  }, [storageKeys, storageLoaded, unclearMarks]);

  useEffect(() => {
    if (!storageLoaded || !storageKeys) return;
    void mobileStorageAsync.setItem(
      storageKeys.basket,
      JSON.stringify(studyBasket),
    );
  }, [storageKeys, storageLoaded, studyBasket]);

  useEffect(() => {
    if (!storageLoaded || !storageKeys) return;
    void mobileStorageAsync.setItem(
      storageKeys.bookmarks,
      JSON.stringify(bookmarkedSentences),
    );
  }, [bookmarkedSentences, storageKeys, storageLoaded]);

  useEffect(() => {
    if (
      !serverHydrationDone ||
      !serverHydrationSucceeded ||
      !sourceType ||
      !contentId
    ) {
      return;
    }
    if (skipNextServerSaveRef.current) {
      skipNextServerSaveRef.current = false;
      return;
    }
    if (sourceType === "audiobook") {
      if (!audiobookIdentity) return;
      const mutationVersion = localMutationVersionRef.current;
      if (acknowledgedAudiobookEditRef.current === mutationVersion) return;
      const staged = audiobookStudyBasketService.stage({
        identity: audiobookIdentity,
        collections: toAudiobookStudyCollections({
          identity: audiobookIdentity,
          lookupItems,
          studyBasket,
          bookmarkedSentences,
          unclearMarks,
          segments: segmentsRef.current,
        }),
      });
      void staged.catch(() => undefined);
      let cancelled = false;
      const timer = setTimeout(() => {
        void staged
          .then((document) => audiobookStudyBasketService.sync(document))
          .then((document) => {
            if (
              cancelled ||
              document.pending ||
              mutationVersion !== localMutationVersionRef.current
            ) {
              return;
            }
            // Publish server merges without treating them as another local edit.
            acknowledgedAudiobookEditRef.current = mutationVersion;
            const next = fromAudiobookStudyDocument(
              document,
              segmentsRef.current,
            );
            collectionsRef.current = next;
            setLookupItemsState(next.lookupItems);
            setStudyBasketState(next.studyBasket);
            setBookmarkedSentences(next.bookmarkedSentences);
            setUnclearMarksState(next.unclearMarks);
          })
          .catch(() => undefined);
      }, SERVER_SAVE_DEBOUNCE_MS);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }

    const timer = setTimeout(() => {
      void studyBasketApi
        .save(
          sourceType,
          contentId,
          toStudyBasketPayload({
            sourceType,
            contentId,
            lookupItems,
            studyBasket,
            bookmarkedSentences,
            unclearMarks,
          }),
        )
        .catch(() => undefined);
    }, SERVER_SAVE_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [
    audiobookIdentity,
    bookmarkedSentences,
    contentId,
    lookupItems,
    serverHydrationDone,
    serverHydrationSucceeded,
    sourceType,
    studyBasket,
    unclearMarks,
  ]);

  return {
    serverReady: serverHydrationDone && serverHydrationSucceeded,
    lookupItems,
    setLookupItems,
    unclearMarks,
    setUnclearMarks,
    studyBasket,
    setStudyBasket,
    bookmarkedSentences,
    setBookmarkedSentences: setBookmarkedSentencesPublic,
  };
}

type StudyBasketScope = {
  sourceType: UnifiedSourceType;
  contentId: string;
};

const clampIndex = (value: number | null | undefined) =>
  Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0;

const buildSourceId = (
  { sourceType, contentId }: StudyBasketScope,
  index: number,
) => `${sourceType}:${contentId}:${clampIndex(index)}`;

const toServerSentence = (
  scope: StudyBasketScope,
  kind: "basket" | "bookmark",
  item: StudyBasketItem | BookmarkedSentence,
) => {
  const sentenceIndex = clampIndex(item.segmentIndex);
  const prefix = `${kind}:`;
  return {
    key:
      item.basketKey ??
      (item.id.startsWith(prefix)
        ? item.id
        : `${kind}:${buildSourceId(scope, sentenceIndex)}:${item.id}`),
    media_revision: item.mediaRevision,
    transcript_revision: item.transcriptRevision,
    start_time: item.startTime,
    end_time: item.endTime,
    sentence: item.text,
    sentence_index: sentenceIndex,
    source_id: item.sourceId || buildSourceId(scope, sentenceIndex),
  };
};

const toStudyBasketPayload = ({
  sourceType,
  contentId,
  lookupItems,
  studyBasket,
  bookmarkedSentences,
  unclearMarks,
}: StudyBasketScope & {
  lookupItems: LookupItem[];
  studyBasket: StudyBasketItem[];
  bookmarkedSentences: BookmarkedSentence[];
  unclearMarks: UnclearMark[];
}): StudyBasketPayload => {
  const scope = { sourceType, contentId };
  return {
    lookup_items: lookupItems.map((item) => ({
      key: item.key,
      learning_language: item.learningLanguage,
      canonical_text: item.canonicalText,
      kind: item.kind,
      transcript_revision: item.transcriptRevision,
      media_revision: item.mediaRevision,
      start_time: item.startTime,
      end_time: item.endTime,
      text: item.text,
      sentence: item.sentence,
      sentence_index: clampIndex(item.sentenceIndex),
      source_id: item.sourceId,
      count: Math.max(1, Math.floor(Number(item.count) || 1)),
    })),
    bookmarked_sentences: [
      ...studyBasket.map((item) => toServerSentence(scope, "basket", item)),
      ...bookmarkedSentences.map((item) =>
        toServerSentence(scope, "bookmark", item),
      ),
    ],
    unclear_marks: unclearMarks.map((mark, index) => {
      const sentenceIndex = clampIndex(mark.sentenceIndex ?? index);
      const markTime = Math.max(0, Number(mark.markTime) || 0);
      const startTime = Math.max(0, Number(mark.startTime ?? markTime) || 0);
      const endTime = Math.max(
        startTime,
        Number(mark.endTime ?? startTime) || startTime,
      );
      return {
        key:
          mark.basketKey ??
          (mark.id.startsWith("unclear:")
            ? mark.id
            : `unclear:${buildSourceId(scope, sentenceIndex)}:${mark.id}`),
        media_revision: mark.mediaRevision,
        transcript_revision: mark.transcriptRevision,
        sentence: mark.text,
        sentence_index: sentenceIndex,
        source_id: mark.sourceId || buildSourceId(scope, sentenceIndex),
        marked_at_time: markTime,
        start_time: startTime,
        end_time: endTime,
        mark_count: Math.max(1, Math.floor(Number(mark.markCount) || 1)),
        jump_count: Math.max(0, Math.floor(Number(mark.jumpCount) || 0)),
        last_marked_at: mark.lastMarkedAt || new Date().toISOString(),
        auto_replay_count_used: Math.max(
          0,
          Math.floor(Number(mark.autoReplayCountUsed) || 0),
        ),
      };
    }),
  };
};

const fromStudyBasketResponse = (
  response: StudyBasketResponse,
  segments: SegmentItem[] = [],
) => {
  const bookmarkedSentences: BookmarkedSentence[] = [];
  const studyBasket: StudyBasketItem[] = [];

  (response.bookmarked_sentences || []).forEach((item) => {
    const segmentIndex = clampIndex(item.sentence_index);
    const segment = segments.find(
      (entry) => entry.segmentIndex === segmentIndex,
    );
    const sentence = {
      id: segment?.id || item.key || item.source_id,
      basketKey: item.key,
      sourceId: item.source_id,
      mediaRevision: item.media_revision,
      transcriptRevision: item.transcript_revision,
      text: item.sentence,
      startTime: item.start_time ?? segment?.startTime ?? 0,
      endTime: item.end_time ?? segment?.endTime ?? 0,
      segmentIndex,
    };
    if (item.key.startsWith("basket:")) {
      studyBasket.push(sentence);
    } else {
      bookmarkedSentences.push(sentence);
    }
  });

  return {
    lookupItems: (response.lookup_items || []).map((item): LookupItem => ({
      ...restoreStudyBasketLookup({
        ...item,
        learningLanguage: item.learning_language,
        canonicalText: item.canonical_text,
      }),
      transcriptRevision: item.transcript_revision,
      mediaRevision: item.media_revision,
      startTime: item.start_time ?? undefined,
      endTime: item.end_time ?? undefined,
      text: item.text,
      sentence: item.sentence,
      sentenceIndex: clampIndex(item.sentence_index),
      sourceId: item.source_id,
      count: Math.max(1, Math.floor(Number(item.count) || 1)),
    })),
    studyBasket,
    bookmarkedSentences,
    unclearMarks: (response.unclear_marks || []).map((item): UnclearMark => ({
      id: item.key,
      basketKey: item.key,
      mediaRevision: item.media_revision,
      transcriptRevision: item.transcript_revision,
      text: item.sentence,
      markTime: Math.max(
        0,
        Number(item.marked_at_time ?? item.start_time) || 0,
      ),
      sentenceIndex: clampIndex(item.sentence_index),
      sourceId: item.source_id,
      startTime: Math.max(0, Number(item.start_time) || 0),
      endTime: Math.max(0, Number(item.end_time) || 0),
      markCount: Math.max(1, Math.floor(Number(item.mark_count) || 1)),
      jumpCount: Math.max(0, Math.floor(Number(item.jump_count) || 0)),
      lastMarkedAt: item.last_marked_at ?? undefined,
      autoReplayCountUsed: Math.max(
        0,
        Math.floor(Number(item.auto_replay_count_used) || 0),
      ),
    })),
  };
};

type StudyBasketCollections = {
  lookupItems: LookupItem[];
  studyBasket: StudyBasketItem[];
  bookmarkedSentences: BookmarkedSentence[];
  unclearMarks: UnclearMark[];
};

const hasAnyStudyBasketData = (collections: StudyBasketCollections) =>
  collections.lookupItems.length > 0 ||
  collections.studyBasket.length > 0 ||
  collections.bookmarkedSentences.length > 0 ||
  collections.unclearMarks.length > 0;

type CollectionMutationVersions = {
  lookupItems: number;
  studyBasket: number;
  bookmarkedSentences: number;
  unclearMarks: number;
};

const collectionChanged = (
  key: keyof CollectionMutationVersions,
  versionsAtRequest: CollectionMutationVersions,
  currentVersions: CollectionMutationVersions,
) => versionsAtRequest[key] !== currentVersions[key];

const reconcileStudyBasketCollections = ({
  server,
  local,
  versionsAtRequest,
  currentVersions,
  preferLocal,
}: {
  server: StudyBasketCollections;
  local: StudyBasketCollections;
  versionsAtRequest: CollectionMutationVersions;
  currentVersions: CollectionMutationVersions;
  preferLocal: boolean;
}): StudyBasketCollections => ({
  lookupItems:
    preferLocal ||
    collectionChanged("lookupItems", versionsAtRequest, currentVersions)
      ? local.lookupItems
      : server.lookupItems,
  studyBasket:
    preferLocal ||
    collectionChanged("studyBasket", versionsAtRequest, currentVersions)
      ? local.studyBasket
      : server.studyBasket,
  bookmarkedSentences:
    preferLocal ||
    collectionChanged("bookmarkedSentences", versionsAtRequest, currentVersions)
      ? local.bookmarkedSentences
      : server.bookmarkedSentences,
  unclearMarks:
    preferLocal ||
    collectionChanged("unclearMarks", versionsAtRequest, currentVersions)
      ? local.unclearMarks
      : server.unclearMarks,
});
