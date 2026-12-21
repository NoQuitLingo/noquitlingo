import { useEffect, useMemo, useRef, useState } from "react";
import {
  authService,
  getLocalPodcastClipAccess,
  type ReviewWorkspaceScope,
} from "@lumoralingo/api";
import {
  getNextClipReviewSpeed,
  reviewPodcastParams,
  usePodcastEpisodeReview,
  type ClipReviewRate,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Check, Loader2 } from "lucide-react";
import { getWebClientCache } from "../../lib/webClientCache";
import { PodcastClipReviewCard } from "../../components/podcast/PodcastClipReviewCard";
import { useOptionalToast } from "../../components/ui/Toast";
import { formatTime } from "../../components/content/renderers/audioContentRendererHelpers";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import { BrowseMore, browseButton } from "../reviewWorkspace/ReviewBrowseParts";
import { usePodcast } from "../../context/PodcastContext";
import { getActivityPlatform } from "../../currentActivity/platform";
import { useActivitySource } from "../../utils/currentActivity";
import { createFocusedSentenceActivityContribution } from "@lumoralingo/shared/current-activity";
import { useReviewActivityTracker } from "../../hooks/useReviewActivityTracker";

export function PodcastEpisodeReviewWorkspace({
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
  const desktop = isDesktopRuntime();
  const model = usePodcastEpisodeReview({
    cache: getWebClientCache(),
    episodeId,
    initialClipId,
    resumePendingOnEntry: desktop,
    query,
    scope,
  });
  const { data, actions } = model;
  useReviewActivityTracker({ item: data.reviewActivityItem });
  const { t, formatter } = useI18n();
  const navigate = useNavigate();
  const podcast = usePodcast();
  const clip = data.restoringPendingClip ? null : data.clip;
  const reviewFailureMessage = data.scopeConflict
    ? data.scopeConflict === "saved-answers"
      ? "learning:reviewWorkspace.scopeConflictSaved"
      : "learning:reviewWorkspace.scopeConflict"
    : data.errorSource === "entries"
      ? "podcast:review.mobile.entriesUnavailable"
      : data.needsAnswerCheck
        ? "podcast:review.activity.verifyAnswer"
        : data.errorSource === "continuation"
          ? "podcast:review.mobile.continuationUnavailable"
          : "podcast:review.mobile.queueUnavailable";
  const recoveryLabel =
    data.errorSource === "entries"
      ? "podcast:review.mobile.reloadEntries"
      : "podcast:review.mobile.reloadQueue";
  const audio = useRef<HTMLAudioElement>(null);
  const toast = useOptionalToast();
  const clipList = useRef<HTMLElement>(null);
  const [lease, setLease] = useState<{ key: string; uri: string } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState<ClipReviewRate>(1);
  const [revealedClipId, setRevealedClipId] = useState<number | null>(null);
  const transcript =
    revealedClipId === clip?.id && Boolean(clip?.transcript.trim());
  const previousContext = clip?.previous_context?.trim() || undefined;
  const nextContext = clip?.next_context?.trim() || undefined;
  const [audioError, setAudioError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const hasClip = Boolean(clip);
  const assetId = clip?.asset_id ?? null;
  const assetSha256 = clip?.asset_sha256 ?? null;
  const assetUrl = clip?.asset_url ?? null;
  const audioKey = JSON.stringify([
    clip?.id,
    assetId,
    assetSha256,
    assetUrl,
    attempt,
  ]);
  const url = lease?.key === audioKey ? lease.uri : "";
  const identity = useMemo(
    () =>
      hasClip
        ? { asset_id: assetId, asset_sha256: assetSha256, asset_url: assetUrl }
        : null,
    [hasClip, assetId, assetSha256, assetUrl],
  );
  useEffect(() => {
    let retired = false;
    let release: (() => void) | undefined;
    const guard = authService.captureLocalAdmissionGuard();
    const element = audio.current;
    setPlaying(false);
    setRate(1);
    setRevealedClipId(null);
    setAudioError(false);
    const local = getLocalPodcastClipAccess();
    if (identity && local)
      void local
        .audio(identity)
        .then((lease) => {
          if (retired || !guard()) {
            lease.release();
            return;
          }
          release = lease.release;
          setLease({ key: audioKey, uri: lease.uri });
        })
        .catch(() => {
          if (!retired && guard()) setAudioError(true);
        });
    const pause = () => {
      if (document.hidden) element?.pause();
    };
    document.addEventListener("visibilitychange", pause);
    return () => {
      retired = true;
      element?.pause();
      element?.removeAttribute("src");
      element?.load();
      release?.();
      document.removeEventListener("visibilitychange", pause);
    };
  }, [identity, audioKey]);
  const activity = useMemo(
    () =>
      clip
        ? createFocusedSentenceActivityContribution({
            id: "web:podcast-clip-review",
            platform: getActivityPlatform(),
            kind: "review",
            resource: {
              type: "review_set",
              id: `podcast-clip:${clip.id}`,
              title: clip.title,
              sourceId: `podcast:${episodeId}`,
              sourceTitle: clip.source_title ?? undefined,
            },
            sentences: transcript && clip.transcript ? [clip.transcript] : [],
            contextVisible: transcript,
          })
        : null,
    [clip, episodeId, transcript],
  );
  useActivitySource(
    "web:podcast-clip-review",
    activity
      ? { contribution: activity, role: "primary", attention: "focused" }
      : null,
  );
  const play = (replay = false) => {
    if (!audio.current || !url) return;
    const element = audio.current;
    if (!replay && !element.paused) {
      element.pause();
      return;
    }
    podcast.pause();
    if (replay) {
      element.currentTime = 0;
      actions.markAssistance("replay");
    }
    const guard = authService.captureLocalAdmissionGuard();
    void element.play().catch(() => {
      if (guard() && audio.current === element) setAudioError(true);
    });
  };
  return (
    <div className="h-safe-viewport-titlebar overflow-hidden bg-surface-canvas text-text-primary">
      <div className="mx-auto grid h-full w-full max-w-6xl grid-rows-[auto_minmax(0,1fr)] gap-4 px-4 py-4 md:grid-cols-[13.5rem_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)] md:gap-8 md:px-6 md:py-[clamp(1.5rem,6vh,3.5rem)] lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-12 lg:px-8">
        <aside className="flex min-h-0 min-w-0 flex-col md:border-e md:border-border-default md:pe-6">
          <div className="flex min-h-11 items-center gap-2 md:min-h-16">
            <button
              type="button"
              aria-label={t("learning:reviewWorkspace.back")}
              title={t("learning:reviewWorkspace.back")}
              onClick={() => navigate(returnTo)}
              className="grid size-11 shrink-0 place-items-center rounded-xl text-text-secondary hover:bg-surface-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-border-focus"
            >
              <ArrowLeft aria-hidden="true" className="size-5 rtl:rotate-180" />
            </button>
            <h2 className="font-sans text-lg font-semibold tracking-tight">
              {t("podcast:review.activity.title")}
            </h2>
          </div>
          <nav
            ref={clipList}
            aria-label={t("podcast:review.activity.title")}
            className="min-h-0 overflow-auto overscroll-contain md:mt-7"
          >
            {data.totalCount != null && (
              <p className="mb-3 hidden px-3 text-xs font-semibold text-text-secondary md:block">
                {t("podcast:clip.clipCount", {
                  count: data.totalCount,
                  formattedCount: formatter.formatNumber(data.totalCount),
                })}
              </p>
            )}
            <div className="flex gap-1 p-1 md:flex-col">
              {data.items.map((entry, index) => {
                const selected = entry.id === data.current?.id;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => actions.select(entry)}
                    aria-current={selected ? "true" : undefined}
                    className={`flex min-h-11 shrink-0 items-center gap-3 rounded-xl px-3 py-2.5 text-start text-sm tabular-nums focus-visible:outline focus-visible:outline-2 focus-visible:outline-border-focus md:w-full ${selected ? "bg-text-primary/5 font-semibold text-text-primary" : "text-text-secondary hover:bg-text-primary/5"}`}
                  >
                    <span
                      className={`grid size-7 shrink-0 place-items-center rounded-lg text-xs ${selected ? "bg-text-primary text-text-inverse" : "text-text-muted"}`}
                    >
                      {formatter.formatNumber(index + 1, {
                        minimumIntegerDigits: 2,
                      })}
                    </span>
                    <bdi dir="ltr" className="whitespace-nowrap">
                      {formatTime(entry.start_seconds ?? 0)} –{" "}
                      {formatTime(entry.end_seconds ?? 0)}
                    </bdi>
                    {data.answeredIds.has(entry.task.item_id) && (
                      <Check
                        aria-label={t("podcast:review.reviewed")}
                        className="ms-auto size-4 shrink-0 text-text-secondary"
                      />
                    )}
                  </button>
                );
              })}
              <BrowseMore
                root={clipList}
                hasMore={data.hasMore}
                loading={data.isRefreshing}
                onMore={actions.loadMore}
              />
            </div>
          </nav>
        </aside>
        <main className="flex min-h-0 min-w-0 flex-col overflow-y-auto overscroll-contain px-1 pb-2">
          {data.loading || data.restoringPendingClip ? (
            <Loader2 className="mx-auto my-12 animate-spin" />
          ) : null}
          {data.error ? (
            <div role="alert" className="mb-3 text-sm">
              <p>{t(reviewFailureMessage)}</p>
              {data.scopeConflict === "saved-answers" ? (
                <button
                  className={browseButton}
                  onClick={() => navigate(returnTo)}
                >
                  {t("learning:reviewWorkspace.back")}
                </button>
              ) : data.errorSource !== "continuation" ? (
                <button
                  className={browseButton}
                  disabled={data.retrying}
                  aria-busy={data.retrying}
                  onClick={() => void actions.retry()}
                >
                  {data.retrying ? (
                    <Loader2
                      aria-hidden="true"
                      className="h-4 w-4 motion-safe:animate-spin"
                    />
                  ) : null}
                  {t(recoveryLabel)}
                </button>
              ) : null}
            </div>
          ) : null}
          {data.selectionUnavailable && !data.error ? (
            <div role="status" className="space-y-3 p-4">
              <p>{t("learning:reviewWorkspace.selectionUnavailable")}</p>
              <button
                className={browseButton}
                onClick={() => navigate(returnTo)}
              >
                {t("learning:reviewWorkspace.back")}
              </button>
            </div>
          ) : null}
          {clip ? (
            <>
              <audio
                key={audioKey}
                ref={audio}
                src={url || undefined}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => setPlaying(false)}
                onError={() => setAudioError(true)}
                onLoadedMetadata={() => {
                  if (audio.current) audio.current.playbackRate = rate;
                }}
              />
              {audioError ? (
                <div role="alert" className="mb-3 text-center text-sm">
                  <span>{t("podcast:review.audio.clipPlayMessage")}</span>
                  <button
                    className={browseButton}
                    onClick={() => setAttempt((value) => value + 1)}
                  >
                    {t("common:actions.retry")}
                  </button>
                </div>
              ) : null}
              <PodcastClipReviewCard
                key={audioKey}
                title={clip.title}
                sourceTitle={clip.source_title ?? ""}
                durationLabel={formatter.formatDuration(clip.duration_seconds)}
                playing={playing}
                submitting={data.submitting}
                canAnswer={data.canAnswer}
                playbackRate={rate}
                transcriptVisible={transcript}
                transcript={clip.transcript}
                timedSpans={clip.timed_spans}
                audio={audio}
                previousContext={previousContext}
                nextContext={nextContext}
                seek={
                  desktop
                    ? {
                        uri: url,
                        onStart: () => {
                          if (audio.current?.paused) play();
                        },
                      }
                    : undefined
                }
                refreshingTranscript={data.isRefreshing}
                onRetryTranscript={async () => {
                  const element = audio.current;
                  const admitted = authService.captureLocalAdmissionGuard();
                  const unavailable = () => {
                    if (admitted() && audio.current === element)
                      toast?.addToast(
                        t("podcast:review.mobile.transcriptUnavailable"),
                        "error",
                      );
                  };
                  try {
                    const result = await actions.refresh();
                    if (
                      result.isError ||
                      !result.data?.data?.items.some(
                        (entry) =>
                          entry.clip?.id === clip.id &&
                          entry.clip.transcript?.trim(),
                      )
                    )
                      unavailable();
                  } catch {
                    unavailable();
                  }
                }}
                onTogglePlay={() => play()}
                onReplay={() => play(true)}
                onToggleSpeed={() => {
                  const { rate: next, enteredSlowPlayback } =
                    getNextClipReviewSpeed(rate);
                  setRate(next);
                  if (audio.current) audio.current.playbackRate = next;
                  if (enteredSlowPlayback)
                    actions.markAssistance("slow_playback");
                }}
                onRevealTranscript={() => {
                  actions.markAssistance("transcript");
                  if (previousContext || nextContext)
                    actions.markAssistance("context");
                  setRevealedClipId(clip.id);
                }}
                onUnderstood={() => void actions.answer("understood")}
                onStillUnclear={() => void actions.answer("still_unclear")}
              />
              {data.needsPreparation ? (
                <button
                  className={`${browseButton} mx-auto mt-4 flex`}
                  disabled={data.submitting}
                  onClick={() => void actions.prepare()}
                >
                  {t("learning:reviewWorkspace.prepareBatch")}
                </button>
              ) : null}
            </>
          ) : null}
          {data.completed ? (
            <div className="py-4 text-center">
              <p className="text-sm text-status-success-fg">
                {t("podcast:review.completeTitle")}
              </p>
              {data.canContinueScope ? (
                <button
                  className={`${browseButton} mt-3 bg-action-primary-bg text-text-inverse`}
                  disabled={data.continuing}
                  onClick={() =>
                    void actions.continueScope().then((task) => {
                      if (
                        task?.kind === "podcast_clip" &&
                        typeof task.item_id === "number" &&
                        Number.isSafeInteger(task.item_id) &&
                        task.item_id > 0
                      )
                        navigate(
                          `/review/podcast-clips?${new URLSearchParams(
                            reviewPodcastParams(Number(task.unit_id.slice(8)), {
                              clipId: task.item_id,
                              query,
                              scope,
                              returnTo,
                            }),
                          )}`,
                        );
                    })
                  }
                >
                  {t("common:actions.continue")}
                </button>
              ) : (
                <button
                  className={`${browseButton} mt-3`}
                  onClick={() => navigate(returnTo)}
                >
                  {t("learning:reviewWorkspace.back")}
                </button>
              )}
            </div>
          ) : null}
        </main>
      </div>
    </div>
  );
}
