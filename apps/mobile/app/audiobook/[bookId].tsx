import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Image } from "expo-image";
import {
  Stack,
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ChevronLeft,
  Download,
  FileText,
  Headphones,
  ListMusic,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Rss,
  Trash2,
  X,
} from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  audiobookApi,
  type AudiobookBook,
  type AudiobookChapter,
  type AudiobookContentOrigin,
} from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  createOfflineAudiobookBook as createOfflineBook,
  type AudioDownloadTaskState,
  type LocalAudiobookProgressRecord,
} from "@lumoralingo/shared";

import { NativeBottomSheet } from "../../src/components/ui/NativeBottomSheet";
import { PlaybackSeekBar } from "../../src/features/player/PlaybackSeekBar";
import {
  PodcastPlaybackTransport,
  PodcastSkipButton,
} from "../../src/features/podcast/PodcastListenLayout";
import { useAudiobookPlayback } from "../../src/features/audiobook/useAudiobookPlayback";
import {
  audiobookDownloadService,
  subscribeMobileAudiobookDownloads,
} from "../../src/services/AudiobookDownloadService";
import { getApiBaseUrl } from "../../src/lib/platform-init";
import { audiobookProgressService } from "../../src/services/AudiobookProgressService";
import {
  captureMobileAudiobookTaskOwnerScope,
  registerMobileAudiobookTranscriptionTask,
} from "../../src/services/AudiobookBackgroundTaskService";
import { audiobookPlaybackService } from "../../src/services/AudiobookPlaybackService";
import { reportMobileActionFailure } from "../../src/utils/mobileActionFailure";
import { showNativeNotice } from "../../src/components/ui/nativeNotice";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";
import {
  audiobookDownloadsQueryOptions,
  audiobookProgressQueryOptions,
} from "../../src/features/audiobook/audiobookOfflineQueries";

const DOWNLOAD_CONCURRENCY = 2;
const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2] as const;

