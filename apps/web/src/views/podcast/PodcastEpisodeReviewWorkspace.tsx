import { useEffect, useMemo, useRef, useState } from "react";
import {
  authService,
  getLocalPodcastClipAccess,
  type ReviewWorkspaceScope,
} from "@lumoralingo/api";
import {
  reviewPodcastParams,
  usePodcastEpisodeReview,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Loader2 } from "lucide-react";
import { getWebClientCache } from "../../lib/webClientCache";
import { PodcastClipReviewCard } from "../../components/podcast/PodcastReviewClipSurfaces";
import { ClipReviewSeekControls } from "../../components/podcast/ClipReviewSeekControls";
import { ClipTranscriptPassage } from "../../components/podcast/ClipTranscriptPassage";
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
  const transcriptViewport = useRef<HTMLElement>(null);
  const [lease, setLease] = useState<{ key: string; uri: string } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState<1 | 0.8>(1);
  const [revealedClip, setRevealedClip] = useState<{
    id: number;
    transcript: boolean;
    context: boolean;
  } | null>(null);
  const clipId = clip?.id;
  const reveal =
    revealedClip && revealedClip.id === clipId ? revealedClip : null;
  const transcript = reveal?.transcript ?? false;
  const context = reveal?.context ?? false;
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
    setRevealedClip(null);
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
    <div className="flex h-safe-viewport-titlebar flex-col overflow-hidden bg-surface-canvas text-text-primary">
      <header className="flex shrink-0 items-center gap-3 border-b border-border-default px-4 py-3">
        <button
          onClick={() => navigate(returnTo)}
          aria-label={t("learning:reviewWorkspace.back")}
        >
          <ArrowLeft className="h-5 w-5 rtl:rotate-180" />
        </button>
        <h1 className="min-w-0 flex-1 truncate font-semibold">
          {clip?.title ?? t("learning:reviewWorkspace.podcast")}
        </h1>
      </header>
      <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col gap-5 p-4 md:flex-row">
        <aside className="max-h-[30vh] overflow-y-auto rounded-xl border border-border-default bg-surface-card md:max-h-none md:w-[300px] md:shrink-0">
          {data.items.map((entry) => (
            <button
              key={entry.id}
              onClick={() => actions.select(entry)}
              aria-current={entry.id === data.current?.id ? "true" : undefined}
              className={`block w-full border-b border-border-subtle p-3 text-start ${entry.id === data.current?.id ? "bg-action-primary-bg/10" : "hover:bg-surface-raised"}`}
            >
              <p className="mb-1 text-xs text-text-muted" dir="ltr">
                {formatter.formatDuration(entry.start_seconds ?? 0)} –{" "}
                {formatter.formatDuration(entry.end_seconds ?? 0)}
                {entry.task.kind === "podcast_clip" &&
                typeof entry.task.item_id === "number" &&
                Number.isSafeInteger(entry.task.item_id) &&
                entry.task.item_id > 0 &&
                data.answeredIds.has(entry.task.item_id)
                  ? " ✓"
                  : ""}
              </p>
              <p
                className="line-clamp-3 font-serif text-sm leading-6"
                dir="auto"
              >
                {entry.text}
              </p>
            </button>
          ))}
          <BrowseMore
            hasMore={data.hasMore}
            loading={data.isRefreshing}
            onMore={actions.loadMore}
          />
        </aside>
        <main
          ref={transcriptViewport}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto"
        >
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
                title={clip.title}
                sourceTitle={clip.source_title ?? ""}
                durationLabel={formatter.formatDuration(clip.duration_seconds)}
                playing={playing}
                submitting={data.submitting}
                canAnswer={data.canAnswer}
                playbackRate={rate}
                transcriptVisible={transcript}
                contextVisible={context}
                transcript={
                  <ClipTranscriptPassage
                    key={audioKey}
                    text={clip.transcript}
                    timedSpans={clip.timed_spans}
                    audio={audio}
                    viewport={transcriptViewport}
                  />
                }
                previousContext={clip.previous_context ?? undefined}
                nextContext={clip.next_context ?? undefined}
                seekControls={
                  desktop ? (
                    <ClipReviewSeekControls
                      key={audioKey}
                      audio={audio}
                      uri={url}
                      onStart={() => {
                        if (audio.current?.paused) play();
                      }}
                    />
                  ) : undefined
                }
                onTogglePlay={() => play()}
                onReplay={() => play(true)}
                onToggleSpeed={() => {
                  const next = rate === 1 ? 0.8 : 1;
                  setRate(next);
                  if (audio.current) audio.current.playbackRate = next;
                  if (next < 1) actions.markAssistance("slow_playback");
                }}
                onToggleTranscript={() => {
                  if (!transcript) actions.markAssistance("transcript");
                  setRevealedClip({
                    id: clip.id,
                    transcript: !transcript,
                    context,
                  });
                }}
                onToggleContext={() => {
                  if (!context) actions.markAssistance("context");
                  setRevealedClip({
                    id: clip.id,
                    transcript,
                    context: !context,
                  });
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
