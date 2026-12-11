import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";
import { apiGet, apiPut } from "../../api/auth";
import {
  buildAudiobookStudyScopeId,
  buildAudiobookStudySourceId,
  type AudiobookStudyCollections,
  type AudiobookStudyIdentity,
  type LocalAudiobookStudyDocument,
} from "@lumoralingo/shared";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import { trackEvent } from "../../utils/analyticsTracker";
import {
  loadWebAudiobookStudyBasket,
  stageWebAudiobookStudyBasket,
  syncWebAudiobookStudyBasket,
} from "../../utils/audiobookStudyBasketPersistence";
import {
  buildUnclearMarkKey,
  incrementUnclearMarkJumpCount,
  mergeUnclearMark,
  type UnclearMarkItem,
} from "./unclearMarks";

export interface LookupItem {
  key: string;
  kind: "word" | "phrase";
  text: string;
  sentence: string;
  sentenceIndex: number;
  sourceId: string;
  count: number;
  startTime?: number;
  endTime?: number;
}

export interface BookmarkedSentence {
  key: string;
  sentence: string;
  sentenceIndex: number;
  sourceId: string;
  startTime?: number;
  endTime?: number;
}

export interface UnclearMark {
  key: string;
  sentence: string;
  sentenceIndex: number;
  sourceId: string;
  markedAtTime?: number;
  startTime: number;
  endTime: number;
  markCount: number;
  jumpCount: number;
  lastMarkedAt: string;
  autoReplayCountUsed: number;
}

interface StudyBasketApiResponse {
  lookup_items: StudyBasketLookupItemWire[];
  bookmarked_sentences: StudyBasketSentenceWire[];
  unclear_marks: StudyBasketUnclearMarkWire[];
}

interface StudyBasketLookupItemWire {
  key: string;
  kind: "word" | "phrase";
  text: string;
  sentence?: string;
  sentence_index: number;
  source_id: string;
  count?: number;
}

interface StudyBasketSentenceWire {
  key: string;
  sentence: string;
  sentence_index: number;
  source_id: string;
}

interface StudyBasketUnclearMarkWire {
  key: string;
  sentence?: string;
  sentence_index: number;
  source_id: string;
  marked_at_time?: number;
  start_time: number;
  end_time: number;
  mark_count?: number;
  jump_count?: number;
  last_marked_at?: string;
  auto_replay_count_used?: number;
}

