import { useEffect } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { authService } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";

import { showNativeNotice } from "../../src/components/ui/nativeNotice";
import { startAudiobookListening } from "../../src/features/audiobook/startAudiobookListening";
import { mobileRoutes } from "../../src/navigation/routes";
import { audiobookPlaybackService } from "../../src/services/AudiobookPlaybackService";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";
import { reportMobileActionFailure } from "../../src/utils/mobileActionFailure";

/** Older book links now enter listening directly. */
export default function AudiobookBookEntry() {
  const {
    bookId: rawBookId,
    track: rawTrack,
    startAt: rawStartAt,
  } = useLocalSearchParams<{
    bookId?: string | string[];
    track?: string | string[];
    startAt?: string | string[];
  }>();
  const bookId = Array.isArray(rawBookId) ? rawBookId[0] : rawBookId;
  const track = Number(Array.isArray(rawTrack) ? rawTrack[0] : rawTrack);
  const startAt = Number(
    Array.isArray(rawStartAt) ? rawStartAt[0] : rawStartAt,
  );
  const trackIndex =
    Number.isSafeInteger(track) && track >= 0 ? track : undefined;
  const startPosition =
    Number.isFinite(startAt) && startAt >= 0 ? startAt : undefined;
  const router = useRouter();
  const { t } = useI18n();
  const { colors, surfaces } = useMobileTheme();

  useEffect(() => {
    if (!bookId) {
      router.replace(mobileRoutes.audiobookLibrary() as never);
      return;
    }
    let cancelled = false;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const isCurrent = () => !cancelled && runtimeCurrent();
    const playback = audiobookPlaybackService.getSnapshot();
    void (async () => {
      try {
        if (
          playback.activeBookId === bookId &&
          (trackIndex === undefined ||
            playback.currentTrackIndex === trackIndex) &&
          startPosition === undefined
        ) {
          if (!playback.isAudioPlaying && !playback.isAudioBuffering)
            await audiobookPlaybackService.resume();
        } else {
          await startAudiobookListening({
            bookId,
            playbackRate: playback.playbackRate,
            isCurrent,
            trackIndex,
            startAt: startPosition,
          });
        }
        if (isCurrent())
          router.replace(mobileRoutes.audiobookNowPlaying(bookId) as never);
      } catch (error) {
        if (!isCurrent()) return;
        reportMobileActionFailure(error, { operation: "audiobook.book.open" });
        showNativeNotice({
          message: t("content:audiobook.playFailed"),
          tone: "warning",
          dedupeKey: `audiobook-book-open-${bookId}`,
        });
        router.replace(mobileRoutes.audiobookLibrary() as never);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bookId, trackIndex, startPosition, router, t]);

  return (
    <SafeAreaView
      style={[
        surfaces.page,
        { alignItems: "center", flex: 1, justifyContent: "center" },
      ]}
    >
      <Stack.Screen options={{ headerShown: false }} />
      <View style={{ alignItems: "center", gap: 12 }}>
        <ActivityIndicator color={colors.action.primaryBg} />
        <Text style={{ color: colors.text.secondary }}>
          {t("common:status.loading")}
        </Text>
      </View>
    </SafeAreaView>
  );
}
