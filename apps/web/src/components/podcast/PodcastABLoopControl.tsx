import { useI18n } from "@noquitlingo/i18n/react";
import {
  getPodcastABLoopPointProblem,
  MIN_PODCAST_AB_LOOP_SECONDS,
  type AudioPlayerActions,
  type AudioPlayerState,
} from "@noquitlingo/shared";
import { X } from "lucide-react";
import { formatTime } from "../content/renderers/audioContentRendererHelpers";
import { ABLoopIcon } from "../ui/ABLoopIcon";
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
        className="inline-flex min-w-8 shrink-0 items-center justify-center rounded border border-border bg-surface-card px-1.5 py-0.5 text-text-secondary transition-colors hover:bg-surface-raisedHover disabled:opacity-40 sm:px-2 sm:py-1"
      >
        <ABLoopIcon
          mark={active ? "AB" : awaitingB ? "B" : "A"}
          emphasized={start !== null}
        />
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