function fromAudiobookDocument(document: LocalAudiobookStudyDocument) {
  return {
    lookupItems: document.collections.lookupItems.map((item): LookupItem => ({
      key: item.key,
      kind: item.kind,
      text: item.text,
      sentence: item.sentence,
      sentenceIndex: item.sentenceIndex,
      sourceId: item.sourceId,
      count: item.count,
      startTime: item.startTime,
      endTime: item.endTime,
    })),
    bookmarkedSentences: document.collections.bookmarkedSentences.map(
      (item): BookmarkedSentence => ({
        key: item.key,
        sentence: item.sentence,
        sentenceIndex: item.sentenceIndex,
        sourceId: item.sourceId,
        startTime: item.startTime,
        endTime: item.endTime,
      }),
    ),
    unclearMarks: document.collections.unclearMarks.map(
      (item): UnclearMark => ({
        key: item.key,
        sentence: item.sentence,
        sentenceIndex: item.sentenceIndex,
        sourceId: item.sourceId,
        markedAtTime: item.markedAtTime,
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

function mergeByKey<T extends { key: string }>(server: T[], local: T[]): T[] {
  const merged = new Map(server.map((item) => [item.key, item]));
  for (const item of local) merged.set(item.key, item);
  return [...merged.values()];
}

function toAudiobookCollections(
  identity: AudiobookStudyIdentity,
  lookupItems: LookupItem[],
  bookmarkedSentences: BookmarkedSentence[],
  unclearMarks: UnclearMark[],
): AudiobookStudyCollections {
  const reference = (item: {
    key: string;
    sentence: string;
    sentenceIndex: number;
    sourceId: string;
    startTime?: number;
    endTime?: number;
  }) => ({
    key: item.key,
    sentence: item.sentence,
    sentenceIndex: item.sentenceIndex,
    sourceId:
      item.sourceId ||
      buildAudiobookStudySourceId(identity, item.sentenceIndex),
    chapterId: identity.chapterId,
    mediaRevision: identity.mediaRevision,
    transcriptRevision: identity.transcriptRevision,
    startTime: Math.max(0, Number(item.startTime) || 0),
    endTime: Math.max(
      Math.max(0, Number(item.startTime) || 0),
      Number(item.endTime) || 0,
    ),
  });
  return {
    lookupItems: lookupItems.map((item) => ({
      ...reference(item),
      kind: item.kind,
      text: item.text,
      count: item.count,
    })),
    bookmarkedSentences: bookmarkedSentences.map(reference),
    unclearMarks: unclearMarks.map((item) => ({
      ...reference(item),
      markedAtTime: Math.max(
        0,
        Number(item.markedAtTime ?? item.startTime) || 0,
      ),
      markCount: item.markCount,
      jumpCount: item.jumpCount,
      lastMarkedAt: item.lastMarkedAt,
      autoReplayCountUsed: item.autoReplayCountUsed,
    })),
  };
}

interface UseStudyBasketParams {
  sourceType: string | undefined;
  contentId: string | undefined;
  audiobookIdentity?: AudiobookStudyIdentity | null;
}

export const useStudyBasket = ({
  sourceType,
  contentId,
  audiobookIdentity = null,
}: UseStudyBasketParams) => {
  const [lookupItems, setLookupItems] = useState<LookupItem[]>([]);
  const [bookmarkedSentences, setBookmarkedSentences] = useState<
    BookmarkedSentence[]
  >([]);
  const [unclearMarks, setUnclearMarks] = useState<UnclearMark[]>([]);
  const [studyBasketHydrated, setStudyBasketHydrated] = useState(false);
  const localMutationVersionRef = useRef(0);
  const acknowledgedAudiobookEditRef = useRef(0);
  const collectionsRef = useRef({
    lookupItems,
    bookmarkedSentences,
    unclearMarks,
  });

  useEffect(() => {
    collectionsRef.current = {
      lookupItems,
      bookmarkedSentences,
      unclearMarks,
    };
  }, [bookmarkedSentences, lookupItems, unclearMarks]);

  const studyBasketScope = useMemo(() => {
    if (!sourceType || !contentId) return null;
    if (sourceType !== "podcast" && sourceType !== "audiobook") return null;
    if (sourceType === "audiobook") {
      if (!audiobookIdentity) return null;
      return {
        sourceType,
        contentId: buildAudiobookStudyScopeId(audiobookIdentity),
      };
    }
    return { sourceType, contentId: String(contentId) };
  }, [audiobookIdentity, sourceType, contentId]);

  const fromWireLookupItem = useCallback(
    (item: StudyBasketLookupItemWire): LookupItem => ({
      key: item.key,
      kind: item.kind,
      text: item.text,
      sentence: item.sentence || "",
      sentenceIndex: item.sentence_index,
      sourceId: item.source_id,
      count: item.count || 1,
    }),
    [],
  );

  const fromWireSentenceItem = useCallback(
    (item: StudyBasketSentenceWire): BookmarkedSentence => ({
      key: item.key,
      sentence: item.sentence,
      sentenceIndex: item.sentence_index,
      sourceId: item.source_id,
    }),
    [],
  );

  const fromWireUnclearMark = useCallback(
    (item: StudyBasketUnclearMarkWire): UnclearMark => ({
      key: item.key,
      sentence: item.sentence || "",
      sentenceIndex: item.sentence_index,
      sourceId: item.source_id,
      markedAtTime:
        typeof item.marked_at_time === "number"
          ? item.marked_at_time
          : item.start_time,
      startTime: item.start_time,
      endTime: item.end_time,
      markCount: item.mark_count || 1,
      jumpCount: item.jump_count || 0,
      lastMarkedAt: item.last_marked_at || new Date(0).toISOString(),
      autoReplayCountUsed: item.auto_replay_count_used || 2,
    }),
    [],
  );

  const toWireLookupItem = useCallback(
    (item: LookupItem): StudyBasketLookupItemWire => ({
      key: item.key,
      kind: item.kind,
      text: item.text,
      sentence: item.sentence,
      sentence_index: item.sentenceIndex,
      source_id: item.sourceId,
      count: item.count,
    }),
    [],
  );

  const toWireSentenceItem = useCallback(
    (item: BookmarkedSentence): StudyBasketSentenceWire => ({
      key: item.key,
      sentence: item.sentence,
      sentence_index: item.sentenceIndex,
      source_id: item.sourceId,
    }),
    [],
  );

  const toWireUnclearMark = useCallback(
    (item: UnclearMark): StudyBasketUnclearMarkWire => ({
      key: item.key,
      sentence: item.sentence,
      sentence_index: item.sentenceIndex,
      source_id: item.sourceId,
      marked_at_time: item.markedAtTime,
      start_time: item.startTime,
      end_time: item.endTime,
      mark_count: item.markCount,
      jump_count: item.jumpCount,
      last_marked_at: item.lastMarkedAt,
      auto_replay_count_used: item.autoReplayCountUsed,
    }),
    [],
  );

  useEffect(() => {
    setStudyBasketHydrated(false);
    setLookupItems([]);
    setBookmarkedSentences([]);
    setUnclearMarks([]);
    collectionsRef.current = {
      lookupItems: [],
      bookmarkedSentences: [],
      unclearMarks: [],
    };
    localMutationVersionRef.current = 0;
    acknowledgedAudiobookEditRef.current = 0;
    if (!studyBasketScope) return;

    let cancelled = false;
    const requestMutationVersion = localMutationVersionRef.current;
    const loadStudyBasket = async () => {
      if (studyBasketScope.sourceType === "audiobook") {
        const ownerScope = authService.getSessionScope();
        if (!ownerScope || !audiobookIdentity) return;
        const document = await loadWebAudiobookStudyBasket({
          ownerScope,
          identity: audiobookIdentity,
        });
        if (cancelled) return;
        const next = document
          ? fromAudiobookDocument(document)
          : { lookupItems: [], bookmarkedSentences: [], unclearMarks: [] };
        const localChanged =
          requestMutationVersion !== localMutationVersionRef.current;
        const resolved = localChanged
          ? {
              lookupItems: mergeByKey(
                next.lookupItems,
                collectionsRef.current.lookupItems,
              ),
              bookmarkedSentences: mergeByKey(
                next.bookmarkedSentences,
                collectionsRef.current.bookmarkedSentences,
              ),
              unclearMarks: mergeByKey(
                next.unclearMarks,
                collectionsRef.current.unclearMarks,
              ),
            }
          : next;
        setLookupItems(resolved.lookupItems);
        setBookmarkedSentences(resolved.bookmarkedSentences);
        setUnclearMarks(resolved.unclearMarks);
        setStudyBasketHydrated(true);
        return;
      }

      try {
        const data = (await apiGet(
          `/api/study-basket/${studyBasketScope.sourceType}/${encodeURIComponent(studyBasketScope.contentId)}`,
        )) as Partial<StudyBasketApiResponse>;
        if (cancelled) return;
        setLookupItems(
          Array.isArray(data.lookup_items)
            ? data.lookup_items.map(fromWireLookupItem)
            : [],
        );
        setBookmarkedSentences(
          Array.isArray(data.bookmarked_sentences)
            ? data.bookmarked_sentences.map(fromWireSentenceItem)
            : [],
        );
        setUnclearMarks(
          Array.isArray(data.unclear_marks)
            ? data.unclear_marks.map(fromWireUnclearMark)
            : [],
        );
        setStudyBasketHydrated(true);
      } catch (error) {
        if (!cancelled) {
          reportWebActionFailure(error, {
            operation: "study_basket.load",
            severity: "warning",
          });
        }
      }
    };

    void loadStudyBasket();
    return () => {
      cancelled = true;
    };
  }, [
    audiobookIdentity,
    studyBasketScope,
    fromWireLookupItem,
    fromWireSentenceItem,
    fromWireUnclearMark,
  ]);

  useEffect(() => {
    if (!studyBasketScope || !studyBasketHydrated) return;

    if (studyBasketScope.sourceType === "audiobook") {
      if (!audiobookIdentity) return;
      const mutationVersion = localMutationVersionRef.current;
      if (acknowledgedAudiobookEditRef.current === mutationVersion) return;
      const ownerScope = authService.getSessionScope();
      if (!ownerScope) return;
      const isCurrent = authService.captureRuntimeGuard();
      const staged = stageWebAudiobookStudyBasket({
        ownerScope,
        identity: audiobookIdentity,
        collections: toAudiobookCollections(
          audiobookIdentity,
          lookupItems,
          bookmarkedSentences,
          unclearMarks,
        ),
      });
      void staged.catch((error) => {
        reportWebActionFailure(error, {
          operation: "study_basket.persist",
          severity: "warning",
        });
      });
      let cancelled = false;
      const timer = window.setTimeout(() => {
        void staged
          .then((document) => syncWebAudiobookStudyBasket(document, isCurrent))
          .then((document) => {
            if (
              cancelled ||
              document.pending ||
              !isCurrent() ||
              localMutationVersionRef.current !== mutationVersion
            ) {
              return;
            }
            // Publishing a server merge is not another local edit.
            acknowledgedAudiobookEditRef.current = mutationVersion;
            const next = fromAudiobookDocument(document);
            setLookupItems(next.lookupItems);
            setBookmarkedSentences(next.bookmarkedSentences);
            setUnclearMarks(next.unclearMarks);
          })
          .catch(() => undefined);
      }, 450);
      return () => {
        cancelled = true;
        window.clearTimeout(timer);
      };
    }

    const timer = window.setTimeout(() => {
      void apiPut(
        `/api/study-basket/${studyBasketScope.sourceType}/${encodeURIComponent(studyBasketScope.contentId)}`,
        {
          lookup_items: lookupItems.map(toWireLookupItem),
          bookmarked_sentences: bookmarkedSentences.map(toWireSentenceItem),
          unclear_marks: unclearMarks.map(toWireUnclearMark),
        },
      ).catch((error) => {
        reportWebActionFailure(error, {
          operation: "study_basket.sync",
          severity: "warning",
        });
      });
    }, 450);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    audiobookIdentity,
    studyBasketScope,
    studyBasketHydrated,
    lookupItems,
    bookmarkedSentences,
    unclearMarks,
    toWireLookupItem,
    toWireSentenceItem,
    toWireUnclearMark,
  ]);

  const trackLookup = useCallback(
    (params: {
      word: string;
      sentence: string;
      sentenceIndex: number;
      sourceId: string;
      positionSeconds?: number;
      startTime?: number;
      endTime?: number;
      onlyIfMissing?: boolean;
    }) => {
      const cleanWord = params.word.toLowerCase().trim();
      if (!cleanWord) return;

      const kind: "word" | "phrase" = cleanWord.includes(" ")
        ? "phrase"
        : "word";
      const key = `${kind}:${cleanWord}`;
      localMutationVersionRef.current += 1;

      setLookupItems((prev) => {
        const idx = prev.findIndex((item) => item.key === key);
        if (idx >= 0) {
          if (params.onlyIfMissing) return prev;
          const next = [...prev];
          const target = next[idx];
          next[idx] = {
            ...target,
            sentence: params.sentence || target.sentence,
            sentenceIndex: params.sentenceIndex,
            sourceId: params.sourceId,
            count: target.count + 1,
            startTime: params.startTime ?? target.startTime,
            endTime: params.endTime ?? target.endTime,
          };
          return next;
        }

        return [
          {
            key,
            kind,
            text: cleanWord,
            sentence: params.sentence || "",
            sentenceIndex: params.sentenceIndex,
            sourceId: params.sourceId,
            count: 1,
            startTime: params.startTime,
            endTime: params.endTime,
          },
          ...prev,
        ];
      });

      trackEvent({
        event_name: "study_lookup_add",
        module: "player",
        action: "add",
        source_type: sourceType,
        content_id: contentId,
        position_seconds: params.positionSeconds,
        attributes: {
          kind,
          sentence_index: params.sentenceIndex,
          source_id: params.sourceId,
        },
      });
    },
    [contentId, sourceType],
  );

  const trackUnclearMark = useCallback(
    (params: {
      sentence: string;
      sentenceIndex: number;
      sourceId: string;
      markedAtTime?: number;
      startTime: number;
      endTime: number;
      autoReplayCountUsed: number;
    }) => {
      const key = buildUnclearMarkKey({
        sentenceIndex: params.sentenceIndex,
        markedAtTime: params.markedAtTime,
        startTime: params.startTime,
      });
      const next: UnclearMarkItem = {
        key,
        sentence: params.sentence,
        sentenceIndex: params.sentenceIndex,
        sourceId: params.sourceId,
        markedAtTime: params.markedAtTime,
        startTime: params.startTime,
        endTime: params.endTime,
        markCount: 1,
        jumpCount: 0,
        lastMarkedAt: new Date().toISOString(),
        autoReplayCountUsed: params.autoReplayCountUsed,
      };

      let latestCount = 1;
      localMutationVersionRef.current += 1;
      setUnclearMarks((prev) => {
        const merged = mergeUnclearMark(prev, next);
        const found = merged.find((item) => item.key === key);
        latestCount = found?.markCount || 1;
        return merged;
      });

      trackEvent({
        event_name: "study_unclear_mark",
        module: "player",
        action: "add",
        source_type: sourceType,
        content_id: contentId,
        position_seconds: params.markedAtTime ?? params.startTime,
        attributes: {
          sentence_index: params.sentenceIndex,
          source_id: params.sourceId,
          marked_at_time: params.markedAtTime,
          start_time: params.startTime,
          end_time: params.endTime,
          auto_replay_count: params.autoReplayCountUsed,
          mark_count: latestCount,
        },
      });
    },
    [contentId, sourceType],
  );

  const toggleSentenceBookmark = useCallback(
    (params: {
      key: string;
      sentence: string;
      sentenceIndex: number;
      sourceId: string;
      startTime?: number;
      endTime?: number;
    }) => {
      const existed = bookmarkedSentences.some(
        (item) => item.key === params.key,
      );
      localMutationVersionRef.current += 1;
      setBookmarkedSentences((prev) => {
        const exists = prev.some((item) => item.key === params.key);
        if (exists) {
          return prev.filter((item) => item.key !== params.key);
        }
        return [
          {
            key: params.key,
            sentence: params.sentence,
            sentenceIndex: params.sentenceIndex,
            sourceId: params.sourceId,
            startTime: params.startTime,
            endTime: params.endTime,
          },
          ...prev,
        ];
      });

      trackEvent({
        event_name: "study_bookmark_toggle",
        module: "player",
        action: existed ? "remove" : "add",
        source_type: sourceType,
        content_id: contentId,
        attributes: {
          sentence_index: params.sentenceIndex,
          source_id: params.sourceId,
        },
      });
    },
    [bookmarkedSentences, contentId, sourceType],
  );

  const removeLookupItem = useCallback((key: string) => {
    localMutationVersionRef.current += 1;
    setLookupItems((prev) => prev.filter((item) => item.key !== key));
  }, []);

  const removeBookmarkedSentence = useCallback((key: string) => {
    localMutationVersionRef.current += 1;
    setBookmarkedSentences((prev) => prev.filter((item) => item.key !== key));
  }, []);

  const removeUnclearMark = useCallback((key: string) => {
    localMutationVersionRef.current += 1;
    setUnclearMarks((prev) => prev.filter((item) => item.key !== key));
  }, []);

  const incrementUnclearMarkJump = useCallback((key: string) => {
    localMutationVersionRef.current += 1;
    setUnclearMarks((prev) => incrementUnclearMarkJumpCount(prev, key));
  }, []);

  const clearAll = useCallback(() => {
    localMutationVersionRef.current += 1;
    setLookupItems([]);
    setBookmarkedSentences([]);
    setUnclearMarks([]);
  }, []);

  return {
    studyBasketScope,
    studyBasketHydrated,
    lookupItems,
    bookmarkedSentences,
    unclearMarks,
    trackLookup,
    trackUnclearMark,
    toggleSentenceBookmark,
    removeLookupItem,
    removeBookmarkedSentence,
    removeUnclearMark,
    incrementUnclearMarkJump,
    clearAll,
  };
};
