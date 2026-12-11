import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { BackHandler, Text, View, useWindowDimensions } from "react-native";
import { useFocusEffect, useIsFocused, useRouter } from "expo-router";
import { Check, RefreshCw } from "lucide-react-native";
import {
  authService,
  buildPodcastFeedArtworkPath,
  type ReviewWorkspaceScope,
} from "@lumoralingo/api";
import {
  getPodcastReviewClipId,
  reviewPodcastParams,
  usePodcastEpisodeReview,
  type PodcastReviewOutcome,
} from "@lumoralingo/shared";
import { message } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { mobileRoutes } from "../../../navigation/routes";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import { playMobileHaptic } from "../../../lib/mobileHaptics";
import { HeaderBackButton } from "../../../components/ui/HeaderBackButton";
import { SafeScreen } from "../../../components/ui/SafeScreen";
import { ReadFailureRow } from "../../../components/ui/ReadFailureRow";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import { showNativeAlert } from "../../../components/ui/nativeDialog";
import {
  showNativeNotice,
  showRefreshNotice,
} from "../../../components/ui/nativeNotice";
import {
  useThemedStyles,
  useMobileTheme,
} from "../../../theme/mobileThemeContext";
import { ClipButton } from "../clip/ClipButton";
import { useClipFailureNotice } from "../clip/useClipFailureNotice";
import { useMobileReviewActivityTracker } from "../hooks/useMobileReviewActivityTracker";
import { PodcastArtworkImage } from "../../podcast/PodcastArtworkImage";
import { resolveAssetUrl } from "../../../utils/navHelpers";
import { PodcastPlayButtonSurface } from "../../podcast/PodcastPlayButtonSurface";
import { SavedClipActivity, clipClock } from "../clip/SavedClipActivity";
import { newClipMemory, type ClipMemory } from "../clip/useSavedClipAudio";
import { styles } from "../clip/styles";
import { clipPlaySize } from "../clip/clipWorkspaceLayout";

