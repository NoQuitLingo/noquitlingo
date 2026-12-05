import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Keyboard,
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import {
  AudioLines,
  Check,
  Pause,
  Play,
  Scissors,
  X,
} from "lucide-react-native";
import {
  authService,
  lexicalMasteryApi,
  type PodcastRecentQuestionRequest,
} from "@lumoralingo/api";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { usePodcastStore, useSettingsStore } from "@lumoralingo/store";
import {
  buildRecentPodcastLookup,
  getActionFailureFeedback,
  recentPodcastWords,
  usePodcastRecentTranscription,
  useRecentPodcastClipSave,
  useRecentPodcastQuestions,
  type PodcastRecentTranscription,
} from "@lumoralingo/shared";
import { useModalSheetMotion } from "../../components/ui/useModalSheetMotion";
import { DictionaryModal } from "../../components/DictionaryModal";
import {
  DictionaryConversationComposer,
  DictionaryConversationSection,
} from "../../components/DictionaryConversationSection";
import { useEventCallback } from "../../hooks/useEventCallback";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import { createMobileFollowUpStreamClient } from "../../contextualLookup/mobileContextualLookupStreamClient";
import { audioService } from "../../services/AudioService";
import { mobileAudioOwnership } from "../../services/MobileAudioOwnership";
import { mobileStorage } from "../../lib/mmkvStorage";
import { useActiveMobilePersistenceScopeKey } from "../../lib/useActiveMobilePersistenceScopeKey";
import { useEffectiveHighlightSets } from "../../lib/activeWordbookSnapshot";
import { playMobileHaptic } from "../../lib/mobileHaptics";
import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import {
  getActiveNativeDialog,
  showNativeAlert,
} from "../../components/ui/nativeDialog";
import {
  getActiveNativeNotice,
  showNativeNotice,
  subscribeToNativeNotices,
  type NativeNoticeRequest,
} from "../../components/ui/nativeNotice";
import { NativeNoticeHost } from "../../components/ui/NativeNoticeHost";
import { saveRecentPodcastClip } from "./podcastClipUploadQueue";
import { formatClockTime } from "./podcastHomeHelpers";
import { useRecentClipReplay } from "./useRecentClipReplay";
import { PodcastSheetFrame } from "./PodcastSheetFrame";
import {
  usePodcastClipShake,
  type ShakeResumeDelay,
} from "./usePodcastClipShake";
import { useAiFeaturePermission } from "../ai-consent/useAiPermissions";

const SAVE_CLIP_USED_KEY = "podcast-recent-clip-save-used";
const SHAKE_DELAY_SHOWN_KEY = "podcast-clip-shake-delay-notice-shown";

function showPlaybackHint(signal?: AbortSignal) {
  void showNativeAlert({
    title: describeMessage("player:actions.clip"),
    message: describeMessage("player:recentTranscription.notReady"),
    dedupeKey: "podcast-recent-clip-not-ready",
    signal,
  });
}

type ClipProps = {
  episodeId: number;
  sourceIdentity: string | null;
  title: string;
  shakeEnabled: boolean;
};

export function PodcastRecentClip(props: ClipProps) {
  const { allowed, canUse, confirm } = useAiFeaturePermission("clip");
  if (!allowed) return null;
  return (
    <PermittedPodcastRecentClip {...props} canUse={canUse} confirm={confirm} />
  );
}

