import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { createAudioPlayer, type AudioPlayer } from "expo-audio";
import {
  authService,
  getLocalPodcastClipAccess,
  type ReviewWorkspaceScope,
} from "@lumoralingo/api";
import {
  getPodcastReviewClipId,
  reviewPodcastParams,
  usePodcastEpisodeReview,
} from "@lumoralingo/shared";
import { mobileRoutes } from "../../../navigation/routes";
import { useI18n } from "@lumoralingo/i18n/react";
import { Pause, Play, List, RotateCcw, ChevronLeft } from "lucide-react-native";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import { SafeScreen } from "../../../components/ui/SafeScreen";
import { NativeBottomSheet } from "../../../components/ui/NativeBottomSheet";
import { ReadFailureRow } from "../../../components/ui/ReadFailureRow";
import { useMobileTheme } from "../../../theme/mobileThemeContext";
import {
  mobileAudioOwnership,
  type MobileAudioOwnershipLease,
} from "../../../services/MobileAudioOwnership";
import { rgbaToken } from "../../../styles/tokens";

export function PodcastEpisodeReviewScreen({
  episodeId,
  initialClipId,
  query,
  returnTo,
  scope,
}: {
  episodeId: number;
  initialClipId?: number;
  query?: string;
  returnTo: string;
  scope?: ReviewWorkspaceScope;
}) {
  const { data, actions } = usePodcastEpisodeReview({
    cache: getMobileClientCache(),
    episodeId,
    initialClipId,
    query,
    scope,
  });
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const router = useRouter();
  const [focused, setFocused] = useState(false);
  const [foreground, setForeground] = useState(
    AppState.currentState === "active",
  );
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) =>
      setForeground(state === "active"),
    );
    return () => subscription.remove();
  }, []);
  const [agenda, setAgenda] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState(false);
  const [rate, setRate] = useState<1 | 0.8>(1);
  const [transcript, setTranscript] = useState(false);
  const [context, setContext] = useState(false);
  const [audioError, setAudioError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const playerRef = useRef<AudioPlayer | null>(null);
  const ownership = useRef<MobileAudioOwnershipLease | null>(null);
  const clip = data.clip;
  const identity = useMemo(
    () =>
      clip
        ? {
            asset_id: clip.asset_id,
            asset_sha256: clip.asset_sha256,
            asset_url: clip.asset_url,
          }
        : null,
    [clip?.asset_id, clip?.asset_sha256, clip?.asset_url],
  );
  useEffect(() => {
    setRate(1);
    setTranscript(false);
    setContext(false);
  }, [clip?.id]);
  useEffect(() => {
    let cancelled = false;
    const guard = authService.captureLocalAdmissionGuard();
    let releaseAudio: (() => void) | undefined;
    let player: AudioPlayer | null = null;
    let subscription: { remove: () => void } | undefined;
    setPlaying(false);
    setReady(false);
    setAudioError(false);
    const cleanup = () => {
      subscription?.remove();
      subscription = undefined;
      if (playerRef.current === player) playerRef.current = null;
      try {
        player?.pause();
        player?.remove();
      } catch {
        /* Native teardown may already have run. */
      }
      player = null;
      releaseAudio?.();
      releaseAudio = undefined;
      ownership.current?.release();
      ownership.current = null;
    };
    if (identity && focused && foreground) {
      const local = getLocalPodcastClipAccess();
      if (!local) setAudioError(true);
      else
        void local
          .audio(identity)
          .then((lease) => {
            if (cancelled || !guard()) {
              lease.release();
              return;
            }
            releaseAudio = lease.release;
            player = createAudioPlayer(
              { uri: lease.uri },
              { updateInterval: 200 },
            );
            playerRef.current = player;
            subscription = player.addListener(
              "playbackStatusUpdate",
              (status) => {
                if (!cancelled && guard()) {
                  setReady(status.isLoaded && !status.error);
                  setPlaying(status.playing);
                  if (status.error) setAudioError(true);
                }
              },
            );
          })
          .catch(() => {
            cleanup();
            if (!cancelled && guard()) setAudioError(true);
          });
    }
    return () => {
      cancelled = true;
      cleanup();
    };
  }, [identity, clip?.id, focused, foreground, attempt]);
  const play = async (replay = false) => {
    const player = playerRef.current;
    if (!player || !ready || !focused || !foreground) return;
    if (!replay && playing) {
      player.pause();
      return;
    }
    const current = authService.captureLocalAdmissionGuard();
    try {
      const lease = await mobileAudioOwnership.claim({
        kind: "podcast-review",
        ownerId: `review-clip:${clip!.id}`,
        stop: () => {
          if (playerRef.current === player) player.pause();
        },
        pause: () => {
          if (playerRef.current === player) player.pause();
        },
      });
      if (!current() || playerRef.current !== player || !lease.isCurrent()) {
        lease.release();
        return;
      }
      ownership.current = lease;
      if (replay) {
        actions.markAssistance("replay");
        await player.seekTo(0);
      }
      if (current() && playerRef.current === player && lease.isCurrent()) {
        player.setPlaybackRate(rate);
        player.play();
      }
    } catch {
      if (current() && playerRef.current === player) setAudioError(true);
    }
  };
  const entriesFailed = data.errorSource === "entries";
  const continuationFailed = data.errorSource === "continuation";
  const reviewErrorMessage =
    data.scopeConflict === "saved-answers"
      ? t("learning:reviewWorkspace.scopeConflictSaved")
      : data.scopeConflict
        ? t("learning:reviewWorkspace.scopeConflict")
        : entriesFailed
          ? t("podcast:review.mobile.entriesUnavailable")
          : continuationFailed
            ? t("podcast:review.mobile.continuationUnavailable")
            : t("podcast:review.mobile.queueUnavailable");
  const button = (
    label: string,
    onPress: () => void,
    selected = false,
    disabled = false,
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      onPress={onPress}
      disabled={disabled}
      style={{
        minHeight: 44,
        paddingHorizontal: 16,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 12,
        backgroundColor: selected
          ? colors.action.primaryBg
          : colors.surface.raised,
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <Text
        style={{
          fontSize: 13,
          fontWeight: "600",
          color: selected ? colors.text.inverse : colors.text.primary,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
  return (
    <SafeScreen>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          padding: 16,
          gap: 12,
        }}
      >
        <Pressable
          hitSlop={12}
          onPress={() => router.replace(returnTo as never)}
          accessibilityLabel={t("learning:reviewWorkspace.back")}
        >
          <ChevronLeft color={colors.text.primary} size={22} />
        </Pressable>
        <Text
          numberOfLines={1}
          style={{ flex: 1, fontWeight: "600", color: colors.text.primary }}
        >
          {clip?.title ?? t("learning:reviewWorkspace.podcast")}
        </Text>
        <Pressable
          hitSlop={12}
          accessibilityLabel={t("learning:reviewWorkspace.agenda")}
          onPress={() => setAgenda(true)}
        >
          <List color={colors.text.primary} size={22} />
        </Pressable>
      </View>
      <ScrollView
        contentContainerStyle={{ padding: 20, gap: 20, paddingBottom: 32 }}
      >
        {!data.error && (data.loading || data.retrying) ? (
          <ActivityIndicator
            accessible
            accessibilityLabel={t("podcast:review.loadingClips")}
            accessibilityRole="progressbar"
            color={colors.text.primary}
          />
        ) : null}
        {data.error ? (
          <ReadFailureRow
            message={reviewErrorMessage}
            onRetry={
              data.scopeConflict === "saved-answers" || continuationFailed
                ? undefined
                : () => void actions.retry()
            }
            retryAccessibilityLabel={t(
              entriesFailed
                ? "podcast:review.mobile.reloadEntries"
                : "podcast:review.mobile.reloadQueue",
            )}
            retrying={
              data.retrying ||
              (entriesFailed ? data.isRefreshing : data.submitting)
            }
            variant="footer"
          />
        ) : null}
        {data.selectionUnavailable && !data.error && !data.retrying ? (
          <View style={{ gap: 12 }}>
            <Text style={{ color: colors.text.primary }}>
              {t("learning:reviewWorkspace.selectionUnavailable")}
            </Text>
            {button(t("learning:reviewWorkspace.back"), () =>
              router.replace(returnTo as never),
            )}
          </View>
        ) : null}
        {clip ? (
          <>
            <Text style={{ color: colors.text.muted, fontSize: 12 }}>
              {clip.source_title}
            </Text>
            <Text
              style={{
                color: colors.text.primary,
                fontSize: 22,
                fontWeight: "600",
                lineHeight: 30,
              }}
            >
              {clip.title}
            </Text>
            <Text style={{ color: colors.text.muted, fontSize: 12 }}>
              {formatter.formatDuration(data.current?.start_seconds ?? 0)} –{" "}
              {formatter.formatDuration(data.current?.end_seconds ?? 0)}
            </Text>
            <View style={{ alignItems: "center", marginVertical: 16, gap: 18 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t(
                  playing ? "podcast:clip.pause" : "podcast:clip.play",
                )}
                disabled={!ready}
                onPress={() => void play()}
                style={{
                  width: 84,
                  height: 84,
                  borderRadius: 42,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.action.primaryBg,
                  opacity: ready ? 1 : 0.4,
                }}
              >
                {playing ? (
                  <Pause color={colors.text.inverse} size={30} />
                ) : (
                  <Play color={colors.text.inverse} size={30} />
                )}
              </Pressable>
              <Pressable
                onPress={() => void play(true)}
                disabled={!ready}
                accessibilityLabel={t("podcast:review.replay")}
                style={{
                  flexDirection: "row",
                  gap: 8,
                  minHeight: 44,
                  alignItems: "center",
                }}
              >
                <RotateCcw size={16} color={colors.text.secondary} />
                <Text style={{ color: colors.text.secondary }}>
                  {t("podcast:review.replay")}
                </Text>
              </Pressable>
            </View>
            {audioError ? (
              <ReadFailureRow
                message={t("podcast:review.mobile.audioUnavailable")}
                onRetry={() => setAttempt((value) => value + 1)}
                retryAccessibilityLabel={t("podcast:review.mobile.reloadAudio")}
                variant="footer"
              />
            ) : null}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {button(
                `${rate}×`,
                () => {
                  const next = rate === 1 ? 0.8 : 1;
                  setRate(next);
                  playerRef.current?.setPlaybackRate(next);
                  if (next < 1) actions.markAssistance("slow_playback");
                },
                rate < 1,
              )}
              {button(
                t("podcast:clip.transcript"),
                () => {
                  if (!transcript) actions.markAssistance("transcript");
                  setTranscript((value) => !value);
                },
                transcript,
              )}
              {button(
                t("podcast:review.context"),
                () => {
                  if (!context) actions.markAssistance("context");
                  setContext((value) => !value);
                },
                context,
              )}
            </View>
            {transcript ? (
              <Text
                selectable
                style={{
                  fontSize: 17,
                  lineHeight: 30,
                  color: colors.text.primary,
                }}
              >
                {clip.transcript}
              </Text>
            ) : null}
            {context ? (
              <View style={{ gap: 10 }}>
                {[clip.previous_context, clip.next_context]
                  .filter(Boolean)
                  .map((text, index) => (
                    <Text
                      key={index}
                      selectable
                      style={{
                        fontSize: 14,
                        lineHeight: 25,
                        color: colors.text.secondary,
                      }}
                    >
                      {text}
                    </Text>
                  ))}
              </View>
            ) : null}
            {data.canAnswer ? (
              <View style={{ flexDirection: "row", gap: 12, marginTop: 12 }}>
                {button(
                  t("podcast:review.stillUnclear"),
                  () => void actions.answer("still_unclear"),
                  false,
                  data.submitting,
                )}
                {button(
                  t("podcast:review.gotIt"),
                  () => void actions.answer("understood"),
                  true,
                  data.submitting,
                )}
              </View>
            ) : data.needsPreparation ? (
              button(
                t("learning:reviewWorkspace.prepareBatch"),
                () => void actions.prepare(),
                true,
                data.submitting,
              )
            ) : data.errorSource !== "queue" ? (
              <Text style={{ color: colors.text.muted, fontSize: 12 }}>
                {t("learning:reviewWorkspace.readOnly")}
              </Text>
            ) : null}
          </>
        ) : null}
        {data.completed
          ? data.canContinueScope
            ? button(
                t("common:actions.continue"),
                () =>
                  void actions.continueScope().then((task) => {
                    const clipId = getPodcastReviewClipId(task);
                    if (task && clipId !== null)
                      router.replace(
                        mobileRoutes.podcastEpisodeReview(
                          Number(task.unit_id.slice(8)),
                          reviewPodcastParams(Number(task.unit_id.slice(8)), {
                            clipId,
                            query,
                            scope,
                            returnTo,
                          }),
                        ) as never,
                      );
                  }),
                true,
                data.continuing,
              )
            : button(t("learning:reviewWorkspace.back"), () =>
                router.replace(returnTo as never),
              )
          : null}
      </ScrollView>
      {agenda ? (
        <NativeBottomSheet
          visible
          onDismiss={() => setAgenda(false)}
          snapPoints={["100%"]}
        >
          <View style={{ flex: 1, padding: 16 }}>
            <Text
              style={{
                color: colors.text.primary,
                fontSize: 18,
                fontWeight: "600",
                marginBottom: 12,
              }}
            >
              {t("learning:reviewWorkspace.agenda")}
            </Text>
            <FlatList
              data={data.items}
              keyExtractor={(item) => item.id}
              initialNumToRender={10}
              onEndReached={actions.loadMore}
              renderItem={({ item }) => (
                <Pressable
                  onPress={() => {
                    actions.select(item);
                    setAgenda(false);
                  }}
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    marginBottom: 8,
                    backgroundColor:
                      item.id === data.current?.id
                        ? rgbaToken(colors.action.primaryBgRgb, 0.12)
                        : colors.surface.raised,
                  }}
                >
                  <Text style={{ color: colors.text.muted, fontSize: 11 }}>
                    {formatter.formatDuration(item.start_seconds ?? 0)} –{" "}
                    {formatter.formatDuration(item.end_seconds ?? 0)}
                    {data.answeredIds.has(item.task.item_id) ? " ✓" : ""}
                  </Text>
                  <Text
                    numberOfLines={3}
                    style={{
                      color: colors.text.primary,
                      fontSize: 14,
                      lineHeight: 23,
                      marginTop: 4,
                    }}
                  >
                    {item.text}
                  </Text>
                </Pressable>
              )}
            />
          </View>
        </NativeBottomSheet>
      ) : null}
    </SafeScreen>
  );
}
