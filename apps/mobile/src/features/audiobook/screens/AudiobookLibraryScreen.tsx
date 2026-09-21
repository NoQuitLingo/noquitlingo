import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSegments } from "expo-router";
import {
  authFetch,
  audiobookApi,
  authService,
  type AudiobookLibraryItem,
} from "@lumoralingo/api";
import {
  createOfflineAudiobookBook,
  useAudiobookLibraryReadModel,
} from "@lumoralingo/shared";
import { useCurrentUser } from "@lumoralingo/store";
import { useQuery } from "@tanstack/react-query";
import { useI18n } from "@lumoralingo/i18n/react";
import { message } from "@lumoralingo/i18n";

import { confirmNativeDialog } from "../../../components/ui/nativeDialog";
import {
  showNativeNotice,
  showRefreshNotice,
} from "../../../components/ui/nativeNotice";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import { useManualRefresh } from "../../../hooks/useManualRefresh";
import { mobileRoutes } from "../../../navigation/routes";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";
import { useMobileContentUploadActions } from "../../content-upload/MobileContentUploadProvider";
import {
  AudiobookLibraryContent,
  AudiobookLibraryErrorState,
  AudiobookLibraryLoadingState,
} from "./AudiobookLibraryParts";
import { AudiobookAddSheet } from "./AudiobookAddSheet";
import { subscribeMobileAudiobookDownloads } from "../../../services/AudiobookDownloadService";
import { audiobookPlaybackService } from "../../../services/AudiobookPlaybackService";
import { audiobookProgressService } from "../../../services/AudiobookProgressService";
import { useAudiobookPlayback } from "../useAudiobookPlayback";
import { audiobookDownloadsQueryOptions } from "../audiobookOfflineQueries";

