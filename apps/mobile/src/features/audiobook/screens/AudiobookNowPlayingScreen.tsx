import { useCallback, useEffect, useRef, useState } from "react";
import type { AudiobookChapter } from "@lumoralingo/api";
import { Platform, Text, TouchableOpacity, View } from "react-native";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { BookOpen, Headphones, ListMusic } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { CachedCoverImage } from "../../../components/CachedCoverImage";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import { PlaybackSeekBar } from "../../player/PlaybackSeekBar";
import { PodcastPlaybackSpeedControl } from "../../podcast/PodcastPlaybackSpeedControl";
import { PodcastPlayButtonSurface } from "../../podcast/PodcastPlayButtonSurface";
import {
  PodcastArtworkTitleStage,
  PodcastListenBody,
  PodcastListenHeader,
  PodcastSkipButton,
} from "../../podcast/PodcastListenLayout";
import { usePodcastPlayerAdjustment } from "../../podcast/usePodcastPlayerAdjustment";
import { usePodcastStyles } from "../../../components/podcast/podcastStyles";
import { mobileRoutes } from "../../../navigation/routes";
import { audiobookPlaybackService } from "../../../services/AudiobookPlaybackService";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { useAudiobookPlayback } from "../useAudiobookPlayback";
import { AudiobookChaptersSheet } from "./AudiobookChaptersSheet";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";

const SPEED_MIN = 0.5;
const SPEED_MAX = 2;
const SPEED_STEP = 0.1;

const normalizeRate = (rate: number) =>
  Math.max(SPEED_MIN, Math.min(SPEED_MAX, Math.round(rate * 10) / 10));

