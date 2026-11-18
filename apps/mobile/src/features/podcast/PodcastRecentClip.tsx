import { useEffect, useMemo } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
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
import { NativeBottomSheet } from "../../components/ui/NativeBottomSheet";
import { DictionaryModal } from "../../components/DictionaryModal";
import {
  DictionaryConversationComposer,
  DictionaryConversationSection,
} from "../../components/DictionaryConversationSection";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import { createMobileFollowUpStreamClient } from "../../contextualLookup/mobileContextualLookupStreamClient";
import { audioService } from "../../services/AudioService";
import { useActiveMobilePersistenceScopeKey } from "../../lib/useActiveMobilePersistenceScopeKey";
import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { showNativeAlert } from "../../components/ui/nativeDialog";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { saveRecentPodcastClip } from "./podcastClipUploadQueue";
import { formatClockTime } from "./podcastHomeHelpers";
import { useRecentClipReplay } from "./useRecentClipReplay";

function showPlaybackHint(signal?: AbortSignal) {
  void showNativeAlert({
    title: describeMessage("player:actions.clip"),
    message: describeMessage("player:recentTranscription.notReady"),
    dedupeKey: "podcast-recent-clip-not-ready",
    signal,
  });
}

export function PodcastRecentClip({
  episodeId,
  sourceIdentity,
  title,
}: {
  episodeId: number;
  sourceIdentity: string | null;
  title: string;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(panelStyles);
  const { STYLE_PLAYER_SPEED_OPTION } = usePodcastStyles();
  const scope = useActiveMobilePersistenceScopeKey();
  const currentEpisodeId = usePodcastStore((state) => state.currentEpisode?.id);
  const controller = usePodcastRecentTranscription({
    episodeId,
    identity:
      sourceIdentity && currentEpisodeId === episodeId
        ? `${scope}:${episodeId}:${sourceIdentity}`
        : null,
    snapshot: (seconds) =>
      usePodcastStore.getState().currentEpisode?.id === episodeId
        ? audioService.snapshotRecentAudio(seconds)
        : Promise.resolve(null),
    pause: () => audioService.pause(),
    prepareAudio: true,
    waitForCapture: true,
  });
  const { state } = controller;
  useEffect(() => {
    if (state.status !== "notReady") return;
    const alert = new AbortController();
    showPlaybackHint(alert.signal);
    return () => alert.abort();
  }, [state]);
  return (
    <>
      <Pressable
        testID="podcast-recent-clip-action"
        accessibilityRole="button"
        accessibilityLabel={t("player:recentTranscription.action")}
        onPress={() => {
          if (sourceIdentity && currentEpisodeId !== episodeId)
            showPlaybackHint();
          else void controller.transcribe();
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
        <RecentClipSheet controller={controller} title={title} />
      ) : null}
    </>
  );
}

function RecentClipSheet({
  controller,
  title,
}: {
  controller: PodcastRecentTranscription;
  title: string;
}) {
  const { t, formatMessage } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(panelStyles);
  const segment = controller.state.segment ?? null;
  const save = useRecentPodcastClipSave(segment, saveRecentPodcastClip);
  const replay = useRecentClipReplay(save.prepared);
  const learningLanguage = useSettingsStore((s) => s.learningLanguage);
  const explanationLocale = useSettingsStore((s) => s.explanationLocale);
  const client = useMemo(
    () =>
      createMobileFollowUpStreamClient<PodcastRecentQuestionRequest>(
        `/api/podcast/episode/${segment?.episodeId ?? 0}/recent-follow-up`,
      ),
    [segment?.episodeId],
  );
  const conversation = useRecentPodcastQuestions({
    segment,
    client,
    learningLanguage,
    explanationLocale,
  });
  const dictionary = useWordExplainer();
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
    const current = authService.captureRuntimeGuard();
    try {
      await lexicalMasteryApi.set({ text: word, mastered: true });
      if (!current()) return;
      dictionary.recordLookupInteraction({
        type: "vocabulary_mastery_changed",
        mastered: true,
      });
      dictionary.closeInspector();
    } catch (error) {
      if (current())
        showNativeNotice({
          message: getActionFailureFeedback(error).messageDescriptor,
          tone: "warning",
        });
    }
  };
  const status = controller.state.status;
  const message = controller.state.message
    ? formatMessage(controller.state.message)
    : status === "loading"
      ? t("player:recentTranscription.loading")
      : status === "empty"
        ? t("player:recentTranscription.empty")
        : t("player:recentTranscription.unavailable");
  return (
    <NativeBottomSheet
      visible
      onDismiss={controller.clear}
      maxDynamicHeightRatio={0.85}
      testID="podcast-recent-clip-sheet"
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.sheetContent}
        accessibilityViewIsModal
      >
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
            accessibilityLabel={t("common:actions.save")}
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
            onPress={() => void save.save()}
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
            <Text style={styles.label}>
              {t(
                save.status === "saved"
                  ? "player:recentTranscription.saved"
                  : "common:actions.save",
              )}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("common:actions.close")}
            onPress={controller.clear}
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
                {recentPodcastWords(segment.transcript).map((token) =>
                  token.isWord ? (
                    <Text
                      key={token.offset}
                      accessibilityRole="button"
                      onPress={() => lookup(token.text, token.offset)}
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
              <DictionaryConversationSection conversation={conversation} />
            </>
          )}
        </ScrollView>
        {segment ? (
          <DictionaryConversationComposer
            conversation={conversation}
            sessionKey={segment.captureId}
            placeholder={t("player:recentTranscription.askPlaceholder")}
            enableDictation={false}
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
          conversation={
            dictionary.contextualLookupSession
              ? dictionary.conversation
              : undefined
          }
        />
      </KeyboardAvoidingView>
    </NativeBottomSheet>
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
}));
