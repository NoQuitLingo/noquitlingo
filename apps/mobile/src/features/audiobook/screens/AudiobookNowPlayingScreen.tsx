import { useCallback, useEffect, useRef, useState } from "react";
import { BackHandler, Text, TouchableOpacity, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  Stack,
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { BookOpen, Headphones, ListMusic } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { CachedCoverImage } from "../../../components/CachedCoverImage";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import { PlaybackSeekBar } from "../../player/PlaybackSeekBar";
import {
  FullPlayerSurface,
  useFullPlayerCover,
  usePlayerCoverTransition,
} from "../../player/PlayerCoverTransition";
import { audiobookPlayerKey } from "../../player/normalPlayback";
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
import {
  getAudiobookPlayerCollapseFallback,
  mobileRoutes,
  shouldHideGlobalPlayerBar,
} from "../../../navigation/routes";
import { audiobookPlaybackService } from "../../../services/AudiobookPlaybackService";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { useAudiobookPlayback } from "../useAudiobookPlayback";
import { AudiobookPlaybackChaptersSheet } from "./AudiobookPlaybackChaptersSheet";
import { retryAudiobookPlayback } from "../audiobookPlayerActions";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";

const SPEED_MIN = 0.5;
const SPEED_MAX = 2;
const SPEED_STEP = 0.1;

const normalizeRate = (rate: number) =>
  Math.max(SPEED_MIN, Math.min(SPEED_MAX, Math.round(rate * 10) / 10));

function AudiobookArtworkTitleStage({
  bookId,
  title,
  bookTitle,
  artworkUrl,
  artworkHeightBudget,
  onCollapse,
}: {
  bookId: string;
  title: string;
  bookTitle: string;
  artworkUrl: string | null;
  artworkHeightBudget: number;
  onCollapse: () => void;
}) {
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(nowPlayingStyles);
  const {
    artworkRef,
    onArtworkLayout,
    artworkVisibilityStyle,
    onArtworkDisplay,
  } = useFullPlayerCover(audiobookPlayerKey(bookId), artworkUrl);
  return (
    <PodcastArtworkTitleStage
      artworkAspectRatio={2 / 3}
      artworkHeightBudget={artworkHeightBudget}
      artworkRef={artworkRef}
      onArtworkLayout={onArtworkLayout}
      artworkVisibilityStyle={artworkVisibilityStyle}
      onSwipeToCollapse={onCollapse}
      title={title}
      subtitle={bookTitle}
      artwork={
        artworkUrl ? (
          <CachedCoverImage
            accessibilityIgnoresInvertColors
            contentFit="cover"
            source={{ uri: artworkUrl }}
            style={styles.artwork}
            transition={0}
            onDisplay={onArtworkDisplay}
          />
        ) : (
          <View style={styles.artworkFallback}>
            <Headphones color={colors.text.muted} size={52} />
          </View>
        )
      }
    />
  );
}

export default function AudiobookNowPlayingScreen() {
  const { bookId: rawBookId, returnTo } = useLocalSearchParams<{
    bookId?: string | string[];
    returnTo?: string | string[];
  }>();
  const bookId = Array.isArray(rawBookId) ? rawBookId[0] : rawBookId;
  const router = useRouter();
  const playback = useAudiobookPlayback();
  const activeBook = audiobookPlaybackService.getActiveBook();
  const [chaptersOpen, setChaptersOpen] = useState(false);
  const [openingIntensive, setOpeningIntensive] = useState(false);
  const intensivePending = useRef(false);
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

  const openIntensive = async () => {
    if (
      !activeBook ||
      activeBook.id !== bookId ||
      !currentChapter ||
      currentChapter.availability !== "available" ||
      chaptersOpen ||
      intensivePending.current
    )
      return;
    intensivePending.current = true;
    setOpeningIntensive(true);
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
      intensivePending.current = false;
      if (mounted.current) setOpeningIntensive(false);
    }
  };

  const returnToMiniPlayer = usePlayerCoverTransition()?.returnToMiniPlayer;
  const collapseTarget = getAudiobookPlayerCollapseFallback(returnTo);
  const collapse = useCallback(() => {
    const navigate = () => {
      collapseAdjustmentControl();
      if (router.canGoBack()) router.back();
      else router.replace(collapseTarget as never);
    };
    if (
      !returnToMiniPlayer ||
      !ownsRoute ||
      !bookId ||
      shouldHideGlobalPlayerBar(collapseTarget)
    ) {
      navigate();
      return;
    }
    returnToMiniPlayer(audiobookPlayerKey(bookId), navigate);
  }, [
    bookId,
    collapseAdjustmentControl,
    collapseTarget,
    ownsRoute,
    returnToMiniPlayer,
    router,
  ]);

  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener(
        "hardwareBackPress",
        () => {
          if (chaptersOpen) setChaptersOpen(false);
          else collapse();
          return true;
        },
      );
      return () => subscription.remove();
    }, [chaptersOpen, collapse]),
  );

  const togglePlayback = () => {
    collapseAdjustmentControl();
    if (playback.errorCode)
      retryAudiobookPlayback(t("player:errors.playAudio"));
    else if (playback.isAudioPlaying || playback.isAudioBuffering) {
      void audiobookPlaybackService.pause();
    } else {
      void audiobookPlaybackService.resume();
    }
  };

  const stepRate = (direction: -1 | 1) => {
    resetAdjustmentAutoFold();
    const next = normalizeRate(playbackRate + direction * SPEED_STEP);
    if (next === playbackRate) return;
    audiobookPlaybackService.setPlaybackRate(next);
  };

  const trackTitle = playback.currentTrackTitle;
  if (!bookId || !ownsRoute || !trackTitle) {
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

  return (
    <FullPlayerSurface>
      <SafeAreaView style={[surfaces.page, styles.page]}>
        <PodcastListenHeader
          collapseLabel={t("common:actions.back")}
          onCollapse={collapse}
          onSwipeToCollapse={collapse}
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
          pinPlayback
          stage={(artworkHeightBudget) => (
            <AudiobookArtworkTitleStage
              bookId={bookId}
              artworkHeightBudget={artworkHeightBudget}
              title={trackTitle}
              bookTitle={playback.bookTitle || t("content:audiobook.singular")}
              artworkUrl={playback.artworkUrl}
              onCollapse={collapse}
            />
          )}
          actions={
            <>
              <PodcastPlaybackSpeedControl
                dense
                expanded={activeAdjustment === "speed"}
                rate={playbackRate}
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
                  accessibilityState={{ busy: openingIntensive }}
                  disabled={openingIntensive}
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
                disabled={
                  !playback.isAudioReady &&
                  !playback.isAudioBuffering &&
                  !playback.errorCode
                }
                label={t(
                  playback.errorCode
                    ? "content:audiobook.tryAudioAgain"
                    : playback.isAudioPlaying || playback.isAudioBuffering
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
        {chaptersOpen ? (
          <AudiobookPlaybackChaptersSheet
            bookId={bookId}
            onDismiss={() => setChaptersOpen(false)}
            onRemoved={() => {
              setChaptersOpen(false);
              openLibrary();
            }}
          />
        ) : null}
      </SafeAreaView>
    </FullPlayerSurface>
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
