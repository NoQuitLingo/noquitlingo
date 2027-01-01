import { useCallback, useEffect, useRef, useState } from "react";
import { BackHandler, Text, TouchableOpacity, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  Stack,
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { Headphones } from "lucide-react-native";
import { useI18n } from "@noquitlingo/i18n/react";

import { CachedCoverImage } from "../../../components/CachedCoverImage";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import { PlaybackSeekBar } from "../../player/PlaybackSeekBar";
import {
  NowPlayingLayout,
  NowPlayingListButton,
  NowPlayingStatus,
  NowPlayingTimeline,
} from "../../player/NowPlayingLayout";
import { usePlayerCoverTransition } from "../../player/PlayerCoverTransition";
import { audiobookPlayerKey } from "../../player/normalPlayback";
import { PodcastPlayButtonSurface } from "../../podcast/PodcastPlayButtonSurface";
import { TranscriptActionButton } from "../../podcast/PodcastTranscriptActionButton";
import { AUDIOBOOK_COVER_ASPECT_RATIO } from "../../podcast/playerLayout";
import { usePodcastPlayerAdjustment } from "../../podcast/usePodcastPlayerAdjustment";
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
  const { t } = useI18n();
  const transcriptLabel = t("podcast:transcription.action.label");
  const { colors, surfaces } = useMobileTheme();
  const styles = useThemedStyles(nowPlayingStyles);
  const adjustment = usePodcastPlayerAdjustment();
  const { collapseAdjustmentControl } = adjustment;
  const ownsRoute = Boolean(bookId && playback.activeBookId === bookId);

  const insecureAudio = playback.errorCode === "insecure_audio_source";

  useEffect(() => {
    if (!ownsRoute) return;
    if (insecureAudio) {
      showNativeNotice({
        message: t("content:audiobook.insecureAudioNotice"),
        tone: "warning",
        dedupeKey: "audiobook-insecure-audio",
      });
    } else if (playback.errorCode === "next_chapter_offline") {
      showNativeNotice({
        message: t("content:audiobook.nextChapterOfflineNotice"),
        tone: "warning",
        dedupeKey: "audiobook-next-chapter-offline",
      });
    }
  }, [
    insecureAudio,
    ownsRoute,
    playback.currentTrackId,
    playback.errorCode,
    t,
  ]);

  const openLibrary = useCallback(() => {
    router.replace(mobileRoutes.audiobookLibrary() as never);
  }, [router]);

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

  const seek = (millis: number) => {
    collapseAdjustmentControl();
    void audiobookPlaybackService.seek(millis / 1000);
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

  const playbackStatus = insecureAudio
    ? t("content:audiobook.insecureAudio")
    : playback.errorCode
      ? t("podcast:player.playbackInterruptedTitle")
      : playback.isAudioBuffering
        ? t("podcast:player.status.loading")
        : null;

  return (
    <NowPlayingLayout
      shortActionRail
      collapseLabel={t("common:actions.back")}
      onCollapse={collapse}
      onSwipeToCollapse={collapse}
      status={
        playbackStatus ? (
          <NowPlayingStatus>{playbackStatus}</NowPlayingStatus>
        ) : null
      }
      cover={{
        mediaKey: audiobookPlayerKey(bookId),
        artworkUrl: playback.artworkUrl,
        artworkAspectRatio: AUDIOBOOK_COVER_ASPECT_RATIO,
        title: trackTitle,
        subtitle: playback.bookTitle || t("content:audiobook.singular"),
        renderArtwork: (onDisplay) =>
          playback.artworkUrl ? (
            <CachedCoverImage
              accessibilityIgnoresInvertColors
              contentFit="cover"
              source={{ uri: playback.artworkUrl }}
              style={styles.artwork}
              transition={0}
              onDisplay={onDisplay}
            />
          ) : (
            <View style={styles.artworkFallback}>
              <Headphones color={colors.text.muted} size={52} />
            </View>
          ),
      }}
      tools={{
        adjustment,
        rate: playback.playbackRate,
        onRateChange: (rate) => audiobookPlaybackService.setPlaybackRate(rate),
      }}
      actions={
        <>
          <NowPlayingListButton
            label={t("content:audiobook.chapters")}
            onPress={() => {
              collapseAdjustmentControl();
              setChaptersOpen(true);
            }}
          />
          {currentChapter?.availability === "available" ? (
            <TranscriptActionButton
              label={transcriptLabel}
              accessibilityLabel={transcriptLabel}
              checked={currentChapter.transcript_status === "ready"}
              busy={openingIntensive}
              onPress={openIntensive}
            />
          ) : null}
        </>
      }
      progress={
        <NowPlayingTimeline
          durationMillis={playback.audioDurationMillis}
          positionMillis={playback.audioPositionMillis}
        >
          <PlaybackSeekBar
            accessibilityLabel={t("content:audiobook.seek")}
            disabled={insecureAudio}
            durationMillis={playback.audioDurationMillis}
            onSeek={seek}
            positionMillis={playback.audioPositionMillis}
            syncBlocked={playback.isAudioBuffering}
            testIDPrefix="audiobook-now-playing-seek"
          />
        </NowPlayingTimeline>
      }
      transport={{
        seekDisabled: insecureAudio,
        back: {
          label: t("content:audiobook.skipBack"),
          onPress: () => seek(playback.audioPositionMillis - 10_000),
        },
        play: (
          <PodcastPlayButtonSurface
            isPlaying={playback.isAudioPlaying}
            isBuffering={playback.isAudioBuffering}
            disabled={
              insecureAudio ||
              (!playback.isAudioReady &&
                !playback.isAudioBuffering &&
                !playback.errorCode)
            }
            label={t(
              insecureAudio
                ? "content:audiobook.insecureAudio"
                : playback.errorCode
                  ? "content:audiobook.tryAudioAgain"
                  : playback.isAudioPlaying || playback.isAudioBuffering
                    ? "content:audiobook.pauseAudiobook"
                    : "content:audiobook.playAudiobook",
            )}
            onPress={togglePlayback}
          />
        ),
        forward: {
          label: t("content:audiobook.skipForward"),
          onPress: () => seek(playback.audioPositionMillis + 15_000),
        },
      }}
    >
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
    </NowPlayingLayout>
  );
}

const nowPlayingStyles = createThemedStyles(({ colors }) => ({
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
}));