function PermittedPodcastRecentClip({
  episodeId,
  sourceIdentity,
  title,
  shakeEnabled,
  canUse,
  confirm,
}: ClipProps & { canUse: () => boolean; confirm: () => Promise<boolean> }) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(panelStyles);
  const { STYLE_PLAYER_SPEED_OPTION } = usePodcastStyles();
  const scope = useActiveMobilePersistenceScopeKey();
  const currentEpisodeId = usePodcastStore((state) => state.currentEpisode?.id);
  const isPlaying = usePodcastStore(
    (state) => state.currentEpisode?.id === episodeId && state.isPlaying,
  );
  const identity =
    sourceIdentity && currentEpisodeId === episodeId
      ? `${scope}:${episodeId}:${sourceIdentity}`
      : null;
  const pausedPlayback = useRef<{
    identity: string;
    generation: number;
    runtimeCurrent: () => boolean;
  } | null>(null);
  const controller = usePodcastRecentTranscription({
    episodeId,
    identity,
    canUpload: canUse,
    confirmUpload: confirm,
    snapshot: async (seconds) => {
      if (
        !canUse() ||
        usePodcastStore.getState().currentEpisode?.id !== episodeId
      )
        return null;
      return audioService.snapshotRecentAudio(seconds);
    },
    pause: () => {
      const playback = usePodcastStore.getState();
      if (playback.currentEpisode?.id !== episodeId) return;
      const owner = mobileAudioOwnership.getSnapshot();
      pausedPlayback.current =
        identity &&
        owner?.kind === "podcast-normal" &&
        (playback.isPlaying || playback.isBuffering)
          ? {
              identity,
              generation: owner.generation,
              runtimeCurrent: authService.captureRuntimeGuard(),
            }
          : null;
      return audioService.pause();
    },
    prepareAudio: true,
    waitForCapture: true,
  });
  const { clear, state } = controller;
  const clipShakeEnabled = useSettingsStore(
    (settings) => settings.podcastClipShakeEnabled,
  );
  const clipShakeStrength = useSettingsStore(
    (settings) => settings.podcastClipShakeStrength,
  );
  const canListen =
    shakeEnabled &&
    clipShakeEnabled &&
    Boolean(identity) &&
    isPlaying &&
    (state.status === "idle" || state.status === "notReady");
  const canShake = useEventCallback(() => {
    const playback = usePodcastStore.getState();
    return (
      canListen &&
      canUse() &&
      useSettingsStore.getState().podcastClipShakeEnabled &&
      playback.currentEpisode?.id === episodeId &&
      playback.isPlaying &&
      !getActiveNativeDialog()
    );
  });
  const pendingDelay = useRef<
    (ShakeResumeDelay & { identity: string | null }) | null
  >(null);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") pendingDelay.current = null;
    });
    return () => sub.remove();
  }, []);
  const takeResumeDelay = useEventCallback(() => {
    const pending = pendingDelay.current;
    pendingDelay.current = null;
    return pending &&
      pending.identity === identity &&
      shakeEnabled &&
      clipShakeEnabled &&
      AppState.currentState === "active" &&
      performance.now() <= pending.expiresAt &&
      !getActiveNativeNotice() &&
      mobileStorage.getItem(SHAKE_DELAY_SHOWN_KEY) !== "true"
      ? pending.seconds
      : null;
  });
  const onShake = useEventCallback(
    (isListening: () => boolean, delay?: ShakeResumeDelay) => {
      const canStart = () => isListening() && canShake();
      void controller.transcribe({
        canStart,
        onAccepted: () => playMobileHaptic("gesture"),
        onCaptured: () => {
          pendingDelay.current = delay ? { ...delay, identity } : null;
        },
        onNotReady: () =>
          showNativeNotice({
            message: describeMessage(
              "player:recentTranscription.shakeNotReady",
            ),
            dedupeKey: "podcast-recent-clip-shake-not-ready",
            durationMs: 3000,
          }),
      });
    },
  );
  const reportedMissingSensor = useRef(false);
  const onShakeUnavailable = useEventCallback(() => {
    if (reportedMissingSensor.current || !canShake()) return;
    reportedMissingSensor.current = true;
    showNativeNotice({
      message: describeMessage("player:recentTranscription.shakeUnavailable"),
      singleLine: true,
      dedupeKey: "podcast-clip-shake-unavailable",
    });
  });
  usePodcastClipShake(
    canListen,
    clipShakeStrength,
    onShake,
    onShakeUnavailable,
    identity,
  );
  useEffect(() => {
    if (state.status === "idle" || state.status === "notReady") {
      pausedPlayback.current = null;
    }
    if (state.status !== "notReady") return;
    const alert = new AbortController();
    showPlaybackHint(alert.signal);
    return () => alert.abort();
  }, [state]);

  const resumePlayback = useCallback(() => {
    const paused = pausedPlayback.current;
    pausedPlayback.current = null;
    const playback = usePodcastStore.getState();
    if (
      paused?.identity === identity &&
      paused.runtimeCurrent() &&
      paused.generation === mobileAudioOwnership.getSnapshot()?.generation &&
      playback.currentEpisode?.id === episodeId &&
      !playback.isPlaying &&
      !playback.isBuffering &&
      !playback.playbackError
    ) {
      void audioService.resume({ restartFinishedEpisode: false });
    }
  }, [episodeId, identity]);
  useEffect(
    () => () => {
      if (!canUse()) resumePlayback();
    },
    [canUse, resumePlayback],
  );
  const dismiss = () => {
    clear();
    resumePlayback();
  };
  return (
    <>
      <Pressable
        testID="podcast-recent-clip-action"
        accessibilityRole="button"
        accessibilityLabel={t("player:recentTranscription.action")}
        onPress={() => {
          if (!canUse()) return;
          if (sourceIdentity && currentEpisodeId !== episodeId)
            showPlaybackHint();
          else
            void controller.transcribe({
              onAccepted: () => {
                pendingDelay.current = null;
              },
            });
        }}
        style={[STYLE_PLAYER_SPEED_OPTION, styles.trigger]}
      >
        <AudioLines size={18} color={colors.text.muted} />
        <Text
          className="font-mono text-[11px] font-bold"
          style={styles.triggerLabel}
          numberOfLines={1}
        >
          {t("player:actions.clip")}
        </Text>
      </Pressable>
      {state.status !== "idle" && state.status !== "notReady" ? (
        <RecentClipSheet
          controller={controller}
          onDismiss={dismiss}
          takeResumeDelay={takeResumeDelay}
          title={title}
        />
      ) : null}
    </>
  );
}