function formatProgressTime(seconds: number) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const remainder = safe % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
    : `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function absoluteMediaUrl(value: string) {
  if (/^[a-z][a-z\d+.-]*:/i.test(value)) return value;
  return `${getApiBaseUrl()}${value.startsWith("/") ? "" : "/"}${value}`;
}

function downloadStateLabel(
  downloaded: boolean,
  task: AudioDownloadTaskState | undefined,
  t: ReturnType<typeof useI18n>["t"],
) {
  if (downloaded) return t("content:audiobook.downloaded");
  if (task?.status === "preparing") {
    return t("content:audiobook.preparingDownload");
  }
  if (task?.status === "downloading") {
    return t("content:audiobook.downloading");
  }
  if (task?.status === "failed") {
    return t("content:audiobook.downloadFailed");
  }
  return t("content:audiobook.notDownloaded");
}

export default function AudiobookBookScreen() {
  const { bookId: rawBookId, track: rawTrack } = useLocalSearchParams<{
    bookId?: string | string[];
    track?: string | string[];
  }>();
  const bookId = Array.isArray(rawBookId) ? rawBookId[0] : rawBookId;
  const requestedTrack = Number(
    Array.isArray(rawTrack) ? rawTrack[0] : rawTrack,
  );
  const router = useRouter();
  const queryClient = useQueryClient();
  const { formatter, t } = useI18n();
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const [chapterIndex, setChapterIndex] = useState(
    Number.isSafeInteger(requestedTrack) && requestedTrack >= 0
      ? requestedTrack
      : 0,
  );
  const [chaptersOpen, setChaptersOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<
    "unsubscribe" | "remove" | null
  >(null);
  const [downloadGeneration, setDownloadGeneration] = useState(0);
  const [downloadTasks, setDownloadTasks] = useState<
    Record<string, AudioDownloadTaskState>
  >({});
  const [transcribingTracks, setTranscribingTracks] = useState<Set<string>>(
    () => new Set(),
  );
  const [playbackStarting, setPlaybackStarting] = useState(false);
  const initialResumeRef = useRef(0);
  const audiobookPlayback = useAudiobookPlayback();

  const downloadsQuery = useQuery({
    ...audiobookDownloadsQueryOptions(bookId, downloadGeneration),
    enabled: Boolean(bookId),
  });

  useEffect(
    () =>
      subscribeMobileAudiobookDownloads(() => {
        setDownloadGeneration((value) => value + 1);
      }),
    [],
  );

  const bookQuery = useQuery({
    queryKey: ["audiobook-book-details", bookId],
    queryFn: ({ signal }) => audiobookApi.getBookDetails(bookId!, { signal }),
    enabled: Boolean(bookId),
    retry: 1,
  });
  const offlineBook = useMemo(
    () =>
      bookId ? createOfflineBook(bookId, downloadsQuery.data ?? []) : null,
    [bookId, downloadsQuery.data],
  );
  const book = bookQuery.data ?? offlineBook;
  const isRss = book?.source_kind === "rss" || bookId?.startsWith("rss-");
  // Mobile books are backend/account content even when they are managed uploads;
  // only Desktop's device-local catalog uses the local progress plane.
  const origin: AudiobookContentOrigin = "remote";
  const downloadsByTrack = useMemo(
    () =>
      new Map(
        (downloadsQuery.data ?? []).map((record) => [
          record.resourceId,
          record,
        ]),
      ),
    [downloadsQuery.data],
  );
  const chapters = useMemo(
    () =>
      [...(book?.chapters ?? [])].sort(
        (left, right) => left.display_order - right.display_order,
      ),
    [book?.chapters],
  );
  const currentChapter = useMemo(
    () =>
      chapters.find((chapter) => chapter.track_index === chapterIndex) ??
      chapters.find((chapter) => chapter.availability === "available") ??
      null,
    [chapterIndex, chapters],
  );

  const progressQuery = useQuery({
    ...audiobookProgressQueryOptions(bookId ?? "", origin),
    enabled: Boolean(bookId && book),
  });
  const progressRecord = progressQuery.data ?? null;

  useFocusEffect(
    useCallback(() => {
      if (!bookId) return undefined;
      let active = true;
      void audiobookProgressService.reconcileNativeSnapshots().finally(() => {
        if (!active) return;
        void queryClient.invalidateQueries({
          queryKey: ["audiobook-progress", bookId, origin],
        });
      });
      return () => {
        active = false;
      };
    }, [bookId, origin, queryClient]),
  );

  useEffect(() => {
    if (
      audiobookPlayback.activeBookId === bookId &&
      audiobookPlayback.currentTrackIndex != null
    ) {
      setChapterIndex(audiobookPlayback.currentTrackIndex);
      initialResumeRef.current = 0;
      return;
    }
    if (!progressRecord) return;
    const explicitTrack =
      Number.isSafeInteger(requestedTrack) && requestedTrack >= 0
        ? requestedTrack
        : null;
    const selectedTrack = explicitTrack ?? progressRecord.trackIndex;
    if (explicitTrack === null) setChapterIndex(selectedTrack);
    initialResumeRef.current =
      selectedTrack === progressRecord.trackIndex && !progressRecord.conflict
        ? progressRecord.positionSeconds
        : 0;
  }, [
    audiobookPlayback.activeBookId,
    audiobookPlayback.currentTrackIndex,
    bookId,
    progressRecord,
    requestedTrack,
  ]);

  const currentDownload = currentChapter
    ? downloadsByTrack.get(currentChapter.track_id)
    : undefined;

  useEffect(() => {
    if (audiobookPlayback.errorCode === "next_chapter_offline")
      showNativeNotice({
        message: t("content:audiobook.nextChapterOffline"),
        tone: "warning",
        dedupeKey: "audiobook-next-chapter-offline",
      });
  }, [audiobookPlayback.errorCode, t]);

  const startChapterPlayback = useCallback(
    async (chapter: AudiobookChapter, positionSeconds = 0) => {
      setPlaybackStarting(true);
      try {
        if (!book) return;
        await audiobookPlaybackService.playBook({
          book,
          currentTrackId: chapter.track_id,
          playbackRate: audiobookPlayback.playbackRate,
          startPositionSeconds: Math.max(0, positionSeconds),
        });
        initialResumeRef.current = 0;
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "audiobook.playback.start",
        });
        showNativeNotice({
          message: t("content:audiobook.playFailed"),
          tone: "warning",
          dedupeKey: "audiobook-playback-unavailable",
        });
      } finally {
        setPlaybackStarting(false);
      }
    },
    [audiobookPlayback.playbackRate, book, t],
  );

  const playbackOwnsBook = audiobookPlayback.activeBookId === bookId;
  const playbackOwnsChapter =
    playbackOwnsBook &&
    audiobookPlayback.currentTrackId === currentChapter?.track_id;
  const currentAudioSeconds = playbackOwnsBook
    ? audiobookPlayback.audioPositionMillis / 1000
    : 0;
  const totalAudioSeconds = playbackOwnsBook
    ? audiobookPlayback.audioDurationMillis / 1000
    : Math.max(0, currentChapter?.duration_seconds ?? 0);
  const toggleAudioPlay = useCallback(async () => {
    if (!currentChapter) return;
    if (playbackOwnsChapter && audiobookPlayback.isAudioReady) {
      if (audiobookPlayback.isAudioPlaying) {
        await audiobookPlaybackService.pause();
      } else {
        await audiobookPlaybackService.resume();
      }
      return;
    }
    const resumePosition =
      progressRecord?.trackId === currentChapter.track_id &&
      !progressRecord.conflict
        ? progressRecord.positionSeconds
        : initialResumeRef.current;
    await startChapterPlayback(currentChapter, resumePosition);
  }, [
    audiobookPlayback.isAudioPlaying,
    audiobookPlayback.isAudioReady,
    currentChapter,
    playbackOwnsChapter,
    progressRecord,
    startChapterPlayback,
  ]);
  const player = {
    audioDurationMillis: Math.max(1, totalAudioSeconds * 1000),
    audioPositionMillis: Math.max(0, currentAudioSeconds * 1000),
    currentAudioSeconds,
    isAudioBuffering:
      playbackStarting ||
      (playbackOwnsBook && audiobookPlayback.isAudioBuffering),
    isAudioPlaying: playbackOwnsChapter && audiobookPlayback.isAudioPlaying,
    seekAudio: (seconds: number) => audiobookPlaybackService.seek(seconds),
    toggleAudioPlay,
    totalAudioSeconds,
  };

  useEffect(() => {
    if (
      playbackOwnsBook &&
      audiobookPlayback.currentTrackIndex != null &&
      audiobookPlayback.currentTrackIndex !== chapterIndex
    ) {
      setChapterIndex(audiobookPlayback.currentTrackIndex);
    }
  }, [audiobookPlayback.currentTrackIndex, chapterIndex, playbackOwnsBook]);

  const chooseChapter = useCallback(
    async (chapter: AudiobookChapter, autoplay = false) => {
      if (playbackOwnsBook) await audiobookPlaybackService.checkpoint();
      initialResumeRef.current = 0;
      setChapterIndex(chapter.track_index);
      setChaptersOpen(false);
      if (autoplay) await startChapterPlayback(chapter, 0);
    },
    [playbackOwnsBook, startChapterPlayback],
  );

  const startChapterDownload = useCallback(
    async (chapter: AudiobookChapter) => {
      if (!book || !bookQuery.data) return;
      try {
        await audiobookDownloadService.downloadChapter({
          book: bookQuery.data,
          chapter,
          onProgress: (task) =>
            setDownloadTasks((current) => ({
              ...current,
              [chapter.track_id]: task,
            })),
        });
        setDownloadTasks((current) => {
          const next = { ...current };
          delete next[chapter.track_id];
          return next;
        });
        setDownloadGeneration((value) => value + 1);
      } catch (error) {
        if ((error as { name?: string }).name === "AbortError") return;
        reportMobileActionFailure(error, {
          operation: "audiobook.download.chapter",
        });
        setDownloadTasks((current) => ({
          ...current,
          [chapter.track_id]: {
            resourceId: chapter.track_id,
            status: "failed",
            receivedBytes: current[chapter.track_id]?.receivedBytes ?? 0,
            totalBytes: chapter.file_size_bytes,
            errorCode: "download_failed",
          },
        }));
        showNativeNotice({
          message: t("content:audiobook.downloadFailed"),
          tone: "warning",
          dedupeKey: `audiobook-download-${chapter.track_id}`,
        });
      }
    },
    [book, bookQuery.data, t],
  );

  const activeDownloadIds = Object.entries(downloadTasks)
    .filter(
      ([, task]) =>
        task.status === "preparing" || task.status === "downloading",
    )
    .map(([trackId]) => trackId);
  const startBookDownload = useCallback(async () => {
    if (!bookQuery.data) return;
    const pending = chapters.filter(
      (chapter) =>
        chapter.availability === "available" &&
        !downloadsByTrack.has(chapter.track_id),
    );
    let cursor = 0;
    const worker = async () => {
      while (cursor < pending.length) {
        const chapter = pending[cursor++];
        await startChapterDownload(chapter);
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.min(DOWNLOAD_CONCURRENCY, pending.length) },
        worker,
      ),
    );
  }, [bookQuery.data, chapters, downloadsByTrack, startChapterDownload]);

  const handleTranscript = useCallback(
    async (chapter: AudiobookChapter) => {
      if (!bookId) return;
      if (chapter.transcript_status === "ready") {
        router.push(
          `/player/audiobook/${encodeURIComponent(bookId)}?track=${chapter.track_index}`,
        );
        setChaptersOpen(false);
        return;
      }
      setTranscribingTracks((current) =>
        new Set(current).add(chapter.track_id),
      );
      try {
        const taskOwnerScope = await captureMobileAudiobookTaskOwnerScope();
        if (isRss) {
          await audiobookApi.transcribeTrack(bookId, chapter.track_id);
        } else {
          await audiobookApi.transcribe(bookId, chapter.track_index);
        }
        if (bookQuery.data) {
          await registerMobileAudiobookTranscriptionTask(
            taskOwnerScope,
            bookQuery.data,
            chapter,
          );
        }
        showNativeNotice({
          message: t("content:audiobook.transcriptionBackground"),
          tone: "success",
          dedupeKey: `audiobook-transcript-${chapter.track_id}`,
        });
        await queryClient.invalidateQueries({
          queryKey: ["audiobook-book-details", bookId],
        });
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "audiobook.transcription.start",
        });
        showNativeNotice({
          message: t("content:audiobook.transcriptionFailedMessage"),
          tone: "warning",
          dedupeKey: `audiobook-transcript-failed-${chapter.track_id}`,
        });
      } finally {
        setTranscribingTracks((current) => {
          const next = new Set(current);
          next.delete(chapter.track_id);
          return next;
        });
      }
    },
    [bookId, bookQuery.data, isRss, queryClient, router, t],
  );

  const chooseProgressConflict = useCallback(
    async (choice: "device" | "server") => {
      if (!progressRecord?.conflict) return;
      const resolved = await audiobookProgressService.resolveConflict({
        record: progressRecord,
        choice,
      });
      queryClient.setQueryData<LocalAudiobookProgressRecord | null>(
        ["audiobook-progress", bookId, origin],
        resolved,
      );
      const selected =
        choice === "server" ? progressRecord.conflict.server : resolved;
      setChapterIndex(selected.trackIndex);
      const selectedChapter =
        chapters.find((chapter) => chapter.track_id === selected.trackId) ??
        chapters.find((chapter) => chapter.track_index === selected.trackIndex);
      if (!selectedChapter) return;
      if (
        playbackOwnsBook &&
        audiobookPlayback.currentTrackId === selectedChapter.track_id
      ) {
        await audiobookPlaybackService.seek(selected.positionSeconds);
      } else {
        await startChapterPlayback(selectedChapter, selected.positionSeconds);
      }
    },
    [
      audiobookPlayback.currentTrackId,
      bookId,
      chapters,
      origin,
      playbackOwnsBook,
      progressRecord,
      queryClient,
      startChapterPlayback,
    ],
  );

  useEffect(() => {
    if (
      !bookQuery.data?.chapters.some((chapter) =>
        ["preparing", "queued", "generating"].includes(
          chapter.transcript_status,
        ),
      )
    ) {
      return;
    }
    const timer = setInterval(
      () =>
        void queryClient.invalidateQueries({
          queryKey: ["audiobook-book-details", bookId],
        }),
      4000,
    );
    return () => clearInterval(timer);
  }, [bookId, bookQuery.data?.chapters, queryClient]);

  if (!bookId) return null;
  if (!book && (bookQuery.isLoading || downloadsQuery.isLoading)) {
    return (
      <SafeAreaView
        className="flex-1 items-center justify-center bg-surface-canvas"
        style={{ backgroundColor: colors.surface.canvas }}
      >
        <Stack.Screen options={{ headerShown: false }} />
        <ActivityIndicator color={colors.action.primaryBg} size="large" />
      </SafeAreaView>
    );
  }
  if (!book) {
    return (
      <SafeAreaView
        className="flex-1 items-center justify-center bg-surface-canvas px-6"
        style={{ backgroundColor: colors.surface.canvas }}
      >
        <Stack.Screen options={{ headerShown: false }} />
        <Text className="text-text-primary text-lg font-bold text-center">
          {t("content:audiobook.readerUnavailable")}
        </Text>
        <Text className="mt-2 text-text-muted text-center">
          {t("content:audiobook.openFailed")}
        </Text>
        <TouchableOpacity
          className="mt-5 min-h-11 rounded-xl bg-action-primary-bg px-5 items-center justify-center"
          onPress={() => void bookQuery.refetch()}
        >
          <Text className="text-text-inverse font-bold">
            {t("common:actions.retry")}
          </Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  const coverSource =
    currentDownload?.artworkStorageRef ??
    downloadsQuery.data?.find((record) => record.artworkStorageRef)
      ?.artworkStorageRef ??
    (book.cover_image_url ? absoluteMediaUrl(book.cover_image_url) : null);
  const downloadedCount = downloadsQuery.data?.length ?? 0;
  const allDownloaded =
    chapters.length > 0 &&
    chapters.every((chapter) => downloadsByTrack.has(chapter.track_id));
  const batchActive = activeDownloadIds.length > 0;

  return (
    <SafeAreaView
      className="flex-1 bg-surface-canvas"
      style={{ backgroundColor: colors.surface.canvas }}
    >
      <Stack.Screen options={{ headerShown: false }} />
      <View
        className="h-14 flex-row items-center border-b border-border-default px-3"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity
          accessibilityLabel={t("content:audiobook.backToAudiobooks")}
          onPress={() => router.back()}
          className="min-h-11 min-w-11 items-center justify-center"
        >
          <ChevronLeft size={24} color={colors.text.primary} />
        </TouchableOpacity>
        <Text
          className="flex-1 text-text-primary text-base font-bold"
          numberOfLines={1}
        >
          {book.title}
        </Text>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={t("content:audiobook.chapters")}
          onPress={() => setChaptersOpen(true)}
          className="min-h-11 flex-row items-center justify-center gap-2 rounded-xl border border-border-default px-3"
          style={nativeWindFallbacks.borderDefault}
        >
          <ListMusic size={17} color={colors.text.secondary} />
          <Text className="text-text-secondary text-sm font-bold">
            {t("content:audiobook.chapters")}
          </Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        className="flex-1"
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        {coverSource ? (
          <Image
            source={coverSource}
            contentFit="contain"
            transition={120}
            style={[
              styles.cover,
              {
                backgroundColor: colors.surface.card,
                borderColor: colors.border.default,
              },
            ]}
          />
        ) : (
          <View
            style={[
              styles.cover,
              styles.coverPlaceholder,
              {
                backgroundColor: colors.surface.card,
                borderColor: colors.border.default,
              },
            ]}
          >
            <Headphones size={58} color={colors.text.muted} />
          </View>
        )}
        <View className="mt-5 flex-row items-center justify-center gap-2">
          {isRss ? <Rss size={14} color={colors.text.muted} /> : null}
          <Text className="text-text-muted text-xs font-bold uppercase tracking-wider">
            {book.provenance_label || t("content:audiobook.singular")}
          </Text>
        </View>
        <Text className="mt-2 text-text-primary text-3xl font-bold text-center">
          {book.title}
        </Text>
        {book.author ? (
          <Text className="mt-2 text-text-secondary text-base text-center">
            {book.author}
          </Text>
        ) : null}
        {currentChapter ? (
          <Text className="mt-4 text-text-secondary text-sm font-bold text-center">
            {currentChapter.title} ·{" "}
            {formatter.formatNumber(currentChapter.display_order + 1)} /{" "}
            {formatter.formatNumber(chapters.length)}
          </Text>
        ) : null}

        <View
          testID="audiobook-book-actions"
          className="mt-6 min-h-12 flex-row flex-wrap items-center justify-center gap-2"
        >
          {isRss && book.subscribed !== false && book.feed_id ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={t("content:audiobook.unsubscribe")}
              className={`h-11 min-w-24 items-center justify-center rounded-xl border px-3 ${
                confirmation === "unsubscribe"
                  ? "border-action-destructive-bg"
                  : "border-border-default"
              }`}
              style={
                confirmation === "unsubscribe"
                  ? nativeWindFallbacks.borderDestructive
                  : nativeWindFallbacks.borderDefault
              }
              onPress={() => {
                if (confirmation !== "unsubscribe") {
                  setConfirmation("unsubscribe");
                  return;
                }
                void audiobookApi
                  .unsubscribeFeed(book.feed_id!)
                  .then(() =>
                    queryClient.invalidateQueries({
                      queryKey: ["audiobook-book-details", bookId],
                    }),
                  )
                  .finally(() => setConfirmation(null));
              }}
            >
              <Text
                className={`text-sm font-bold ${
                  confirmation === "unsubscribe"
                    ? "text-action-destructive-bg"
                    : "text-text-secondary"
                }`}
              >
                {confirmation === "unsubscribe"
                  ? t("content:audiobook.confirmUnsubscribe")
                  : t("content:audiobook.subscribed")}
              </Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={t(
              player.isAudioPlaying
                ? "content:audiobook.pauseAudiobook"
                : "content:audiobook.playAudiobook",
            )}
            disabled={!currentChapter || player.isAudioBuffering}
            onPress={() => void player.toggleAudioPlay()}
            className="h-11 w-11 items-center justify-center rounded-xl bg-action-primary-bg disabled:opacity-50"
          >
            {player.isAudioBuffering ? (
              <ActivityIndicator color={colors.text.inverse} />
            ) : player.isAudioPlaying ? (
              <Pause size={21} color={colors.text.inverse} />
            ) : (
              <Play size={21} color={colors.text.inverse} />
            )}
          </TouchableOpacity>
          {isRss && bookQuery.data ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={
                batchActive
                  ? t("common:actions.cancel")
                  : t("content:audiobook.downloadBook")
              }
              disabled={!batchActive && allDownloaded}
              onPress={() => {
                if (batchActive) {
                  void Promise.all(
                    activeDownloadIds.map((trackId) =>
                      audiobookDownloadService.cancel(book.id, trackId),
                    ),
                  ).then(() => setDownloadTasks({}));
                } else {
                  void startBookDownload();
                }
              }}
              className="h-11 w-11 items-center justify-center rounded-xl border border-border-default disabled:opacity-40"
              style={nativeWindFallbacks.borderDefault}
            >
              {batchActive ? (
                <X size={20} color={colors.text.secondary} />
              ) : (
                <Download size={20} color={colors.text.secondary} />
              )}
            </TouchableOpacity>
          ) : null}
          {isRss && downloadedCount > 0 ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={t("content:audiobook.removeDownloads")}
              onPress={() => {
                if (confirmation !== "remove") {
                  setConfirmation("remove");
                  return;
                }
                void (
                  playbackOwnsBook
                    ? audiobookPlaybackService.stop()
                    : Promise.resolve()
                )
                  .then(() => audiobookDownloadService.removeBook(book.id))
                  .then(() => setDownloadGeneration((value) => value + 1))
                  .finally(() => setConfirmation(null));
              }}
              className={`h-11 min-w-11 items-center justify-center rounded-xl border px-3 ${
                confirmation === "remove"
                  ? "border-action-destructive-bg"
                  : "border-border-default"
              }`}
              style={
                confirmation === "remove"
                  ? nativeWindFallbacks.borderDestructive
                  : nativeWindFallbacks.borderDefault
              }
            >
              {confirmation === "remove" ? (
                <Text className="text-action-destructive-bg text-sm font-bold">
                  {t("content:audiobook.confirmRemoveDownloads")}
                </Text>
              ) : (
                <Trash2 size={20} color={colors.text.secondary} />
              )}
            </TouchableOpacity>
          ) : null}
        </View>
        {confirmation ? (
          <Text className="mt-2 px-5 text-text-muted text-xs text-center">
            {confirmation === "unsubscribe"
              ? t("content:audiobook.unsubscribeRetainsDownloads")
              : t("content:audiobook.removeRetainsLearning")}
          </Text>
        ) : null}
        {progressRecord?.conflict ? (
          <View
            accessibilityLiveRegion="polite"
            className="mt-4 w-full max-w-xl rounded-2xl border border-status-warning-fg bg-surface-card p-4"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-primary text-sm font-bold">
              {t("content:audiobook.progressConflictTitle")}
            </Text>
            <Text className="mt-1 text-text-secondary text-xs">
              {t("content:audiobook.progressConflictDescription")}
            </Text>
            <View className="mt-3 flex-row flex-wrap gap-2">
              <Pressable
                accessibilityRole="button"
                onPress={() => void chooseProgressConflict("device")}
                className="min-h-11 justify-center rounded-xl bg-action-primary-bg px-3"
              >
                <Text className="text-text-inverse text-sm font-bold">
                  {t("content:audiobook.useDevicePosition", {
                    position: formatProgressTime(
                      progressRecord.positionSeconds,
                    ),
                  })}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => void chooseProgressConflict("server")}
                className="min-h-11 justify-center rounded-xl border border-border-default px-3"
                style={nativeWindFallbacks.borderDefault}
              >
                <Text className="text-text-primary text-sm font-bold">
                  {t("content:audiobook.useSyncedPosition", {
                    position: formatProgressTime(
                      progressRecord.conflict.server.positionSeconds,
                    ),
                  })}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}
        {book.description ? (
          <Text className="mt-6 max-w-xl text-text-secondary text-sm leading-6 text-center">
            {book.description}
          </Text>
        ) : null}
      </ScrollView>

      <View
        className="border-t border-border-default bg-surface-card px-4 pb-3 pt-3"
        style={nativeWindFallbacks.borderTopDefault}
      >
        <Text
          className="mb-2 text-text-primary text-sm font-bold"
          numberOfLines={1}
        >
          {currentChapter?.title ?? book.title}
        </Text>
        <PlaybackSeekBar
          accessibilityLabel={t("content:audiobook.seek")}
          durationMillis={player.audioDurationMillis}
          onSeek={(millis) => {
            void player.seekAudio(millis / 1000);
          }}
          positionMillis={player.audioPositionMillis}
          syncBlocked={player.isAudioBuffering}
          testIDPrefix="audiobook-book-seek"
        />
        <View className="mb-1 flex-row justify-between">
          <Text className="text-text-muted text-xs">
            {formatter.formatDuration(Math.floor(player.currentAudioSeconds), {
              maxUnits: 2,
              unitDisplay: "narrow",
            })}
          </Text>
          <Text className="text-text-muted text-xs">
            {formatter.formatDuration(Math.floor(player.totalAudioSeconds), {
              maxUnits: 2,
              unitDisplay: "narrow",
            })}
          </Text>
        </View>
        <PodcastPlaybackTransport>
          <PodcastSkipButton
            direction="back"
            label={t("content:audiobook.skipBack")}
            onPress={() => {
              void player.seekAudio(player.currentAudioSeconds - 10);
            }}
          />
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={t(
              player.isAudioPlaying
                ? "content:audiobook.pauseAudiobook"
                : "content:audiobook.playAudiobook",
            )}
            disabled={!currentChapter || player.isAudioBuffering}
            onPress={() => void player.toggleAudioPlay()}
            className="h-14 w-14 items-center justify-center rounded-full bg-action-primary-bg disabled:opacity-50"
          >
            {player.isAudioBuffering ? (
              <ActivityIndicator color={colors.text.inverse} />
            ) : player.isAudioPlaying ? (
              <Pause size={28} color={colors.text.inverse} />
            ) : (
              <Play size={28} color={colors.text.inverse} />
            )}
          </TouchableOpacity>
          <PodcastSkipButton
            direction="forward"
            label={t("content:audiobook.skipForward")}
            onPress={() => {
              void player.seekAudio(player.currentAudioSeconds + 15);
            }}
          />
        </PodcastPlaybackTransport>
        <View className="mt-2 flex-row justify-center">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("content:audiobook.playbackSpeed")}
            onPress={() => {
              const currentIndex = PLAYBACK_RATES.findIndex(
                (rate) => rate === audiobookPlayback.playbackRate,
              );
              const next =
                PLAYBACK_RATES[(currentIndex + 1) % PLAYBACK_RATES.length];
              audiobookPlaybackService.setPlaybackRate(next);
            }}
            className="min-h-11 min-w-16 items-center justify-center rounded-xl border border-border-default px-3"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-secondary text-sm font-bold">
              {audiobookPlayback.playbackRate}×
            </Text>
          </Pressable>
        </View>
      </View>

      <NativeBottomSheet
        visible={chaptersOpen}
        onDismiss={() => setChaptersOpen(false)}
        snapPoints={["94%"]}
        showDragIndicator
        testID="audiobook-chapters-sheet"
      >
        <View
          className="flex-row items-center border-b border-border-default px-4 pb-3"
          style={nativeWindFallbacks.borderBottomDefault}
        >
          <View className="flex-1">
            <Text className="text-text-primary text-lg font-bold">
              {t("content:audiobook.chapters")}
            </Text>
            <Text className="mt-0.5 text-text-muted text-xs">
              {t("content:audiobook.downloadCoverage", {
                completed: formatter.formatNumber(downloadedCount),
                total: formatter.formatNumber(chapters.length),
              })}
            </Text>
          </View>
          <TouchableOpacity
            accessibilityLabel={t("content:audiobook.closeChapters")}
            onPress={() => setChaptersOpen(false)}
            className="h-11 w-11 items-center justify-center"
          >
            <X size={22} color={colors.text.secondary} />
          </TouchableOpacity>
        </View>
        <FlatList
          data={chapters}
          keyExtractor={(chapter) => chapter.track_id}
          contentContainerStyle={styles.chapterList}
          renderItem={({ item: chapter }) => {
            const downloaded = downloadsByTrack.has(chapter.track_id);
            const task = downloadTasks[chapter.track_id];
            const pending =
              task?.status === "preparing" || task?.status === "downloading";
            const transcribing =
              transcribingTracks.has(chapter.track_id) ||
              ["preparing", "queued", "generating"].includes(
                chapter.transcript_status,
              );
            return (
              <View
                style={[
                  styles.chapterRow,
                  {
                    borderBottomColor: colors.border.default,
                    backgroundColor:
                      chapter.track_id === currentChapter?.track_id
                        ? colors.surface.subtle
                        : colors.surface.card,
                  },
                ]}
              >
                <Pressable
                  accessibilityRole="button"
                  disabled={chapter.availability !== "available"}
                  onPress={() => void chooseChapter(chapter, true)}
                  style={styles.chapterMain}
                >
                  <View style={styles.chapterPlayIcon}>
                    {chapter.track_id === currentChapter?.track_id &&
                    player.isAudioPlaying ? (
                      <Pause size={17} color={colors.text.secondary} />
                    ) : (
                      <Play size={17} color={colors.text.secondary} />
                    )}
                  </View>
                  <View style={styles.chapterCopy}>
                    <Text
                      className="text-text-primary text-sm font-bold"
                      numberOfLines={2}
                    >
                      {formatter.formatNumber(chapter.display_order + 1)} ·{" "}
                      {chapter.title}
                    </Text>
                    <Text
                      className="mt-1 text-text-muted text-xs"
                      numberOfLines={2}
                    >
                      {downloadStateLabel(downloaded, task, t)} ·{" "}
                      {chapter.transcript_status === "ready"
                        ? t("content:audiobook.transcriptReady")
                        : chapter.transcript_status === "failed"
                          ? t(
                              "content:audiobook.transcriptFailedAudioAvailable",
                            )
                          : t("content:audiobook.transcriptMissing")}
                    </Text>
                  </View>
                </Pressable>
                <View style={styles.chapterActions}>
                  {isRss && bookQuery.data ? (
                    downloaded ? (
                      <TouchableOpacity
                        accessibilityRole="button"
                        accessibilityLabel={t(
                          "content:audiobook.removeChapterDownload",
                          { title: chapter.title },
                        )}
                        className="h-11 w-11 items-center justify-center rounded-xl border border-border-default"
                        style={nativeWindFallbacks.borderDefault}
                        onPress={() =>
                          void audiobookDownloadService
                            .remove(book.id, chapter.track_id)
                            .then(() =>
                              setDownloadGeneration((value) => value + 1),
                            )
                        }
                      >
                        <Check size={19} color={colors.status.successFg} />
                      </TouchableOpacity>
                    ) : (
                      <TouchableOpacity
                        accessibilityRole="button"
                        accessibilityLabel={
                          task?.status === "failed"
                            ? t("content:audiobook.retryChapterDownload", {
                                title: chapter.title,
                              })
                            : t("content:audiobook.downloadChapter", {
                                title: chapter.title,
                              })
                        }
                        disabled={pending}
                        className="h-11 w-11 items-center justify-center rounded-xl border border-border-default disabled:opacity-50"
                        style={nativeWindFallbacks.borderDefault}
                        onPress={() => void startChapterDownload(chapter)}
                      >
                        {pending ? (
                          <Loader2 size={19} color={colors.text.secondary} />
                        ) : task?.status === "failed" ? (
                          <RefreshCw size={19} color={colors.text.secondary} />
                        ) : (
                          <Download size={19} color={colors.text.secondary} />
                        )}
                      </TouchableOpacity>
                    )
                  ) : null}
                  <TouchableOpacity
                    accessibilityRole="button"
                    disabled={transcribing}
                    className="h-11 min-w-40 flex-row items-center justify-center gap-2 rounded-xl border border-border-default px-3 disabled:opacity-50"
                    style={nativeWindFallbacks.borderDefault}
                    onPress={() => void handleTranscript(chapter)}
                  >
                    {chapter.transcript_status === "ready" ? (
                      <Headphones size={17} color={colors.text.secondary} />
                    ) : transcribing ? (
                      <ActivityIndicator
                        size="small"
                        color={colors.text.secondary}
                      />
                    ) : chapter.transcript_status === "failed" ? (
                      <RefreshCw size={17} color={colors.text.secondary} />
                    ) : (
                      <FileText size={17} color={colors.text.secondary} />
                    )}
                    <Text className="text-text-secondary text-xs font-bold">
                      {chapter.transcript_status === "ready"
                        ? t("content:audiobook.intensiveListening")
                        : transcribing
                          ? t("content:audiobook.transcribing")
                          : chapter.transcript_status === "failed"
                            ? t("content:audiobook.retryTranscript")
                            : t("content:audiobook.generateTranscript")}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            );
          }}
        />
      </NativeBottomSheet>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  content: {
    alignItems: "center",
    paddingBottom: 28,
    paddingHorizontal: 24,
    paddingTop: 30,
  },
  cover: {
    aspectRatio: 0.75,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 280,
    overflow: "hidden",
    width: "72%",
  },
  coverPlaceholder: {
    alignItems: "center",
    justifyContent: "center",
  },
  chapterList: {
    paddingBottom: 24,
  },
  chapterRow: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  chapterMain: {
    alignItems: "center",
    flexDirection: "row",
    minHeight: 48,
  },
  chapterPlayIcon: {
    alignItems: "center",
    justifyContent: "center",
    width: 30,
  },
  chapterCopy: {
    flex: 1,
    minWidth: 0,
    paddingLeft: 6,
  },
  chapterActions: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "flex-end",
    marginTop: 8,
  },
});