export default function AudiobookNowPlayingScreen() {
  const { bookId: rawBookId } = useLocalSearchParams<{
    bookId?: string | string[];
  }>();
  const bookId = Array.isArray(rawBookId) ? rawBookId[0] : rawBookId;
  const router = useRouter();
  const playback = useAudiobookPlayback();
  const insets = useSafeAreaInsets();
  const activeBook = audiobookPlaybackService.getActiveBook();
  const [chaptersOpen, setChaptersOpen] = useState(false);
  const [selectingTrackId, setSelectingTrackId] = useState<string | null>(null);
  const chapterSelectionPending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const currentChapter = activeBook?.chapters.find(
    (chapter) => chapter.track_id === playback.currentTrackId,
  );
  const { formatter, t } = useI18n();
  const transcriptLabel = t("podcast:transcription.action.label");
  const { colors, surfaces } = useMobileTheme();
  const styles = useThemedStyles(nowPlayingStyles);
  const { STYLE_PLAYER_SPEED_OPTION } = usePodcastStyles();
  const {
    activeAdjustment,
    collapseAdjustmentControl,
    expandAdjustmentControl,
    resetAdjustmentAutoFold,
  } = usePodcastPlayerAdjustment();

  const ownsRoute = Boolean(bookId && playback.activeBookId === bookId);
  const playbackRate = normalizeRate(playback.playbackRate);
  const rateLabel = `${formatter.formatNumber(playbackRate, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })}×`;

  useEffect(() => {
    if (playback.errorCode !== "next_chapter_offline") return;
    showNativeNotice({
      message: t("content:audiobook.nextChapterOfflineNotice"),
      tone: "warning",
      dedupeKey: "audiobook-next-chapter-offline",
    });
  }, [playback.errorCode, t]);

  const openLibrary = useCallback(() => {
    router.replace(mobileRoutes.audiobookLibrary() as never);
  }, [router]);

  const openChapters = () => {
    collapseAdjustmentControl();
    setChaptersOpen(true);
  };

  const selectChapter = async (chapter: AudiobookChapter) => {
    if (
      !activeBook ||
      activeBook.id !== bookId ||
      chapterSelectionPending.current
    )
      return;
    chapterSelectionPending.current = true;
    setSelectingTrackId(chapter.track_id);
    try {
      if (chapter.track_id === playback.currentTrackId) {
        if (!playback.isAudioPlaying) await audiobookPlaybackService.resume();
      } else {
        await audiobookPlaybackService.checkpoint();
        // Do not revive a book retired by an account or playback-owner switch.
        if (audiobookPlaybackService.getActiveBook() !== activeBook) return;
        await audiobookPlaybackService.playBook({
          book: activeBook,
          currentTrackId: chapter.track_id,
          playbackRate: playback.playbackRate,
          startPositionSeconds: 0,
        });
      }
      setChaptersOpen(false);
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "audiobook.playback.start",
      });
      showNativeNotice({
        message: t("player:errors.playAudio"),
        tone: "warning",
        dedupeKey: "audiobook-playback-unavailable",
      });
    } finally {
      chapterSelectionPending.current = false;
      setSelectingTrackId(null);
    }
  };

  const openIntensive = async () => {
    if (
      !activeBook ||
      activeBook.id !== bookId ||
      !currentChapter ||
      currentChapter.availability !== "available" ||
      chapterSelectionPending.current
    )
      return;
    chapterSelectionPending.current = true;
    setSelectingTrackId(currentChapter.track_id);
    const isCurrent = () =>
      mounted.current &&
      audiobookPlaybackService.getActiveBook() === activeBook &&
      audiobookPlaybackService.getSnapshot().currentTrackId ===
        currentChapter.track_id;
    try {
      // Freeze and persist the normal owner's cursor before Intensive reads it.
      await audiobookPlaybackService.pause();
      if (!isCurrent()) return;
      await audiobookPlaybackService.checkpoint();
      if (!isCurrent()) return;
      // Intensive retires the normal playback owner. Do not leave its now-empty
      // screen in history: Back must return to the Library/Home that opened it.
      router.replace({
        pathname: mobileRoutes.audiobookPlayer(activeBook.id),
        params: { track: String(currentChapter.track_index) },
      } as never);
    } catch (error) {
      if (!isCurrent()) return;
      reportMobileActionFailure(error, {
        operation: "audiobook.intensive.open",
      });
      showNativeNotice({
        message: t("content:audiobook.openFailedNotice"),
        tone: "warning",
        dedupeKey: "audiobook-intensive-unavailable",
      });
    } finally {
      chapterSelectionPending.current = false;
      if (mounted.current) setSelectingTrackId(null);
    }
  };

  const collapse = useCallback(() => {
    collapseAdjustmentControl();
    if (router.canGoBack()) {
      router.back();
      return;
    }
    openLibrary();
  }, [collapseAdjustmentControl, openLibrary, router]);

  const togglePlayback = useCallback(() => {
    collapseAdjustmentControl();
    if (playback.isAudioPlaying || playback.isAudioBuffering) {
      void audiobookPlaybackService.pause();
    } else {
      void audiobookPlaybackService.resume();
    }
  }, [collapseAdjustmentControl, playback]);

  const stepRate = (direction: -1 | 1) => {
    resetAdjustmentAutoFold();
    const next = normalizeRate(playbackRate + direction * SPEED_STEP);
    if (next === playbackRate) return;
    audiobookPlaybackService.setPlaybackRate(next);
  };

  if (!bookId || !ownsRoute || !playback.currentTrackTitle) {
    return (
      <SafeAreaView style={[surfaces.page, styles.entryState]}>
        <Stack.Screen options={{ headerShown: false }} />
        <Headphones color={colors.text.muted} size={42} />
        <Text accessibilityRole="header" style={styles.entryTitle}>
          {t("content:audiobook.readerUnavailable")}
        </Text>
        <Text style={styles.entryMessage}>
          {t("content:audiobook.openFailed")}
        </Text>
        <View style={styles.entryActions}>
          {bookId ? (
            <TouchableOpacity
              accessibilityRole="button"
              onPress={openLibrary}
              style={styles.entryPrimaryButton}
            >
              <Text style={styles.entryPrimaryText}>
                {t("content:audiobook.singular")}
              </Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            accessibilityRole="button"
            onPress={collapse}
            style={styles.entrySecondaryButton}
          >
            <Text style={styles.entrySecondaryText}>
              {t("common:actions.back")}
            </Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  const playbackStatus = playback.errorCode
    ? t("podcast:player.playbackInterruptedTitle")
    : playback.isAudioBuffering
      ? t("podcast:player.status.loading")
      : null;

  // As in Podcast Listen, place the iOS bottom inset inside the scroll body
  // so it does not clip the transport shadow.
  const scrollsToBottomEdge = Platform.OS === "ios";
  return (
    <SafeAreaView
      style={[surfaces.page, styles.page]}
      edges={scrollsToBottomEdge ? ["top", "left", "right"] : undefined}
    >
      <Stack.Screen options={{ headerShown: false }} />
      <PodcastListenHeader
        collapseLabel={t("common:actions.back")}
        onCollapse={collapse}
        status={
          playbackStatus ? (
            <Text
              accessibilityLiveRegion="polite"
              numberOfLines={1}
              style={styles.status}
            >
              {playbackStatus}
            </Text>
          ) : null
        }
      />
      <PodcastListenBody
        wideActions
        bottomAligned
        bottomInset={scrollsToBottomEdge ? insets.bottom : 0}
        stage={
          <PodcastArtworkTitleStage
            artworkAspectRatio={2 / 3}
            title={playback.currentTrackTitle}
            subtitle={playback.bookTitle || t("content:audiobook.singular")}
            artwork={
              playback.artworkUrl ? (
                <CachedCoverImage
                  accessibilityIgnoresInvertColors
                  contentFit="cover"
                  source={{ uri: playback.artworkUrl }}
                  style={styles.artwork}
                  transition={0}
                />
              ) : (
                <View style={styles.artworkFallback}>
                  <Headphones color={colors.text.muted} size={52} />
                </View>
              )
            }
          />
        }
        actions={
          <>
            <PodcastPlaybackSpeedControl
              dense
              expanded={activeAdjustment === "speed"}
              rateLabel={rateLabel}
              canDecrease={playbackRate > SPEED_MIN}
              canIncrease={playbackRate < SPEED_MAX}
              onExpand={() => expandAdjustmentControl("speed")}
              onCollapse={collapseAdjustmentControl}
              onDecrease={() => stepRate(-1)}
              onIncrease={() => stepRate(1)}
            />
            <TouchableOpacity
              accessibilityLabel={t("content:audiobook.chapters")}
              accessibilityRole="button"
              onPress={openChapters}
              style={[styles.actionButton, STYLE_PLAYER_SPEED_OPTION]}
            >
              <ListMusic color={colors.text.muted} size={16} />
              <Text numberOfLines={1} style={styles.actionText}>
                {t("content:audiobook.chapters")}
              </Text>
            </TouchableOpacity>
            {currentChapter?.availability === "available" ? (
              <TouchableOpacity
                accessibilityLabel={transcriptLabel}
                accessibilityRole="button"
                accessibilityState={{ busy: selectingTrackId !== null }}
                disabled={selectingTrackId !== null}
                onPress={() => void openIntensive()}
                style={[styles.actionButton, STYLE_PLAYER_SPEED_OPTION]}
              >
                <BookOpen color={colors.text.muted} size={16} />
                <Text numberOfLines={1} style={styles.actionText}>
                  {transcriptLabel}
                </Text>
              </TouchableOpacity>
            ) : null}
          </>
        }
        progress={
          <View style={styles.progress}>
            <PlaybackSeekBar
              accessibilityLabel={t("content:audiobook.seek")}
              durationMillis={playback.audioDurationMillis}
              onSeek={(millis) => {
                void audiobookPlaybackService.seek(millis / 1000);
              }}
              positionMillis={playback.audioPositionMillis}
              syncBlocked={playback.isAudioBuffering}
              testIDPrefix="audiobook-now-playing-seek"
            />
            <View style={styles.progressLabels}>
              <Text style={styles.progressLabel}>
                {formatter.formatDuration(
                  Math.floor(playback.audioPositionMillis / 1000),
                  { maxUnits: 2, unitDisplay: "narrow" },
                )}
              </Text>
              <Text style={styles.progressLabel}>
                {formatter.formatDuration(
                  Math.floor(playback.audioDurationMillis / 1000),
                  { maxUnits: 2, unitDisplay: "narrow" },
                )}
              </Text>
            </View>
          </View>
        }
        transport={
          <>
            <PodcastSkipButton
              direction="back"
              label={t("content:audiobook.skipBack")}
              onPress={() => {
                collapseAdjustmentControl();
                void audiobookPlaybackService.seek(
                  playback.audioPositionMillis / 1000 - 10,
                );
              }}
            />
            <PodcastPlayButtonSurface
              isPlaying={playback.isAudioPlaying}
              isBuffering={playback.isAudioBuffering}
              disabled={!playback.isAudioReady && !playback.isAudioBuffering}
              label={t(
                playback.isAudioPlaying
                  ? "content:audiobook.pauseAudiobook"
                  : "content:audiobook.playAudiobook",
              )}
              onPress={togglePlayback}
            />
            <PodcastSkipButton
              direction="forward"
              label={t("content:audiobook.skipForward")}
              onPress={() => {
                collapseAdjustmentControl();
                void audiobookPlaybackService.seek(
                  playback.audioPositionMillis / 1000 + 15,
                );
              }}
            />
          </>
        }
      />
      {chaptersOpen && activeBook && activeBook.id === bookId ? (
        <AudiobookChaptersSheet
          book={activeBook}
          currentTrackId={playback.currentTrackId}
          selectingTrackId={selectingTrackId}
          onDismiss={() => setChaptersOpen(false)}
          onRemoved={() => {
            setChaptersOpen(false);
            openLibrary();
          }}
          onSelect={(chapter) => void selectChapter(chapter)}
        />
      ) : null}
    </SafeAreaView>
  );
}

const nowPlayingStyles = createThemedStyles(({ colors }) => ({
  actionButton: {
    alignItems: "center",
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: "row",
    flexShrink: 0,
    gap: 4,
    height: 44,
    justifyContent: "center",
    minWidth: 44,
    paddingHorizontal: 8,
  },
  actionText: {
    color: colors.text.primary,
    fontFamily: "JetBrains Mono-Bold",
    fontSize: 11,
    fontWeight: "700",
  },
  artwork: { height: "100%", width: "100%" },
  artworkFallback: {
    alignItems: "center",
    backgroundColor: colors.surface.subtle,
    height: "100%",
    justifyContent: "center",
    width: "100%",
  },
  entryActions: { gap: 10, marginTop: 10, width: "100%" },
  entryMessage: {
    color: colors.text.secondary,
    fontSize: 14,
    lineHeight: 21,
    textAlign: "center",
  },
  entryPrimaryButton: {
    alignItems: "center",
    backgroundColor: colors.action.primaryBg,
    borderRadius: 12,
    justifyContent: "center",
    minHeight: 46,
    paddingHorizontal: 18,
  },
  entryPrimaryText: {
    color: colors.action.primaryFg,
    fontSize: 14,
    fontWeight: "700",
  },
  entrySecondaryButton: {
    alignItems: "center",
    borderColor: colors.border.default,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 46,
    paddingHorizontal: 18,
  },
  entrySecondaryText: {
    color: colors.text.primary,
    fontSize: 14,
    fontWeight: "700",
  },
  entryState: {
    alignItems: "center",
    backgroundColor: colors.surface.canvas,
    flex: 1,
    gap: 10,
    justifyContent: "center",
    padding: 24,
  },
  entryTitle: {
    color: colors.text.primary,
    fontSize: 20,
    fontWeight: "700",
    textAlign: "center",
  },
  page: { backgroundColor: colors.surface.canvas, flex: 1 },
  progress: { marginBottom: 28, width: "100%" },
  progressLabel: {
    color: colors.text.muted,
    fontFamily: "JetBrains Mono",
    fontSize: 11,
  },
  progressLabels: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 3,
  },
  status: {
    color: colors.text.muted,
    flex: 1,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.1,
    textAlign: "right",
    textTransform: "uppercase",
  },
}));
