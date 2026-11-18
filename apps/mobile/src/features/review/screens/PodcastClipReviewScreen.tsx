import { PodcastEpisodeReviewScreen } from "./PodcastEpisodeReviewScreen";
import { useAuthStore } from "@lumoralingo/store";
import { authService, getLocalPodcastClipAccess } from "@lumoralingo/api";
import { playMobileHaptic } from "../../../lib/mobileHaptics";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  parseReviewPodcastLocation,
  usePodcastReview,
} from "@lumoralingo/shared";
import { useLocalSearchParams, useRoute, useRouter } from "expo-router";
import {
  createAudioPlayer,
  type AudioPlayer,
  type AudioStatus,
} from "expo-audio";
import {
  Check,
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
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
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
import { BackChevronIcon } from "../../../components/ui/DirectionalIcons";

const absoluteAssetUrl = (assetUrl: string) => {
  if (/^https?:\/\//i.test(assetUrl)) return assetUrl;
  const baseUrl = authService.getBaseUrl().replace(/\/$/, "");
  return assetUrl.startsWith("/")
    ? `${baseUrl}${assetUrl}`
    : `${baseUrl}/${assetUrl}`;
};

const capturePlaybackGuard = () =>
  getLocalPodcastClipAccess()
    ? authService.captureLocalAdmissionGuard()
    : authService.captureRuntimeGuard();

export default function PodcastClipReviewScreen() {
  const params = useLocalSearchParams<{
    episode?: string;
    clip?: string;
    query?: string;
    review_scope?: string;
    review_source?: string;
  }>();
  const userId = useAuthStore((state) => state.user?.id);
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const router = useRouter();
  const { params: routeParams } = useRoute();
  // Preserve escapes in the nested return path, including the # bucket.
  const route = parseReviewPodcastLocation({
    ...params,
    returnTo: (routeParams as Record<string, unknown> | undefined)?.returnTo,
  });
  const episode = route.episodeId;
  if (route.invalid)
    return (
      <SafeScreen>
        <View style={{ padding: 24, gap: 16 }}>
          <Text
            accessibilityRole="alert"
            style={{ color: colors.text.primary }}
          >
            {t("learning:reviewWorkspace.selectionUnavailable")}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.replace(route.returnTo as never)}
            style={{ minHeight: 44, justifyContent: "center" }}
          >
            <Text style={{ color: colors.text.primary }}>
              {t("learning:reviewWorkspace.back")}
            </Text>
          </Pressable>
        </View>
      </SafeScreen>
    );
  if (Number.isSafeInteger(episode) && episode > 0)
    return (
      <PodcastEpisodeReviewScreen
        key={`${userId}:${episode}`}
        episodeId={episode}
        initialClipId={route.initialClipId}
        query={route.query}
        scope={route.scope}
        returnTo={route.returnTo}
      />
    );
  return <LegacyPodcastClipReviewScreen />;
}

function LegacyPodcastClipReviewScreen() {
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const { formatMessage, formatter, t } = useI18n();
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
  const [audioAttempt, setAudioAttempt] = useState(0);
  const current = data.currentItem;
  const clip = data.error || data.loading ? undefined : current?.clip;
  const assetId = clip?.asset_id;
  const assetSha256 = clip?.asset_sha256;
  const remoteAssetUrl = clip?.asset_url;
  const audioClip = useMemo(
    () => ({
      asset_id: assetId,
      asset_sha256: assetSha256,
      asset_url: remoteAssetUrl,
    }),
    [assetId, assetSha256, remoteAssetUrl],
  );
  const reviewError = data.error
    ? getMobileActionFailureFeedback(data.error, {
        titleDescriptor: describeMessage("podcast:review.unavailableTitle"),
        messageDescriptor: describeMessage(
          "podcast:clip.reviewUnavailableMessage",
        ),
      }).messageDescriptor
    : null;

  useEffect(() => {
    setPlaybackRate(1);
    setTranscriptVisible(false);
    setContextVisible(false);
    setReplayed(false);
  }, [current?.id, data.session?.id]);

  useEffect(() => {
    let cancelled = false;
    const guard = capturePlaybackGuard();
    setPlaying(false);
    setPlayerReady(false);
    setAudioError(false);
    let subscription: { remove: () => void } | null = null;
    let ownedPlayer: AudioPlayer | null = null;
    let releaseAudio: (() => void) | undefined;

    const release = () => {
      try {
        subscription?.remove();
      } catch {
        /* The native observer may be gone. */
      }
      subscription = null;
      const player = ownedPlayer;
      ownedPlayer = null;
      if (playerRef.current === player) playerRef.current = null;
      try {
        player?.pause();
      } catch {
        /* A stopped player may already be detached. */
      }
      try {
        player?.remove();
      } catch {
        /* Native teardown can race completion. */
      }
      releaseAudio?.();
      releaseAudio = undefined;
    };
    release();
    if (!audioClip.asset_id && !audioClip.asset_url) return release;

    const acquire = async () => {
      const local = getLocalPodcastClipAccess();
      if (local) {
        const lease = await local.audio(audioClip);
        if (cancelled || !guard()) {
          lease.release();
          return null;
        }
        releaseAudio = lease.release;
        return { uri: lease.uri };
      }
      const token = await authService.getAccessToken();
      if (cancelled || !guard()) return null;
      return {
        uri: absoluteAssetUrl(audioClip.asset_url!),
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      };
    };
    void acquire()
      .then((source) => {
        if (cancelled || !guard() || !source) {
          release();
          return;
        }
        const player = createAudioPlayer(source, {
          downloadFirst: true,
          updateInterval: 200,
        });
        ownedPlayer = player;
        playerRef.current = player;
        subscription = player.addListener(
          "playbackStatusUpdate",
          (status: AudioStatus) => {
            if (cancelled || !guard() || playerRef.current !== player) return;
            setPlayerReady(status.isLoaded && !status.error);
            setPlaying(status.playing);
            if (status.error) setAudioError(true);
          },
        );
      })
      .catch(() => {
        release();
        if (!cancelled && guard()) setAudioError(true);
      });

    return () => {
      cancelled = true;
      release();
    };
  }, [audioClip, current?.id, data.session?.id, audioAttempt]);

  useEffect(() => {
    if (playerReady) playerRef.current?.setPlaybackRate(playbackRate);
  }, [playbackRate, playerReady]);

  const togglePlay = useCallback(() => {
    const player = playerRef.current;
    if (!player) return;
    try {
      if (playing) player.pause();
      else player.play();
    } catch {
      setAudioError(true);
    }
  }, [playing]);

  const replay = useCallback(() => {
    const player = playerRef.current;
    if (!player) return;
    const guard = capturePlaybackGuard();
    setReplayed(true);
    void player
      .seekTo(0)
      .then(() => {
        if (guard() && playerRef.current === player) player.play();
      })
      .catch(() => {
        if (guard() && playerRef.current === player) setAudioError(true);
      });
  }, []);

  const toggleSpeed = useCallback(() => {
    const next = playbackRate === 1 ? 0.8 : 1;
    setPlaybackRate(next);
    playerRef.current?.setPlaybackRate(next);
    playMobileHaptic("selection");
  }, [playbackRate]);

  const answer = useCallback(
    (outcome: "understood" | "still_unclear") => {
      const current = capturePlaybackGuard();
      void actions
        .answer(outcome, {
          transcript: transcriptVisible,
          context: contextVisible,
          slow_playback: playbackRate < 1,
          replay: replayed,
        })
        .then((result) => {
          if (result) {
            playMobileHaptic(
              result.session.status === "completed" ? "complete" : "confirm",
              current,
            );
          }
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
          accessibilityLabel={t("podcast:review.back")}
          className="h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-card"
          style={nativeWindFallbacks.borderDefault}
          onPress={goBack}
        >
          <BackChevronIcon size={20} color={colors.text.secondary} />
        </TouchableOpacity>
        <View className="ms-3 flex-1">
          <Text className="font-bold text-text-primary">
            {t("podcast:review.title")}
          </Text>
          <Text className="mt-0.5 text-xs text-text-muted">
            {data.session
              ? t("podcast:review.queueProgress", {
                  current: formatter.formatNumber(
                    Math.min(
                      data.session.current_position + 1,
                      data.session.total_count,
                    ),
                  ),
                  total: formatter.formatNumber(data.session.total_count),
                  queue: t(
                    queueKind === "new"
                      ? "podcast:review.queues.new"
                      : "podcast:review.queues.due",
                  ),
                })
              : t(
                  queueKind === "new"
                    ? "podcast:review.queues.new"
                    : "podcast:review.queues.due",
                )}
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
            <Text className="mt-3 text-xs text-text-muted">
              {t("podcast:review.loadingClips")}
            </Text>
          </View>
        ) : data.error ? (
          <View
            className="rounded-3xl border border-border-default bg-surface-card p-5"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="font-bold text-status-error-fg">
              {t("podcast:review.unavailableTitle")}
            </Text>
            <Text className="mt-2 text-sm leading-5 text-text-secondary">
              {reviewError ? formatMessage(reviewError) : null}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => void actions.load(true)}
              className="mt-3 min-h-11 justify-center"
            >
              <Text className="text-center font-semibold text-text-primary">
                {t("podcast:actions.tryAgain")}
              </Text>
            </Pressable>
          </View>
        ) : data.completed || !current || !clip ? (
          <View
            className="items-center rounded-[28px] border border-border-default bg-surface-card p-8"
            style={nativeWindFallbacks.borderDefault}
          >
            <Check size={28} color={colors.status.success} />
            <Text className="mt-4 text-xl font-bold text-text-primary">
              {t("podcast:review.completeTitle")}
            </Text>
            <Text className="mt-2 text-center text-sm leading-6 text-text-secondary">
              {t("podcast:review.completeMessage")}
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
                  {clip.source_title || t("podcast:clip.sourceFallback")}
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
                label={t("podcast:clip.replayTitle")}
                disabled={!playerReady}
                onPress={replay}
                icon={<Repeat2 size={18} color={colors.text.secondary} />}
              />
              <RoundAction
                label={t(
                  playing
                    ? "podcast:clip.pauseTitle"
                    : "podcast:clip.playTitle",
                )}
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
                label={t("podcast:clip.playbackSpeed", {
                  rate: `${formatter.formatNumber(playbackRate)}×`,
                })}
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
              <View className="mt-3">
                <Text className="text-center text-xs text-status-error-fg">
                  {t("podcast:review.audio.clipLoadMessage")}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setAudioAttempt((value) => value + 1)}
                  className="min-h-11 justify-center"
                >
                  <Text className="text-center font-semibold text-text-primary">
                    {t("podcast:actions.tryAgain")}
                  </Text>
                </Pressable>
              </View>
            ) : null}

            <View className="mt-6 flex-row gap-2">
              <RoundAction
                compact
                label={t("podcast:clip.showTranscript")}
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
                label={t("podcast:clip.showContext")}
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
                  {t("podcast:clip.stillUnclear")}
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
                  {t("podcast:clip.understood")}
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
