import { useI18n } from "@lumoralingo/i18n/react";
import {
  getPodcastABLoopPointProblem,
  MIN_PODCAST_AB_LOOP_SECONDS,
  type AudioPlayerActions,
  type AudioPlayerState,
} from "@lumoralingo/shared";
import { Flag, X } from "lucide-react";
import { formatTime } from "../content/renderers/audioContentRendererHelpers";
import { useOptionalToast } from "../ui/Toast";

export function PodcastABLoopControl({
  state,
  actions,
}: {
  state: AudioPlayerState;
  actions: AudioPlayerActions;
}) {
  const { formatter, t } = useI18n();
  const toast = useOptionalToast();
  const {
    currentTime,
    duration,
    isLoading,
    isPlaying,
    loopMode,
    loopStart,
    loopEnd,
  } = state;
  const start = loopMode === "ab" ? loopStart : null;
  const active = start !== null && loopEnd !== null && loopEnd > start;
  const awaitingB = start !== null && !active;
  const label = t(
    active
      ? "podcast:review.mobile.closeLoop"
      : awaitingB
        ? "player:loop.setB"
        : "player:loop.setA",
  );
  const points = active
    ? `${formatTime(start)}–${formatTime(loopEnd)}`
    : awaitingB
      ? `A ${formatTime(start)}`
      : undefined;

  const advance = () => {
    if (active) {
      actions.clearABLoop();
      return;
    }
    const problem = getPodcastABLoopPointProblem({
      start,
      position: currentTime,
      duration,
    });
    if (problem) {
      toast?.addToast(
        t(
          problem === "tooLateForA"
            ? "podcast:review.mobile.loopMoveBack"
            : "podcast:review.mobile.loopMoveForward",
          {
            time: formatter.formatNumber(MIN_PODCAST_AB_LOOP_SECONDS, {
              style: "unit",
              unit: "second",
              unitDisplay: "short",
              maximumFractionDigits: 2,
            }),
          },
        ),
        "info",
      );
      return;
    }
    if (start === null) {
      // Sentence loop can supersede a range; don't carry its old B into a new one.
      if (loopStart !== null || loopEnd !== null) actions.clearABLoop();
      actions.setABStart();
    } else {
      actions.setABEnd();
      actions.seekTo(start);
      if (!isPlaying) void actions.play();
    }
  };

  return (
    <div className="inline-flex items-center gap-1">
      <button
        type="button"
        aria-label={label}
        aria-description={points}
        aria-pressed={active}
        title={points ? `${label} (${points})` : label}
        disabled={
          !active &&
          (isLoading ||
            Boolean(state.error) ||
            !Number.isFinite(duration) ||
            duration < MIN_PODCAST_AB_LOOP_SECONDS)
        }
        onClick={advance}
        className={`inline-flex min-h-6 min-w-7 shrink-0 items-center justify-center gap-1 rounded border px-1.5 py-0.5 text-xs transition-colors disabled:opacity-40 sm:px-2 sm:py-1 ${
          start !== null
            ? "border-action-primary-bg/50 bg-action-primary-bg/15 text-action-primary-bg"
            : "border-border bg-surface-card text-text-secondary hover:bg-surface-raisedHover"
        }`}
      >
        {active ? (
          <X aria-hidden="true" className="h-3 w-3" />
        ) : (
          <Flag aria-hidden="true" className="h-3 w-3" />
        )}
        {start !== null && (
          <span dir="ltr" aria-hidden="true">
            {active ? t("player:loop.ab") : "B"}
          </span>
        )}
      </button>
      {awaitingB && (
        <button
          type="button"
          aria-label={t("player:loop.clearPoints")}
          title={t("player:loop.clearPoints")}
          onClick={actions.clearABLoop}
          className="inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded border border-border bg-surface-card text-text-secondary transition-colors hover:bg-surface-raisedHover"
        >
          <X aria-hidden="true" className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}
