import { useCallback, useEffect, useMemo, useState } from "react";
import { apiGet, apiPut } from "../../api/auth";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import { trackEvent } from "../../utils/analyticsTracker";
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
}

export interface BookmarkedSentence {
  key: string;
  sentence: string;
  sentenceIndex: number;
  sourceId: string;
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

interface UseStudyBasketParams {
  sourceType: string | undefined;
  contentId: string | undefined;
}

export const useStudyBasket = ({
  sourceType,
  contentId,
}: UseStudyBasketParams) => {
  const [lookupItems, setLookupItems] = useState<LookupItem[]>([]);
  const [bookmarkedSentences, setBookmarkedSentences] = useState<
    BookmarkedSentence[]
  >([]);
  const [unclearMarks, setUnclearMarks] = useState<UnclearMark[]>([]);
  const [studyBasketHydrated, setStudyBasketHydrated] = useState(false);

  const studyBasketScope = useMemo(() => {
    if (!sourceType || !contentId) return null;
    if (sourceType !== "podcast" && sourceType !== "audiobook") return null;
    return {
      sourceType,
      contentId: String(contentId),
    };
  }, [sourceType, contentId]);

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
    if (!studyBasketScope) {
      setStudyBasketHydrated(false);
      setLookupItems([]);
      setBookmarkedSentences([]);
      setUnclearMarks([]);
      return;
    }

    let cancelled = false;
    setStudyBasketHydrated(false);

    const loadStudyBasket = async () => {
      let loaded = false;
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
        loaded = true;
      } catch (error) {
        if (cancelled) return;
        reportWebActionFailure(error, {
          operation: "study_basket.load",
          severity: "warning",
        });
      } finally {
        if (cancelled) return;
        setStudyBasketHydrated(loaded);
      }
    };

    void loadStudyBasket();
    return () => {
      cancelled = true;
    };
  }, [
    studyBasketScope,
    fromWireLookupItem,
    fromWireSentenceItem,
    fromWireUnclearMark,
  ]);

  useEffect(() => {
    if (!studyBasketScope || !studyBasketHydrated) return;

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
    }) => {
      const cleanWord = params.word.toLowerCase().trim();
      if (!cleanWord) return;

      const kind: "word" | "phrase" = cleanWord.includes(" ")
        ? "phrase"
        : "word";
      const key = `${kind}:${cleanWord}`;

      setLookupItems((prev) => {
        const idx = prev.findIndex((item) => item.key === key);
        if (idx >= 0) {
          const next = [...prev];
          const target = next[idx];
          next[idx] = {
            ...target,
            sentence: params.sentence || target.sentence,
            sentenceIndex: params.sentenceIndex,
            sourceId: params.sourceId,
            count: target.count + 1,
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
    }) => {
      const existed = bookmarkedSentences.some(
        (item) => item.key === params.key,
      );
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
    setLookupItems((prev) => prev.filter((item) => item.key !== key));
  }, []);

  const removeBookmarkedSentence = useCallback((key: string) => {
    setBookmarkedSentences((prev) => prev.filter((item) => item.key !== key));
  }, []);

  const removeUnclearMark = useCallback((key: string) => {
    setUnclearMarks((prev) => prev.filter((item) => item.key !== key));
  }, []);

  const incrementUnclearMarkJump = useCallback((key: string) => {
    setUnclearMarks((prev) => incrementUnclearMarkJumpCount(prev, key));
  }, []);

  const clearAll = useCallback(() => {
    setLookupItems([]);
    setBookmarkedSentences([]);
    setUnclearMarks([]);
  }, []);

  return {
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