function RecentClipSheet({
  controller,
  onDismiss,
  takeResumeDelay,
  title,
}: {
  controller: PodcastRecentTranscription;
  onDismiss: () => void;
  takeResumeDelay: () => number | null;
  title: string;
}) {
  const { t, formatMessage } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(panelStyles);
  const { height } = useWindowDimensions();
  const { state } = controller;
  const segment = state.segment ?? null;
  const highlights = useEffectiveHighlightSets();
  const transcript = segment?.transcript ?? "";
  const words = useMemo(
    () => recentPodcastWords(transcript, highlights),
    [transcript, highlights],
  );
  const save = useRecentPodcastClipSave(segment, saveRecentPodcastClip);
  // Keep the label stable until the next sheet opens.
  const [showSaveLabel] = useState(
    () => mobileStorage.getItem(SAVE_CLIP_USED_KEY) !== "true",
  );
  const saveLabel = t(
    save.status === "saved"
      ? "player:recentTranscription.saved"
      : "player:recentTranscription.saveClip",
  );
  const replay = useRecentClipReplay(save.prepared, segment?.replayAudio);
  const [closing, setClosing] = useState(false);
  const [resumeNotice, setResumeNotice] = useState<NativeNoticeRequest | null>(
    null,
  );
  const clearResumeNotice = useCallback(() => setResumeNotice(null), []);
  useEffect(() => {
    if (!resumeNotice) return;
    const sub = AppState.addEventListener("change", (next) => {
      if (next !== "active") clearResumeNotice();
    });
    // Don't replay this opening hint after a higher-priority notice or a return.
    const onQueueChange = () => {
      if (getActiveNativeNotice()) clearResumeNotice();
    };
    const unsubscribe = subscribeToNativeNotices(onQueueChange);
    onQueueChange();
    return () => {
      sub.remove();
      unsubscribe();
    };
  }, [clearResumeNotice, resumeNotice]);
  const motion = useModalSheetMotion(
    !closing,
    () => {
      replay.pause();
      Keyboard.dismiss();
      setClosing(true);
    },
    height,
  );
  useEffect(() => {
    if (closing && !motion.presented) onDismiss();
  }, [closing, motion.presented, onDismiss]);
  const learningLanguage = useSettingsStore((s) => s.learningLanguage);
  const explanationLocale = useSettingsStore((s) => s.explanationLocale);
  const { allowed: phraseAllowed, canUse: canExplain } = useAiFeaturePermission(
    "phrase",
    Boolean(segment),
  );
  const client = useMemo(
    () =>
      createMobileFollowUpStreamClient<PodcastRecentQuestionRequest>(
        `/api/podcast/episode/${segment?.episodeId ?? 0}/recent-follow-up`,
        { canUse: canExplain },
      ),
    [canExplain, segment?.episodeId],
  );
  const conversation = useRecentPodcastQuestions({
    segment: phraseAllowed ? segment : null,
    client,
    learningLanguage,
    explanationLocale,
  });
  const dictionary = useWordExplainer();
  const wordPressOrigin = useRef<{ pageX: number; pageY: number } | null>(null);
  const lookup = (
    word: string,
    offset = segment?.transcript.indexOf(word) ?? 0,
  ) => {
    if (!segment) return;
    replay.pause();
    dictionary.openLookup(
      buildRecentPodcastLookup(segment, word, Math.max(0, offset), title),
    );
  };
  const markKnown = async (word: string) => {
    const current = authService.captureLocalAdmissionGuard();
    try {
      await lexicalMasteryApi.set({ text: word, mastered: true });
      if (!current()) return false;
      dictionary.recordLookupInteraction({
        type: "vocabulary_mastery_changed",
        mastered: true,
      });
      return true;
    } catch (error) {
      if (current())
        showNativeNotice({
          message: getActionFailureFeedback(error).messageDescriptor,
          tone: "warning",
        });
      return false;
    }
  };
  const { status } = state;
  const canShowResumeNotice =
    !closing && status !== "unavailable" && status !== "error";
  const message = state.message
    ? formatMessage(state.message)
    : status === "loading"
      ? t("player:recentTranscription.loading")
      : status === "empty"
        ? t("player:recentTranscription.empty")
        : t("player:recentTranscription.unavailable");
  return (
    <PodcastSheetFrame
      motion={motion}
      maxHeight="85%"
      testIDPrefix="podcast-recent-clip"
      onShow={() => {
        const seconds = takeResumeDelay();
        if (seconds === null || !canShowResumeNotice) return;
        setResumeNotice({
          id: -1,
          tone: "info",
          layout: "wide",
          durationMs: 4500,
          message: describeMessage(
            "player:recentTranscription.shakeResumeDelay",
            { seconds },
          ),
          onPresented: () =>
            mobileStorage.setItem(SHAKE_DELAY_SHOWN_KEY, "true"),
        });
      }}
      noticeHost={
        <NativeNoticeHost
          fallbackNotice={canShowResumeNotice ? resumeNotice : null}
          onDismissFallback={clearResumeNotice}
        />
      }
    >
      <View style={styles.sheetContent}>
        <View style={styles.header}>
          <View style={styles.heading}>
            <Text accessibilityRole="header" style={styles.title}>
              {t("podcast:intensive.clip")}
            </Text>
            {segment ? (
              <Text style={styles.timeRange}>
                {`${formatClockTime(segment.startSeconds)} – ${formatClockTime(segment.endSeconds)}`}
              </Text>
            ) : null}
          </View>
          {segment ? (
            <Pressable
              testID="podcast-recent-clip-replay"
              accessibilityRole="button"
              accessibilityLabel={t(
                replay.playing
                  ? "player:actions.pauseAudio"
                  : "player:actions.replay",
              )}
              accessibilityState={{ disabled: !replay.ready }}
              disabled={!replay.ready}
              onPress={() => void replay.toggle()}
              style={[styles.icon, !replay.ready && styles.disabled]}
            >
              {replay.playing ? (
                <Pause size={20} color={colors.text.primary} />
              ) : (
                <Play size={20} color={colors.text.primary} />
              )}
            </Pressable>
          ) : null}
          <Pressable
            testID="podcast-recent-clip-save"
            accessibilityRole="button"
            accessibilityLabel={saveLabel}
            accessibilityState={{
              disabled:
                !save.prepared ||
                !replay.ready ||
                save.status === "saving" ||
                save.status === "saved",
              busy: save.status === "saving",
            }}
            disabled={
              !save.prepared ||
              !replay.ready ||
              save.status === "saving" ||
              save.status === "saved"
            }
            onPress={() => {
              void save.save();
              if (showSaveLabel)
                mobileStorage.setItem(SAVE_CLIP_USED_KEY, "true");
            }}
            style={[
              styles.save,
              (!save.prepared || !replay.ready) && styles.disabled,
            ]}
          >
            {save.status === "saving" ? (
              <ActivityIndicator color={colors.text.primary} />
            ) : save.status === "saved" ? (
              <Check size={18} color={colors.text.primary} />
            ) : (
              <Scissors size={18} color={colors.text.primary} />
            )}
            {showSaveLabel ? (
              <Text style={styles.label}>{saveLabel}</Text>
            ) : null}
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("common:actions.close")}
            onPress={motion.close}
            style={styles.icon}
          >
            <X size={20} color={colors.text.primary} />
          </Pressable>
        </View>
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          testID="podcast-recent-clip-scroll"
        >
          {!segment ? (
            <View style={styles.status}>
              {status === "loading" ? (
                <ActivityIndicator color={colors.text.primary} />
              ) : null}
              <Text accessibilityLiveRegion="polite" style={styles.secondary}>
                {message}
              </Text>
            </View>
          ) : (
            <>
              {replay.failed ? (
                <Text style={styles.secondary}>
                  {t("player:recentTranscription.unavailable")}
                </Text>
              ) : null}
              <Text
                testID="podcast-recent-clip-transcript"
                style={styles.transcript}
              >
                {words.map((token) =>
                  token.isWord ? (
                    <Text
                      key={token.offset}
                      accessibilityRole="button"
                      style={
                        token.highlight === "study"
                          ? styles.studyWord
                          : token.highlight === "wordbook"
                            ? styles.wordbookWord
                            : undefined
                      }
                      onPressIn={({ nativeEvent: { pageX, pageY } }) => {
                        wordPressOrigin.current = { pageX, pageY };
                      }}
                      onPress={({ nativeEvent }) => {
                        const origin = wordPressOrigin.current;
                        wordPressOrigin.current = null;
                        // Short transcripts can keep an inline Text press during a swipe.
                        if (
                          origin &&
                          (Math.abs(nativeEvent.pageX - origin.pageX) > 12 ||
                            Math.abs(nativeEvent.pageY - origin.pageY) > 12)
                        ) {
                          return;
                        }
                        lookup(token.text, token.offset);
                      }}
                    >
                      {token.text}
                    </Text>
                  ) : (
                    token.text
                  ),
                )}
              </Text>
              {save.status === "pending" || save.status === "error" ? (
                <Text accessibilityLiveRegion="polite" style={styles.secondary}>
                  {t(
                    save.status === "pending"
                      ? "player:recentTranscription.pending"
                      : "player:recentTranscription.saveFailed",
                  )}
                </Text>
              ) : null}
              {phraseAllowed ? (
                <DictionaryConversationSection conversation={conversation} />
              ) : null}
            </>
          )}
        </ScrollView>
        {phraseAllowed && segment ? (
          <DictionaryConversationComposer
            conversation={conversation}
            sessionKey={segment.captureId}
            placeholder={t("player:recentTranscription.askPlaceholder")}
          />
        ) : null}
        <DictionaryModal
          visible={Boolean(dictionary.selectedWord)}
          onClose={dictionary.closeInspector}
          selectedWord={dictionary.selectedWord}
          inspectorData={dictionary.inspectorData}
          isInspecting={dictionary.isInspecting}
          onRetryDictionary={dictionary.retryDictionary}
          contextExplanation={dictionary.contextExplanation}
          explanationStore={dictionary.explanationStore}
          isExplaining={dictionary.isExplaining}
          explainStyle={dictionary.explainStyle}
          onExplainStyle={dictionary.changeExplainStyle}
          generatedImage={dictionary.generatedImage}
          isGeneratingImage={dictionary.isGeneratingImage}
          imagePrompt={dictionary.imagePrompt}
          onGenerateImage={dictionary.generateImage}
          onMarkAsKnown={markKnown}
          onAddToReview={dictionary.addToReview}
          onLookupInteraction={dictionary.recordLookupInteraction}
          onLookupTerm={(term) => lookup(term)}
          currentSentenceContext={dictionary.currentSentenceContext ?? ""}
          contextualLookupSessionKey={dictionary.contextualLookupSession?.key}
          conversation={dictionary.aiConversation}
        />
      </View>
    </PodcastSheetFrame>
  );
}