// A broken link is not a review destination. Report it on the originating list.
export function ReturnFromUnavailableClip({
  returnTo,
  readFailed = false,
}: {
  returnTo: string;
  readFailed?: boolean;
}) {
  const router = useRouter();
  const returned = useRef(false);
  useEffect(() => {
    if (returned.current) return;
    returned.current = true;
    showNativeNotice({
      tone: "warning",
      message: message(
        readFailed
          ? "podcast:review.mobile.openFailed"
          : "podcast:review.mobile.clipGone",
      ),
    });
    router.replace(returnTo as never);
  }, [readFailed, returnTo, router]);
  return null;
}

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
  const cache = getMobileClientCache(),
    { data, actions } = usePodcastEpisodeReview({
      cache,
      episodeId,
      initialClipId,
      resumePendingOnEntry: true,
      query,
      scope,
    });
  const focused = useIsFocused();
  const { recordInteraction } = useMobileReviewActivityTracker({
    item: data.reviewActivityItem,
    enabled: focused,
  });
  const { t, formatter } = useI18n(),
    router = useRouter(),
    st = useThemedStyles(styles),
    { colors } = useMobileTheme();
  const { width, height, fontScale } = useWindowDimensions();
  const saving = useRef(false),
    memories = useRef(new Map<number, ClipMemory>());
  const [answerAttempt, setAnswerAttempt] = useState<{
    clipId: number;
    outcome: PodcastReviewOutcome;
  } | null>(null);
  const exit = useCallback(
    () => router.replace(returnTo as never),
    [returnTo, router],
  );
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        if (!saving.current) exit();
        return true;
      });
      return () => sub.remove();
    }, [exit]),
  );
  const { current, clip } = data;
  const hasClip = clip && current && clip.id === current.task.item_id;
  const feedId = Number(
    current?.task.source_id?.match(/^podcast:([1-9]\d*)$/)?.[1],
  );
  const cover =
    Number.isSafeInteger(feedId) && feedId > 0
      ? resolveAssetUrl(buildPodcastFeedArtworkPath(feedId))
      : undefined;
  const transcriptRequest = useRef<number | null>(null);
  useEffect(
    () => () => {
      transcriptRequest.current = null;
    },
    [clip?.id],
  );
  const recordHelp = useCallback(
    (kind: string) => {
      if (
        !data.needsAnswerCheck &&
        current?.task.eligible &&
        !data.answeredIds.has(current.task.item_id)
      )
        actions.markAssistance(kind);
    },
    [
      current?.task.item_id,
      current?.task.eligible,
      data.needsAnswerCheck,
      data.answeredIds,
      actions.markAssistance,
    ],
  );
  const errorMessage = data.scopeConflict
    ? t(
        data.scopeConflict === "saved-answers"
          ? "learning:reviewWorkspace.scopeConflictSaved"
          : "learning:reviewWorkspace.scopeConflict",
      )
    : data.errorSource === "entries"
      ? t("podcast:review.mobile.entriesUnavailable")
      : data.needsAnswerCheck
        ? t("podcast:review.activity.verifyAnswer")
        : t(
            data.errorSource === "continuation"
              ? "podcast:review.mobile.continuationUnavailable"
              : "podcast:review.mobile.queueUnavailable",
          );
  const ordinaryFailure =
    !data.needsAnswerCheck &&
    !data.scopeConflict &&
    (data.errorSource === "entries" || data.errorSource === "queue");
  // Background refreshes with usable listen-only content are silent. A blocked
  // review and an explicit transcript refresh each get just their own notice.
  const blockedReview = current?.task.eligible || data.answeredHere;
  const explainReadFailure =
    ordinaryFailure &&
    blockedReview &&
    !(data.errorSource === "entries" && transcriptRequest.current === clip?.id);
  useClipFailureNotice(
    hasClip &&
      data.error &&
      !data.retrying &&
      (data.scopeConflict || explainReadFailure)
      ? errorMessage
      : null,
  );
  const queueFailure =
    ordinaryFailure || data.scopeConflict ? (
      data.scopeConflict === "recoverable" ||
      (ordinaryFailure && blockedReview) ? (
        <View style={st.recoveryAction}>
          <ClipButton
            id="clip-retry-review"
            kind="transport"
            icon={RefreshCw}
            label={t(
              data.errorSource === "entries"
                ? "podcast:review.mobile.reloadEntries"
                : "podcast:review.mobile.reloadQueue",
            )}
            busy={data.retrying}
            action={() => {
              transcriptRequest.current = null;
              void actions.retry();
            }}
          />
        </View>
      ) : null
    ) : (
      <ReadFailureRow
        message={errorMessage}
        variant="footer"
        retrying={data.retrying}
        retryAccessibilityLabel={t(
          data.errorSource === "entries"
            ? "podcast:review.mobile.reloadEntries"
            : data.needsAnswerCheck
              ? "podcast:review.mobile.reloadQueue"
              : "podcast:review.activity.retryReview",
        )}
        onRetry={
          data.errorSource === "continuation"
            ? undefined
            : () => void actions.retry()
        }
      />
    );
  const submit = async (outcome: PodcastReviewOutcome, pause: () => void) => {
    if (
      saving.current ||
      !data.canAnswer ||
      data.submitting ||
      !clip ||
      clip.id !== current?.task.item_id
    )
      return;
    const guard = authService.captureLocalAdmissionGuard();
    saving.current = true;
    setAnswerAttempt({ clipId: clip.id, outcome });
    let accepted: boolean;
    try {
      pause();
      accepted = Boolean(await actions.answer(outcome));
    } finally {
      saving.current = false;
      setAnswerAttempt(null);
    }
    if (!accepted || !guard()) return;
    playMobileHaptic("confirm", guard);
  };
  const done = data.completed && data.answeredHere;
  const show = clip?.source_title || t("podcast:clip.sourceFallback");
  const subtitle = done ? t("podcast:review.activity.episodeDone") : show;
  const openEpisodeDetails = () => {
    if (!clip) return;
    void showNativeAlert({
      title: clip.title,
      message: t("podcast:review.activity.sourceTime", {
        show,
        time: clipClock(clip.start_seconds),
      }),
      confirmLabel: message("common:actions.close"),
    });
  };
  // Choose the footer from the original selection, not the visible episode list.
  // This read cannot navigate or grade; an explicit Continue revalidates before
  // navigating in case eligibility changed while the learner replayed the clip.
  const finishedScope =
    scope && data.completed && data.answeredHere
      ? JSON.stringify([episodeId, scope])
      : null;
  const checkedScope = useRef<string | null>(null);
  const { continueScope } = actions;
  useEffect(() => {
    if (finishedScope === checkedScope.current) return;
    checkedScope.current = finishedScope;
    if (finishedScope && !data.scopeFinished) void continueScope();
  }, [finishedScope, data.scopeFinished, continueScope]);
  const continueReview = async () => {
    // On a transient lookup failure this same continuation remains available.
    const task = await continueScope(() => {
      showNativeNotice({
        tone: "warning",
        message: message("podcast:review.mobile.continuationUnavailable"),
      });
    });
    const id = getPodcastReviewClipId(task);
    if (task && id !== null) {
      const next = Number(task.unit_id.slice(8));
      router.replace(
        mobileRoutes.podcastEpisodeReview(
          next,
          reviewPodcastParams(next, { clipId: id, query, scope, returnTo }),
        ) as never,
      );
    }
  };
  const stackAnswers = width / fontScale < 205;
  const decision = (pause: () => void) => {
    if (data.scopeConflict) return queueFailure;
    if (done)
      return (
        <>
          {data.error && data.errorSource !== "continuation" && queueFailure}
          {data.canContinueScope ? (
            <ClipButton
              kind="primary"
              label={t("podcast:review.activity.continue")}
              action={() => void continueReview()}
              busy={data.continuing}
            />
          ) : (
            <ClipButton
              kind="primary"
              label={t("podcast:review.returnToReview")}
              action={exit}
            />
          )}
        </>
      );
    if (data.error) return queueFailure;
    const preparing = current?.task.eligible && data.autoPreparing;
    if (
      data.canAnswer ||
      preparing ||
      answerAttempt ||
      (data.submitting && !data.preparing)
    )
      return (
        <View style={[st.answerPair, stackAnswers && st.stack]}>
          {(["still_unclear", "understood"] as const).map((value, index) => (
            <Fragment key={value}>
              {index > 0 && (
                <View
                  style={[
                    st.answerDivider,
                    stackAnswers && st.stackedAnswerDivider,
                  ]}
                />
              )}
              <ClipButton
                id={`clip-answer-${value}`}
                label={t(
                  value === "understood"
                    ? "podcast:clip.understood"
                    : "podcast:clip.stillUnclear",
                )}
                kind="choice"
                busy={
                  answerAttempt?.clipId === clip?.id &&
                  answerAttempt?.outcome === value
                }
                disabled={
                  !!answerAttempt ||
                  !data.canAnswer ||
                  data.submitting ||
                  data.retrying
                }
                action={() => void submit(value, pause)}
              />
            </Fragment>
          ))}
        </View>
      );
    return null;
  };
  if (
    !hasClip &&
    !data.loading &&
    !data.isRefreshing &&
    (data.errorSource === "entries" || !data.hasMore || data.isDeferred)
  ) {
    return (
      <ReturnFromUnavailableClip
        returnTo={returnTo}
        readFailed={data.errorSource === "entries" || data.isDeferred}
      />
    );
  }
  let body;
  if (hasClip) {
    let memory = memories.current.get(clip.id);
    if (!memory) {
      memory = newClipMemory();
      memories.current.set(clip.id, memory);
    }
    body = (
      <SavedClipActivity
        key={clip.id}
        clip={clip}
        memory={memory}
        onAssistance={recordHelp}
        decision={decision}
        refreshing={data.isRefreshing}
        onReloadTranscript={() => {
          const admitted = authService.captureLocalAdmissionGuard();
          transcriptRequest.current = clip.id;
          const failed = () => {
            if (admitted() && transcriptRequest.current === clip.id)
              showRefreshNotice(
                message("podcast:review.mobile.transcriptUnavailable"),
              );
          };
          return actions.refresh().then((result) => {
            if (
              result.isError ||
              !result.data?.data?.items.some(
                (entry) =>
                  entry.clip?.id === clip.id && entry.clip.transcript?.trim(),
              )
            )
              failed();
            else if (transcriptRequest.current === clip.id)
              transcriptRequest.current = null;
          }, failed);
        }}
      />
    );
  }
  return (
    <SafeScreen edges={["top", "bottom", "left", "right"]} style={st.root}>
      <View style={st.shell} onTouchStart={recordInteraction}>
        <View style={st.header}>
          <HeaderBackButton
            accessibilityLabel={t("common:actions.back")}
            onPress={() => {
              if (!saving.current) exit();
            }}
          />
          {hasClip ? (
            <StyledPressable
              testID="clip-source"
              accessibilityRole="button"
              accessibilityLabel={formatter.formatList([clip.title, subtitle], {
                type: "unit",
              })}
              accessibilityLiveRegion={done ? "polite" : "none"}
              onPress={openEpisodeDetails}
              style={({ pressed }) => [
                st.headerIdentity,
                pressed && st.pressed,
              ]}
            >
              <PodcastArtworkImage
                testID="clip-podcast-cover"
                uri={cover}
                style={st.headerCover}
                fallbackIconSize={19}
                revealOnDisplay
              />
              <View style={st.fill}>
                <Text
                  accessibilityRole="header"
                  numberOfLines={1}
                  style={st.episode}
                >
                  {clip.title}
                </Text>
                <View style={st.subtitle}>
                  {done && (
                    <Check
                      size={14}
                      accessible={false}
                      color={colors.text.secondary}
                    />
                  )}
                  <Text numberOfLines={1} style={st.subtitleText}>
                    {subtitle}
                  </Text>
                </View>
              </View>
            </StyledPressable>
          ) : (
            <Text accessibilityRole="header" style={st.episode}>
              {t("podcast:review.activity.title")}
            </Text>
          )}
        </View>
        {body ?? (
          <View style={st.card}>
            <View
              accessibilityRole="progressbar"
              accessibilityLabel={t("podcast:review.loadingClips")}
              style={st.workspace}
            >
              <View style={st.waitingTrack} />
              <Text style={st.subtitleText}>
                {t("podcast:review.loadingClips")}
              </Text>
            </View>
            <View style={st.openingTransport}>
              <PodcastPlayButtonSurface
                appearance="bare"
                size={clipPlaySize(height)}
                isPlaying={false}
                isBuffering
                disabled
                label={t("player:status.loadingAudio")}
                onPress={() => {}}
              />
            </View>
          </View>
        )}
      </View>
    </SafeScreen>
  );
}
