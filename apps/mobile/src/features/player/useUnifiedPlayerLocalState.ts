import { useEffect, useMemo, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";

import {
  migrateLegacyStorageKey,
  resolveScopedPersistenceKey,
} from "../../lib/persistenceScope";
import {
  parseStoredBookmarks,
  parseStoredStudyBasket,
  parseStoredUnclearMarks,
  STORAGE_PREFIX,
} from "./unifiedPlayerStorage";
import type {
  BookmarkedSentence,
  StudyBasketItem,
  UnifiedSourceType,
  UnclearMark,
} from "./unifiedPlayerTypes";

type PlayerStorageKeys = {
  unclear: string;
  basket: string;
  bookmarks: string;
};

export type UnifiedPlayerLocalState = {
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
};

export function useUnifiedPlayerLocalState({
  sourceType,
  contentId,
}: UseUnifiedPlayerLocalStateOptions): UnifiedPlayerLocalState {
  const [unclearMarks, setUnclearMarks] = useState<UnclearMark[]>([]);
  const [studyBasket, setStudyBasket] = useState<StudyBasketItem[]>([]);
  const [bookmarkedSentences, setBookmarkedSentences] = useState<
    BookmarkedSentence[]
  >([]);
  const [storageKeys, setStorageKeys] = useState<PlayerStorageKeys | null>(null);
  const [storageLoaded, setStorageLoaded] = useState(false);

  const storageScopeKey = useMemo(
    () => (sourceType && contentId ? `${sourceType}:${contentId}` : null),
    [contentId, sourceType],
  );

  useEffect(() => {
    let cancelled = false;

    setStorageKeys(null);
    setStorageLoaded(false);

    if (!storageScopeKey) {
      setUnclearMarks([]);
      setStudyBasket([]);
      setBookmarkedSentences([]);
      return () => {
        cancelled = true;
      };
    }

    void (async () => {
      const legacyUnclearKey = `${STORAGE_PREFIX}:unclear:${storageScopeKey}`;
      const legacyBasketKey = `${STORAGE_PREFIX}:basket:${storageScopeKey}`;
      const legacyBookmarkKey = `${STORAGE_PREFIX}:bookmarks:${storageScopeKey}`;

      const [unclearKey, basketKey, bookmarkKey] = await Promise.all([
        resolveScopedPersistenceKey(`${STORAGE_PREFIX}:unclear`, storageScopeKey),
        resolveScopedPersistenceKey(`${STORAGE_PREFIX}:basket`, storageScopeKey),
        resolveScopedPersistenceKey(
          `${STORAGE_PREFIX}:bookmarks`,
          storageScopeKey,
        ),
      ]);

      await Promise.all([
        migrateLegacyStorageKey(unclearKey, legacyUnclearKey),
        migrateLegacyStorageKey(basketKey, legacyBasketKey),
        migrateLegacyStorageKey(bookmarkKey, legacyBookmarkKey),
      ]);

      const [storedUnclear, storedBasket, storedBookmarks] = await Promise.all([
        AsyncStorage.getItem(unclearKey),
        AsyncStorage.getItem(basketKey),
        AsyncStorage.getItem(bookmarkKey),
      ]);

      if (cancelled) {
        return;
      }

      setStorageKeys({
        unclear: unclearKey,
        basket: basketKey,
        bookmarks: bookmarkKey,
      });
      setUnclearMarks(parseStoredUnclearMarks(storedUnclear));
      setStudyBasket(parseStoredStudyBasket(storedBasket));
      setBookmarkedSentences(parseStoredBookmarks(storedBookmarks));
      setStorageLoaded(true);
    })();

    return () => {
      cancelled = true;
    };
  }, [storageScopeKey]);

  useEffect(() => {
    if (!storageLoaded || !storageKeys) return;
    void AsyncStorage.setItem(
      storageKeys.unclear,
      JSON.stringify(unclearMarks),
    );
  }, [storageKeys, storageLoaded, unclearMarks]);

  useEffect(() => {
    if (!storageLoaded || !storageKeys) return;
    void AsyncStorage.setItem(storageKeys.basket, JSON.stringify(studyBasket));
  }, [storageKeys, storageLoaded, studyBasket]);

  useEffect(() => {
    if (!storageLoaded || !storageKeys) return;
    void AsyncStorage.setItem(
      storageKeys.bookmarks,
      JSON.stringify(bookmarkedSentences),
    );
  }, [bookmarkedSentences, storageKeys, storageLoaded]);

  return {
    unclearMarks,
    setUnclearMarks,
    studyBasket,
    setStudyBasket,
    bookmarkedSentences,
    setBookmarkedSentences,
  };
}
