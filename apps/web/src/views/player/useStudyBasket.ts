import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  authService,
  type StudyBasketLookupItem,
  type StudyBasketSentenceItem,
  type StudyBasketUnclearMarkItem,
} from "@lumoralingo/api";
import type { LearningLanguage } from "@lumoralingo/language-core";
import { apiGet, apiPut } from "../../api/auth";
import {
  buildAudiobookStudyScopeId,
  studyBasketLexicalIdentity,
  restoreStudyBasketLookup,
  buildAudiobookStudySourceId,
  type AudiobookStudyCollections,
  type AudiobookStudyIdentity,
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
  learningLanguage: LearningLanguage;
  canonicalText: string;
  transcriptRevision?: string | null;
  mediaRevision?: string | null;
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
  mediaRevision?: string | null;
  transcriptRevision?: string | null;
  key: string;
  sentence: string;
  sentenceIndex: number;
  sourceId: string;
  startTime?: number;
  endTime?: number;
}

export type UnclearMark = UnclearMarkItem;

interface StudyBasketApiResponse {
  lookup_items: StudyBasketLookupItemWire[];
  bookmarked_sentences: StudyBasketSentenceWire[];
  unclear_marks: StudyBasketUnclearMarkWire[];
}

type StudyBasketLookupItemWire = StudyBasketLookupItem;

type StudyBasketSentenceWire = StudyBasketSentenceItem;
type StudyBasketUnclearMarkWire = StudyBasketUnclearMarkItem;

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
  const reference = (item: BookmarkedSentence) => ({
    key: item.key,
    sentence: item.sentence,
    sentenceIndex: item.sentenceIndex,
    sourceId:
      item.sourceId ||
      buildAudiobookStudySourceId(identity, item.sentenceIndex),
    chapterId: identity.chapterId,
    mediaRevision:
      item.mediaRevision === undefined
        ? identity.mediaRevision
        : item.mediaRevision,
    transcriptRevision:
      item.transcriptRevision === undefined
        ? identity.transcriptRevision
        : item.transcriptRevision,
    startTime: Math.max(0, Number(item.startTime) || 0),
    endTime: Math.max(
      Math.max(0, Number(item.startTime) || 0),
      Number(item.endTime) || 0,
    ),
  });
  return {
    lookupItems: lookupItems.map((item) => ({
      ...reference(item),
      learningLanguage: item.learningLanguage,
      canonicalText: item.canonicalText,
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
  transcriptRevision?: string;
}

export const useStudyBasket = ({
  sourceType,
  contentId,
  audiobookIdentity = null,
  transcriptRevision = audiobookIdentity?.transcriptRevision ?? undefined,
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
      mediaRevision: item.media_revision,
      transcriptRevision: item.transcript_revision,
      startTime: item.start_time ?? undefined,
      endTime: item.end_time ?? undefined,
      sentence: item.sentence,
      sentenceIndex: item.sentence_index,
      sourceId: item.source_id,
    }),
    [],
  );

  const fromWireUnclearMark = useCallback(
    (item: StudyBasketUnclearMarkWire): UnclearMark => ({
      key: item.key,
      mediaRevision: item.media_revision,
      transcriptRevision: item.transcript_revision,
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
      autoReplayCountUsed: item.auto_replay_count_used ?? 2,
    }),
    [],
  );

  const toWireLookupItem = useCallback(
    (item: LookupItem): StudyBasketLookupItemWire => ({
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
      sentence_index: item.sentenceIndex,
      source_id: item.sourceId,
      count: item.count,
    }),
    [],
  );

  const toWireSentenceItem = useCallback(
    (item: BookmarkedSentence): StudyBasketSentenceWire => ({
      key: item.key,
      media_revision: item.mediaRevision,
      transcript_revision: item.transcriptRevision,
      start_time: item.startTime,
      end_time: item.endTime,
      sentence: item.sentence,
      sentence_index: item.sentenceIndex,
      source_id: item.sourceId,
    }),
    [],
  );

  const toWireUnclearMark = useCallback(
    (item: UnclearMark): StudyBasketUnclearMarkWire => ({
      key: item.key,
      media_revision: item.mediaRevision,
      transcript_revision: item.transcriptRevision,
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
          ? document.collections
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

    void loadStudyBasket().catch((error) => {
      if (!cancelled)
        reportWebActionFailure(error, {
          operation: "study_basket.load",
          severity: "warning",
        });
    });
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
            const next = document.collections;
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
      learningLanguage: LearningLanguage;
      transcriptRevision?: string | null;
      sentence: string;
      sentenceIndex: number;
      sourceId: string;
      positionSeconds?: number;
      startTime?: number;
      endTime?: number;
      onlyIfMissing?: boolean;
    }) => {
      const display = params.word.trim();
      if (!display) return;
      const identity = studyBasketLexicalIdentity(
        display,
        params.learningLanguage,
      );
      const { key, kind } = identity;
      const track = {
        transcriptRevision: params.transcriptRevision,
        mediaRevision: audiobookIdentity?.mediaRevision,
      };
      localMutationVersionRef.current += 1;

      setLookupItems((prev) => {
        const idx = prev.findIndex((item) => item.key === key);
        if (idx >= 0) {
          if (params.onlyIfMissing) return prev;
          const next = [...prev];
          const target = next[idx];
          next[idx] = {
            ...target,
            ...track,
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
            ...identity,
            ...track,
            text: display,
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
    [audiobookIdentity, contentId, sourceType],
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
        transcriptRevision,
        mediaRevision: audiobookIdentity?.mediaRevision,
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
    [audiobookIdentity, contentId, sourceType, transcriptRevision],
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
            transcriptRevision,
            mediaRevision: audiobookIdentity?.mediaRevision,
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
    [
      audiobookIdentity,
      bookmarkedSentences,
      contentId,
      sourceType,
      transcriptRevision,
    ],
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