export default function AudiobookTabScreen() {
  const router = useRouter();
  const segments = useSegments();
  const { locale } = useI18n();
  const { chooseFiles } = useMobileContentUploadActions();
  const user = useCurrentUser();
  const playback = useAudiobookPlayback();
  const [addVisible, setAddVisible] = useState(false);
  const [downloadGeneration, setDownloadGeneration] = useState(0);
  const [menuBookId, setMenuBookId] = useState<string | null>(null);
  const [resolvingBookId, setResolvingBookId] = useState<string | null>(null);
  const playIntentRef = useRef(0);
  const unsubscribeFlightRef = useRef<object | null>(null);
  const { data, actions } = useAudiobookLibraryReadModel({
    cache: getMobileClientCache(),
    request: authFetch,
    locale,
  });
  const downloads = useQuery(
    audiobookDownloadsQueryOptions(undefined, downloadGeneration),
  );

  useEffect(
    () =>
      subscribeMobileAudiobookDownloads(() => {
        setDownloadGeneration((value) => value + 1);
      }),
    [],
  );

  useEffect(
    () => () => {
      playIntentRef.current += 1;
      unsubscribeFlightRef.current = null;
    },
    [],
  );

  const books = useMemo(() => {
    const byId = new Map(data.books.map((book) => [book.id, book]));
    const grouped = new Map<string, NonNullable<typeof downloads.data>>();
    for (const record of downloads.data ?? []) {
      const records = grouped.get(record.parentId) ?? [];
      records.push(record);
      grouped.set(record.parentId, records);
    }
    for (const [bookId, records] of grouped) {
      const first = records[0];
      if (!first) continue;
      const retainedCover = records.find(
        (record) => record.artworkStorageRef,
      )?.artworkStorageRef;
      const existing = byId.get(bookId);
      if (existing) {
        byId.set(bookId, {
          ...existing,
          cover_image_url: existing.cover_image_url || retainedCover || null,
          track_count:
            existing.track_count || first.chapterCount || records.length,
        });
        continue;
      }
      const retained: AudiobookLibraryItem = {
        id: bookId,
        title: first.parentTitle,
        author: first.creator ?? null,
        description: null,
        cover_image_url: retainedCover ?? null,
        track_count: first.chapterCount ?? records.length,
        transcript_status: records.every((record) => record.transcript)
          ? "completed"
          : "none",
        subscribed: false,
        feed_id: null,
        source_kind: "rss",
        provenance_label: "RSS",
      };
      byId.set(bookId, retained);
    }
    return [...byId.values()];
  }, [data.books, downloads.data]);

  const error = data.failure;
  const manualRefresh = useManualRefresh(
    actions.refresh,
    getMobileClientCache().getScope(),
    () => showRefreshNotice(message("common:refreshFailures.library")),
  );

  useEffect(() => {
    if (!error) return;
    reportMobileActionFailure(error, {
      operation: "audiobook.library.load",
    });
  }, [error]);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace(mobileRoutes.tabSources() as never);
  }, [router]);

  const openBook = useCallback(
    (book: AudiobookLibraryItem) => {
      setMenuBookId(null);
      router.push(mobileRoutes.audiobookDetail(book.id) as never);
    },
    [router],
  );

  const playBook = useCallback(
    async (book: AudiobookLibraryItem) => {
      setMenuBookId(null);
      const active = playback.activeBookId === book.id;
      if (active) {
        if (playback.isAudioPlaying || playback.isAudioBuffering) {
          await audiobookPlaybackService.pause();
          return;
        }
        await audiobookPlaybackService.resume();
        router.push(mobileRoutes.audiobookNowPlaying(book.id) as never);
        return;
      }

      const intent = ++playIntentRef.current;
      const runtimeCurrent = authService.captureRuntimeGuard();
      setResolvingBookId(book.id);
      try {
        const retainedBook = createOfflineAudiobookBook(
          book.id,
          (downloads.data ?? []).filter(
            (record) => record.parentId === book.id,
          ),
        );
        const [details, progress] = await Promise.all([
          audiobookApi.getBookDetails(book.id).catch((detailsError) => {
            if (retainedBook) return retainedBook;
            throw detailsError;
          }),
          audiobookProgressService.load({ bookId: book.id }),
        ]);
        if (intent !== playIntentRef.current || !runtimeCurrent()) return;
        const chapters = [...details.chapters].sort(
          (left, right) => left.display_order - right.display_order,
        );
        const chapter =
          chapters.find(
            (candidate) =>
              candidate.track_id === progress?.trackId &&
              candidate.availability === "available",
          ) ??
          chapters.find((candidate) => candidate.availability === "available");
        if (!chapter) throw new Error("No playable audiobook chapter");
        await audiobookPlaybackService.playBook({
          book: details,
          currentTrackId: chapter.track_id,
          playbackRate: playback.playbackRate,
          startPositionSeconds:
            progress?.trackId === chapter.track_id && !progress.conflict
              ? progress.positionSeconds
              : 0,
        });
        if (intent !== playIntentRef.current || !runtimeCurrent()) return;
        router.push(mobileRoutes.audiobookNowPlaying(book.id) as never);
      } catch (playError) {
        if (intent !== playIntentRef.current || !runtimeCurrent()) return;
        reportMobileActionFailure(playError, {
          operation: "audiobook.library.play",
        });
        showNativeNotice({
          message: message("content:audiobook.playFailed"),
          tone: "warning",
          dedupeKey: `audiobook-play-${book.id}`,
        });
      } finally {
        if (intent === playIntentRef.current) setResolvingBookId(null);
      }
    },
    [downloads.data, playback, router],
  );

  const requestUnsubscribe = useCallback(
    async (book: AudiobookLibraryItem) => {
      if (!book.feed_id || unsubscribeFlightRef.current) return;
      setMenuBookId(null);
      const confirmed = await confirmNativeDialog({
        title: message("content:audiobook.unsubscribeA11y", {
          title: book.title,
        }),
        message: message("content:audiobook.unsubscribeRetainsDownloads"),
        confirmLabel: message("content:audiobook.confirmUnsubscribe"),
        cancelLabel: message("common:actions.cancel"),
        role: "destructive",
        dedupeKey: `audiobook-unsubscribe-${book.feed_id}`,
      });
      if (!confirmed || unsubscribeFlightRef.current) return;

      const flight = {};
      const runtimeCurrent = authService.captureRuntimeGuard();
      unsubscribeFlightRef.current = flight;
      try {
        await audiobookApi.unsubscribeFeed(book.feed_id);
        if (!runtimeCurrent() || unsubscribeFlightRef.current !== flight)
          return;
        showNativeNotice({
          message: message("content:audiobook.unsubscribed", {
            title: book.title,
          }),
          tone: "success",
          dedupeKey: `audiobook-unsubscribed-${book.feed_id}`,
        });
        await actions.refresh();
      } catch (unsubscribeError) {
        if (!runtimeCurrent() || unsubscribeFlightRef.current !== flight)
          return;
        reportMobileActionFailure(unsubscribeError, {
          operation: "audiobook.library.unsubscribe",
        });
        showNativeNotice({
          message: message("content:audiobook.unsubscribeFailed"),
          tone: "warning",
          dedupeKey: `audiobook-unsubscribe-failed-${book.feed_id}`,
        });
      } finally {
        if (unsubscribeFlightRef.current === flight) {
          unsubscribeFlightRef.current = null;
        }
      }
    },
    [actions],
  );

  const showBack = segments[0] !== "(tabs)";

  if (data.isLoading && !data.hasContent && downloads.isLoading) {
    return <AudiobookLibraryLoadingState />;
  }

  if (error && books.length === 0) {
    return (
      <AudiobookLibraryErrorState
        onBack={showBack ? handleBack : undefined}
        onRetry={() => void actions.refresh()}
      />
    );
  }

  return (
    <>
      <AudiobookLibraryContent
        books={books}
        menuBookId={menuBookId}
        onAddAudiobook={user ? () => setAddVisible(true) : undefined}
        onBack={showBack ? handleBack : undefined}
        onOpenBook={openBook}
        onPlayBook={(book) => void playBook(book)}
        onRefresh={() => void manualRefresh.refresh()}
        onRequestUnsubscribe={(book) => void requestUnsubscribe(book)}
        onToggleMenu={setMenuBookId}
        playingBookId={playback.isAudioPlaying ? playback.activeBookId : null}
        refreshing={manualRefresh.refreshing}
        resolvingBookId={resolvingBookId}
      />
      <AudiobookAddSheet
        visible={addVisible}
        onAddFile={user ? chooseFiles : undefined}
        onClose={() => setAddVisible(false)}
        onSubscribed={() => {
          void actions.refresh();
        }}
      />
    </>
  );
}
