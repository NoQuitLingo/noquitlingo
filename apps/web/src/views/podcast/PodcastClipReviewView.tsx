import { useEffect, useMemo, useRef, useState } from "react";
import { authService, getLocalPodcastClipAccess } from "@lumoralingo/api";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  getActionFailureFeedback,
  parseReviewPodcastLocation,
  usePodcastReview,
} from "@lumoralingo/shared";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { BackArrowIcon } from "../../components/ui/DirectionalIcons";

import { PodcastClipReviewCard } from "../../components/podcast/PodcastReviewClipSurfaces";
import { resolveBackendResourceUrl } from "../../utils/mediaUrl";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";

const capturePlaybackGuard = () =>
  getLocalPodcastClipAccess()
    ? authService.captureLocalAdmissionGuard()
    : authService.captureRuntimeGuard();

import { PodcastEpisodeReviewWorkspace } from "./PodcastEpisodeReviewWorkspace";

export default function PodcastClipReviewView() {
  const [params] = useSearchParams();
  const { t } = useI18n();
  const route = parseReviewPodcastLocation(params);
  const { episodeId } = route;
  if (route.invalid)
    return (
      <main className="space-y-4 p-6">
        <p role="alert">{t("learning:reviewWorkspace.selectionUnavailable")}</p>
        <Link to={route.returnTo}>{t("learning:reviewWorkspace.back")}</Link>
      </main>
    );
  if (Number.isSafeInteger(episodeId) && episodeId > 0)
    return (
      <PodcastEpisodeReviewWorkspace
        key={episodeId}
        episodeId={episodeId}
        initialClipId={route.initialClipId}
        query={route.query}
        scope={route.scope}
        returnTo={route.returnTo}
      />
    );
  return <LegacyPodcastClipReviewView />;
}

