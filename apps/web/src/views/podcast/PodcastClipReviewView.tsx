import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  getActionFailureFeedback,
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
import { ReviewWorkspaceHeader } from "../reviewWorkspace/ReviewWorkspaceHeader";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";

export default function PodcastClipReviewView() {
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
  const clip = current?.clip;
  const assetUrl = useMemo(
    () =>
      clip?.asset_url
        ? resolveBackendResourceUrl(clip.asset_url, {
            accessTokenFallback: "auto",
          })
        : "",
    [clip?.asset_url],
  );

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
  }, [current?.id]);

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

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      setPlaybackError(null);
      void audio.play().catch((error) => {
        setPlaying(false);
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "podcast:review.audio.unavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:review.audio.clipPlayMessage",
            ),
          },
          { operation: "podcast.review.audio.play" },
        );
        setPlaybackError(feedback.messageDescriptor);
      });
    } else {
      audio.pause();
    }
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
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-border text-text-muted transition-colors hover:bg-surface-raised hover:text-text-primary"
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
      <ReviewWorkspaceHeader
        activeMode="podcast"
        className="shrink-0 border-b border-border bg-surface-canvas/80 px-4 py-3 backdrop-blur-xl"
      />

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
              onClick={() => void actions.load()}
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
              src={assetUrl}
              preload="auto"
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
              playbackRate={playbackRate}
              transcriptVisible={transcriptVisible}
              contextVisible={contextVisible}
              transcript={clip.transcript}
              previousContext={clip.previous_context || undefined}
              nextContext={clip.next_context || undefined}
              onTogglePlay={togglePlay}
              onReplay={() => {
                const audio = audioRef.current;
                if (!audio) return;
                audio.currentTime = 0;
                setReplayed(true);
                setPlaybackError(null);
                void audio.play().catch((error) => {
                  setPlaying(false);
                  const feedback = resolveWebActionFailure(
                    error,
                    {
                      titleDescriptor: describeMessage(
                        "podcast:review.audio.unavailableTitle",
                      ),
                      messageDescriptor: describeMessage(
                        "podcast:review.audio.clipReplayMessage",
                      ),
                    },
                    { operation: "podcast.review.audio.replay" },
                  );
                  setPlaybackError(feedback.messageDescriptor);
                });
              }}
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
