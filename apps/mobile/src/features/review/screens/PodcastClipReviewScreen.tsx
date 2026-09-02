import { authService } from "@lumoralingo/api";
import { usePodcastReview } from "@lumoralingo/shared";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  createAudioPlayer,
  type AudioPlayer,
  type AudioStatus,
} from "expo-audio";
import {
  Check,
  ChevronLeft,
  Eye,
  Gauge,
  Headphones,
  Pause,
  Play,
  Repeat2,
  Scissors,
  X,
} from "lucide-react-native";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import { SafeScreen } from "../../../components/ui/SafeScreen";
import { mobileRoutes } from "../../../navigation/routes";
import { rgbaToken } from "../../../styles/tokens";
import { getMobileActionFailureFeedback } from "../../../utils/mobileActionFailure";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

const absoluteAssetUrl = (assetUrl: string) => {
  if (/^https?:\/\//i.test(assetUrl)) return assetUrl;
  const baseUrl = authService.getBaseUrl().replace(/\/$/, "");
  return assetUrl.startsWith("/")
    ? `${baseUrl}${assetUrl}`
    : `${baseUrl}/${assetUrl}`;
};

export default function PodcastClipReviewScreen() {
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const router = useRouter();
  const { queue } = useLocalSearchParams<{ queue?: string }>();
  const queueKind = queue === "new" ? "new" : "due";
  const { data, actions } = usePodcastReview({
    queueKind,
    autoStart: true,
    limit: 20,
  });
  const playerRef = useRef<AudioPlayer | null>(null);
  const [playing, setPlaying] = useState(false);
  const [playerReady, setPlayerReady] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<0.8 | 1>(1);
  const [transcriptVisible, setTranscriptVisible] = useState(false);
  const [contextVisible, setContextVisible] = useState(false);
  const [replayed, setReplayed] = useState(false);
  const [audioError, setAudioError] = useState(false);
  const current = data.currentItem;
  const clip = current?.clip;

  useEffect(() => {
    let cancelled = false;
    setPlaying(false);
    setPlayerReady(false);
    setPlaybackRate(1);
    setTranscriptVisible(false);
    setContextVisible(false);
    setReplayed(false);
    setAudioError(false);
    let subscription: { remove: () => void } | null = null;

    const release = () => {
      subscription?.remove();
      subscription = null;
      const player = playerRef.current;
      playerRef.current = null;
      if (!player) return;
      try {
        player.pause();
        player.remove();
      } catch {
        // Native teardown can race with a just-finished short Clip.
      }
    };
    release();
    if (!clip?.asset_url) return release;

    void authService
      .getAccessToken()
      .then((token) => {
        if (cancelled) return;
        const player = createAudioPlayer(
          {
            uri: absoluteAssetUrl(clip.asset_url!),
            ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
          },
          { downloadFirst: true, updateInterval: 200 },
        );
        playerRef.current = player;
        subscription = player.addListener(
          "playbackStatusUpdate",
          (status: AudioStatus) => {
            if (cancelled || playerRef.current !== player) return;
            setPlayerReady(status.isLoaded && !status.error);
            setPlaying(status.playing);
            if (status.error) setAudioError(true);
          },
        );
      })
      .catch(() => {
        if (!cancelled) setAudioError(true);
      });

    return () => {
      cancelled = true;
      release();
    };
  }, [clip?.asset_url, current?.id]);

  const togglePlay = useCallback(() => {
    const player = playerRef.current;
    if (!player) return;
    if (playing) player.pause();
    else player.play();
  }, [playing]);

  const replay = useCallback(() => {
    const player = playerRef.current;
    if (!player) return;
    setReplayed(true);
    void player.seekTo(0).then(() => player.play());
  }, []);

  const toggleSpeed = useCallback(() => {
    const next = playbackRate === 1 ? 0.8 : 1;
    setPlaybackRate(next);
    playerRef.current?.setPlaybackRate(next);
  }, [playbackRate]);

  const answer = useCallback(
    (outcome: "understood" | "still_unclear") => {
      void actions.answer(outcome, {
        transcript: transcriptVisible,
        context: contextVisible,
        slow_playback: playbackRate < 1,
        replay: replayed,
      });
    },
    [actions, contextVisible, playbackRate, replayed, transcriptVisible],
  );

  const goBack = () =>
    router.dismissTo(mobileRoutes.tabReview({ tab: "podcast" }) as never);

  return (
    <SafeScreen>
      <View
        className="flex-row items-center border-b border-border-default px-4 py-3"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Back to Review"
          className="h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-card"
          style={nativeWindFallbacks.borderDefault}
          onPress={goBack}
        >
          <ChevronLeft size={20} color={colors.text.secondary} />
        </TouchableOpacity>
        <View className="ml-3 flex-1">
          <Text className="font-bold text-text-primary">Podcast Review</Text>
          <Text className="mt-0.5 text-xs text-text-muted">
            {data.session
              ? `${Math.min(data.session.current_position + 1, data.session.total_count)} / ${data.session.total_count} · ${queueKind === "new" ? "New Clips" : "Due"}`
              : queueKind === "new"
                ? "New Clips"
                : "Due"}
          </Text>
        </View>
      </View>

      <ScrollView
        className="flex-1"
        contentContainerStyle={themedStyles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {data.loading ? (
          <View className="items-center py-20">
            <ActivityIndicator color={colors.text.primary} />
            <Text className="mt-3 text-xs text-text-muted">Loading Clips…</Text>
          </View>
        ) : data.error ? (
          <View
            className="rounded-3xl border border-border-default bg-surface-card p-5"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="font-bold text-status-error-fg">
              Podcast Review could not be loaded
            </Text>
            <Text className="mt-2 text-sm leading-5 text-text-secondary">
              {
                getMobileActionFailureFeedback(data.error, {
                  title: "Podcast Review unavailable",
                  message: "Please return to Review and try again.",
                }).message
              }
            </Text>
          </View>
        ) : data.completed || !current || !clip ? (
          <View
            className="items-center rounded-[28px] border border-border-default bg-surface-card p-8"
            style={nativeWindFallbacks.borderDefault}
          >
            <Check size={28} color={colors.status.success} />
            <Text className="mt-4 text-xl font-bold text-text-primary">
              Review complete
            </Text>
            <Text className="mt-2 text-center text-sm leading-6 text-text-secondary">
              Your answers have been scheduled for the next review.
            </Text>
          </View>
        ) : (
          <View
            className="rounded-[28px] border border-border-default bg-surface-card p-5"
            style={nativeWindFallbacks.borderDefault}
          >
            <View className="flex-row items-start justify-between gap-3">
              <View className="min-w-0 flex-1">
                <Text className="text-[10px] font-bold uppercase tracking-widest text-text-muted">
                  {clip.source_title || "Podcast"}
                </Text>
                <Text
                  className="mt-1 text-lg font-bold text-text-primary"
                  numberOfLines={2}
                >
                  {clip.title}
                </Text>
              </View>
              <View className="h-10 w-10 items-center justify-center rounded-full bg-surface-raised">
                <Scissors size={18} color={colors.text.secondary} />
              </View>
            </View>

            <View className="mt-6 flex-row justify-center gap-3">
              <RoundAction
                label="Replay Clip"
                onPress={replay}
                icon={<Repeat2 size={18} color={colors.text.secondary} />}
              />
              <RoundAction
                label={playing ? "Pause Clip" : "Play Clip"}
                selected={playing}
                disabled={!playerReady}
                onPress={togglePlay}
                icon={
                  playing ? (
                    <Pause size={20} color={colors.action.primaryBg} />
                  ) : (
                    <Play size={20} color={colors.text.secondary} />
                  )
                }
              />
              <RoundAction
                label={`Playback speed ${playbackRate}x`}
                selected={playbackRate < 1}
                onPress={toggleSpeed}
                icon={
                  <Gauge
                    size={19}
                    color={
                      playbackRate < 1
                        ? colors.action.primaryBg
                        : colors.text.secondary
                    }
                  />
                }
              />
            </View>
            {audioError ? (
              <Text className="mt-3 text-center text-xs text-status-error-fg">
                This Clip could not be loaded. Return to Review and try again.
              </Text>
            ) : null}

            <View className="mt-6 flex-row gap-2">
              <RoundAction
                compact
                label="Show transcript"
                selected={transcriptVisible}
                onPress={() => setTranscriptVisible((value) => !value)}
                icon={
                  <Headphones
                    size={17}
                    color={
                      transcriptVisible
                        ? colors.action.primaryBg
                        : colors.text.secondary
                    }
                  />
                }
              />
              <RoundAction
                compact
                label="Show context"
                selected={contextVisible}
                onPress={() => setContextVisible((value) => !value)}
                icon={
                  <Eye
                    size={17}
                    color={
                      contextVisible
                        ? colors.action.primaryBg
                        : colors.text.secondary
                    }
                  />
                }
              />
            </View>

            {transcriptVisible ? (
              <Text className="mt-5 text-base leading-7 text-text-primary">
                {clip.transcript}
              </Text>
            ) : null}
            {contextVisible ? (
              <View className="mt-4 gap-2 rounded-2xl bg-surface-raised p-4">
                {clip.previous_context ? (
                  <Text className="text-sm leading-5 text-text-muted">
                    {clip.previous_context}
                  </Text>
                ) : null}
                <Text className="text-sm font-semibold leading-5 text-text-primary">
                  {clip.transcript}
                </Text>
                {clip.next_context ? (
                  <Text className="text-sm leading-5 text-text-muted">
                    {clip.next_context}
                  </Text>
                ) : null}
              </View>
            ) : null}

            <View className="mt-7 flex-row gap-3">
              <Pressable
                accessibilityRole="button"
                disabled={data.submitting}
                className="flex-1 flex-row items-center justify-center rounded-full border border-border-default px-3 py-3"
                style={nativeWindFallbacks.borderDefault}
                onPress={() => answer("still_unclear")}
              >
                <X size={16} color={colors.text.secondary} />
                <Text className="ml-2 font-bold text-text-secondary">
                  Still unclear
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={data.submitting}
                className="flex-1 flex-row items-center justify-center rounded-full bg-text-primary px-3 py-3"
                onPress={() => answer("understood")}
              >
                <Check size={16} color={colors.text.inverse} />
                <Text className="ml-2 font-bold text-text-inverse">
                  Understood
                </Text>
              </Pressable>
            </View>
          </View>
        )}
      </ScrollView>
    </SafeScreen>
  );
}

function RoundAction({
  label,
  icon,
  selected = false,
  disabled = false,
  compact = false,
  onPress,
}: {
  label: string;
  icon: ReactNode;
  selected?: boolean;
  disabled?: boolean;
  compact?: boolean;
  onPress: () => void;
}) {
  const { nativeWindFallbacks } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      className={`${compact ? "flex-1" : "h-12 w-12"} items-center justify-center rounded-full border border-border-default bg-surface-raised`}
      style={[
        selected
          ? themedStyles.selectedAction
          : nativeWindFallbacks.borderDefault,
        disabled ? themedStyles.disabledAction : null,
      ]}
      onPress={onPress}
    >
      {icon}
    </TouchableOpacity>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  disabledAction: { opacity: 0.45 },
  scrollContent: { padding: 16, paddingBottom: 40 },
  selectedAction: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.1),
    borderColor: rgbaToken(colors.action.primaryBgRgb, 0.35),
  },
}));