function LegacyPodcastClipReviewView() {
  const navigate = useNavigate();
  const { formatMessage, formatter, t } = useI18n();
  const [searchParams] = useSearchParams();
  const queueKind = searchParams.get("queue") === "new" ? "new" : "due";
  const { data, actions } = usePodcastReview({
    queueKind,
    autoStart: true,
    limit: 20,
  });
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioGenerationRef = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<0.8 | 1>(1);
  const [transcriptVisible, setTranscriptVisible] = useState(false);
  const [contextVisible, setContextVisible] = useState(false);
  const [replayed, setReplayed] = useState(false);
  const [playbackError, setPlaybackError] = useState<MessageDescriptor | null>(
    null,
  );
  const reportedErrorRef = useRef<unknown>(null);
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
  const [assetUrl, setAssetUrl] = useState("");
  const [audioAttempt, setAudioAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    let release: (() => void) | undefined;
    const element = audioRef.current;
    const guard = capturePlaybackGuard();
    audioGenerationRef.current++;
    setAssetUrl("");
    setPlaying(false);
    setPlaybackError(null);
    const local = getLocalPodcastClipAccess();
    if (audioClip.asset_id && local) {
      void local
        .audio(audioClip)
        .then((lease) => {
          if (cancelled || !guard()) {
            lease.release();
            return;
          }
          release = lease.release;
          setAssetUrl(lease.uri);
        })
        .catch(() => {
          if (!cancelled && guard())
            setPlaybackError(
              describeMessage("podcast:review.audio.clipPlayMessage"),
            );
        });
    } else if (audioClip.asset_url && !local) {
      setAssetUrl(
        resolveBackendResourceUrl(audioClip.asset_url, {
          accessTokenFallback: "auto",
        }),
      );
    }
    return () => {
      cancelled = true;
      audioGenerationRef.current++;
      try {
        element?.pause();
        element?.removeAttribute("src");
        element?.load();
      } finally {
        release?.();
      }
    };
  }, [audioClip, current?.id, data.session?.id, audioAttempt]);

  useEffect(() => {
    setPlaying(false);
    setPlaybackError(null);
    setPlaybackRate(1);
    setTranscriptVisible(false);
    setContextVisible(false);
    setReplayed(false);
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
      audio.playbackRate = 1;
    }
  }, [current?.id, data.session?.id]);

  useEffect(() => {
    if (!data.error || reportedErrorRef.current === data.error) return;
    reportedErrorRef.current = data.error;
    reportWebActionFailure(data.error, {
      operation: "podcast.review.load_or_answer",
    });
  }, [data.error]);

  const reviewErrorMessage = data.error
    ? getActionFailureFeedback(data.error, {
        titleDescriptor: describeMessage("podcast:review.unavailableTitle"),
        messageDescriptor: describeMessage(
          "podcast:review.loadOrUpdateMessage",
        ),
      }).messageDescriptor
    : null;

  const playAudio = (replay = false) => {
    const audio = audioRef.current;
    if (!audio || !assetUrl) return;
    const generation = audioGenerationRef.current;
    const guard = capturePlaybackGuard();
    if (replay) {
      audio.currentTime = 0;
      setReplayed(true);
    }
    setPlaybackError(null);
    void audio.play().catch((playError) => {
      if (!guard() || generation !== audioGenerationRef.current) return;
      setPlaying(false);
      const feedback = resolveWebActionFailure(
        playError,
        {
          titleDescriptor: describeMessage(
            "podcast:review.audio.unavailableTitle",
          ),
          messageDescriptor: describeMessage(
            replay
              ? "podcast:review.audio.clipReplayMessage"
              : "podcast:review.audio.clipPlayMessage",
          ),
        },
        {
          operation: replay
            ? "podcast.review.audio.replay"
            : "podcast.review.audio.play",
        },
      );
      setPlaybackError(feedback.messageDescriptor);
    });
  };
  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) playAudio();
    else audio.pause();
  };

  const answer = (outcome: "understood" | "still_unclear") => {
    void actions.answer(outcome, {
      transcript: transcriptVisible,
      context: contextVisible,
      slow_playback: playbackRate < 1,
      replay: replayed,
    });
  };

  return (
    <div className="flex h-safe-viewport-titlebar flex-col overflow-hidden bg-surface-canvas text-text-primary">
      <header className="shrink-0 border-b border-border bg-surface-card/90 px-4 py-3 backdrop-blur-xl">
        <div className="mx-auto flex max-w-5xl items-center gap-3">
          <button
            type="button"
            aria-label={t("podcast:review.back")}
            onClick={() => navigate("/review?tab=podcast")}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-border text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary"
          >
            <BackArrowIcon className="h-4 w-4" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="text-sm font-semibold text-text-primary">
              {t("podcast:review.title")}
            </h1>
            <p className="text-[11px] text-text-secondary">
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
            </p>
          </div>
        </div>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6 sm:py-10">
        {data.loading ? (
          <div className="flex min-h-72 items-center justify-center gap-2 text-sm text-text-muted">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t("podcast:review.loadingClips")}
          </div>
        ) : data.error ? (
          <div
            role="alert"
            className="mx-auto max-w-lg rounded-2xl border border-status-error-fg/25 bg-status-error-fg/5 p-5 text-center"
          >
            <h2 className="font-semibold text-text-primary">
              {t("podcast:review.unavailableTitle")}
            </h2>
            <p className="mt-2 text-sm text-text-secondary">
              {reviewErrorMessage ? formatMessage(reviewErrorMessage) : null}
            </p>
            <button
              type="button"
              onClick={() => void actions.load(true)}
              className="mt-4 rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
            >
              {t("podcast:actions.tryAgain")}
            </button>
          </div>
        ) : data.completed || !current || !clip ? (
          <div className="mx-auto mt-12 max-w-lg rounded-[2rem] border border-border bg-surface-card p-8 text-center shadow-card">
            <CheckCircle2 className="mx-auto h-8 w-8 text-status-success-fg" />
            <h2 className="mt-4 text-xl font-semibold text-text-primary">
              {t("podcast:review.completeTitle")}
            </h2>
            <p className="mt-2 text-sm leading-6 text-text-secondary">
              {t("podcast:review.completeMessage")}
            </p>
            <Link
              to="/review?tab=podcast"
              className="mt-5 inline-flex rounded-full bg-text-primary px-5 py-2.5 text-sm font-semibold text-text-inverse"
            >
              {t("podcast:review.back")}
            </Link>
          </div>
        ) : (
          <>
            <audio
              ref={audioRef}
              src={assetUrl || undefined}
              preload="auto"
              onError={() =>
                setPlaybackError(
                  describeMessage("podcast:review.audio.clipLoadMessage"),
                )
              }
              onLoadedMetadata={() => {
                if (audioRef.current)
                  audioRef.current.playbackRate = playbackRate;
              }}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
            />
            {playbackError ? (
              <div
                role="alert"
                className="mx-auto mb-3 max-w-2xl rounded-xl border border-status-error-fg/25 bg-status-error-fg/5 px-4 py-3 text-sm text-text-secondary"
              >
                {formatMessage(playbackError)}
                <button
                  type="button"
                  onClick={() => setAudioAttempt((value) => value + 1)}
                  className="ms-3 underline"
                >
                  {t("podcast:actions.tryAgain")}
                </button>
              </div>
            ) : null}
            <PodcastClipReviewCard
              title={clip.title}
              sourceTitle={
                clip.source_title || t("podcast:clip.sourceFallback")
              }
              durationLabel={formatter.formatDuration(clip.duration_seconds, {
                maxUnits: 1,
                unitDisplay: "short",
              })}
              playing={playing}
              submitting={data.submitting}
              playbackRate={playbackRate}
              transcriptVisible={transcriptVisible}
              contextVisible={contextVisible}
              transcript={clip.transcript}
              previousContext={clip.previous_context || undefined}
              nextContext={clip.next_context || undefined}
              onTogglePlay={togglePlay}
              onReplay={() => playAudio(true)}
              onToggleSpeed={() => {
                const next = playbackRate === 1 ? 0.8 : 1;
                setPlaybackRate(next);
                if (audioRef.current) audioRef.current.playbackRate = next;
              }}
              onToggleTranscript={() => setTranscriptVisible((value) => !value)}
              onToggleContext={() => setContextVisible((value) => !value)}
              onUnderstood={() => answer("understood")}
              onStillUnclear={() => answer("still_unclear")}
            />
            {data.submitting ? (
              <div className="mx-auto mt-3 flex max-w-2xl items-center justify-center gap-2 text-xs text-text-muted">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {t("podcast:review.savingAnswer")}
              </div>
            ) : null}
          </>
        )}
      </main>
    </div>
  );
}