const panelStyles = createThemedStyles(({ colors }) => ({
  sheetContent: { flexShrink: 1 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  trigger: {
    flexDirection: "row",
    flexShrink: 0,
    gap: 4,
    minWidth: 92,
    paddingHorizontal: 8,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  triggerLabel: { color: colors.text.primary },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.border.default,
  },
  heading: { flex: 1, gap: 2 },
  timeRange: {
    color: colors.text.secondary,
    fontSize: 12,
    fontVariant: ["tabular-nums"],
    writingDirection: "ltr",
  },
  title: {
    fontSize: 16,
    fontWeight: "600",
    color: colors.text.primary,
  },
  icon: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  save: {
    minHeight: 44,
    minWidth: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 10,
    borderRadius: 12,
    backgroundColor: colors.surface.raised,
  },
  disabled: { opacity: 0.4 },
  body: { padding: 16, gap: 8 },
  status: { alignItems: "center", gap: 8 },
  label: { color: colors.text.primary, fontWeight: "600", fontSize: 14 },
  secondary: { color: colors.text.secondary, fontSize: 14, lineHeight: 22 },
  transcript: {
    color: colors.text.primary,
    fontSize: 18,
    lineHeight: 30,
    writingDirection: "ltr",
  },
  studyWord: {
    backgroundColor: rgbaToken(colors.learning.wordHighlightBgRgb, 0.1),
    textDecorationColor: colors.learning.wordHighlightBorder,
    textDecorationLine: "underline",
  },
  wordbookWord: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.05),
    textDecorationColor: rgbaToken(colors.action.primaryBgRgb, 0.7),
    textDecorationLine: "underline",
    textDecorationStyle: "dotted",
  },
}));
