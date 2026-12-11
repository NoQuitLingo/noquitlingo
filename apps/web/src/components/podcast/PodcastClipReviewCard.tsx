import { useRef, type RefObject } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import type { ClipTimedSpans } from "@lumoralingo/shared";
import {
  EyeOff,
  Headphones,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import {
  ClipControlButton,
  ClipReviewSeekControls,
  ClipTransportRow,
} from "./ClipReviewSeekControls";
import { ClipTranscriptPassage } from "./ClipTranscriptPassage";

// Browser-only Review has a decorative waveform, not Desktop's seekable local envelope.
const decorativePeaks = [
  28, 52, 76, 44, 88, 64, 36, 72, 48, 82, 56, 32, 68, 92, 58, 40, 74, 50,
];
const passageText =
  "text-xl font-medium leading-relaxed text-text-primary sm:text-2xl sm:leading-relaxed";
const contextText = "text-sm leading-relaxed text-text-secondary sm:text-base";
const choiceButton =
  "min-h-12 min-w-0 flex-1 rounded-xl px-3 py-2.5 text-base font-semibold text-text-primary transition-colors hover:bg-text-primary/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-border-focus disabled:opacity-40";

type PassageProps = {
  transcript: string;
  transcriptVisible: boolean;
  previousContext?: string;
  nextContext?: string;
  timedSpans?: ClipTimedSpans;
  audio?: RefObject<HTMLAudioElement | null>;
  onToggleTranscript: () => void;
};

function ReviewPassage({
  transcript,
  transcriptVisible,
  previousContext,
  nextContext,
  timedSpans,
  audio,
  onToggleTranscript,
}: PassageProps) {
  const { t } = useI18n();
  const viewport = useRef<HTMLDivElement>(null);
  if (!transcript.trim()) return null;

  return (
    <div
      ref={viewport}
      className="flex max-h-[clamp(12rem,40vh,24rem)] min-h-[clamp(11rem,32vh,19rem)] flex-col overflow-y-auto overscroll-contain border-b border-border-subtle"
    >
      {transcriptVisible ? (
        <div className="m-auto w-full max-w-xl space-y-3 px-1 py-5 sm:py-7">
          {previousContext && (
            <p dir="auto" className={contextText}>
              {previousContext}
            </p>
          )}
          <p
            dir="auto"
            className={`border-s-[3px] border-text-primary ps-4 ${passageText}`}
          >
            {audio ? (
              <ClipTranscriptPassage
                text={transcript}
                timedSpans={timedSpans}
                audio={audio}
                viewport={viewport}
              />
            ) : (
              transcript
            )}
          </p>
          {nextContext && (
            <p dir="auto" className={contextText}>
              {nextContext}
            </p>
          )}
        </div>
      ) : (
        <button
          type="button"
          aria-label={t("podcast:clip.revealTranscript")}
          title={t("podcast:clip.revealTranscript")}
          onClick={onToggleTranscript}
          className="flex w-full flex-1 cursor-pointer items-center justify-center rounded-lg py-5 text-start focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-focus sm:py-7"
        >
          <span
            aria-hidden="true"
            inert
            className="pointer-events-none block w-full max-w-xl select-none space-y-3 px-1"
          >
            {previousContext && (
              <span
                dir="auto"
                className={`line-clamp-1 blur-[5px] ${contextText}`}
              >
                {previousContext}
              </span>
            )}
            <span
              dir="auto"
              className="block border-s-[3px] border-text-primary ps-4"
            >
              <span className={`line-clamp-2 blur-[6px] ${passageText}`}>
                {transcript}
              </span>
            </span>
            {nextContext && (
              <span
                dir="auto"
                className={`line-clamp-1 blur-[5px] ${contextText}`}
              >
                {nextContext}
              </span>
            )}
          </span>
        </button>
      )}
    </div>
  );
}

export function PodcastClipReviewCard({
  title,
  sourceTitle,
  durationLabel,
  playing,
  submitting = false,
  canAnswer = true,
  playbackRate,
  seek,
  onTogglePlay,
  onReplay,
  onToggleSpeed,
  onRetryTranscript,
  refreshingTranscript,
  onUnderstood,
  onStillUnclear,
  ...passage
}: PassageProps & {
  title: string;
  sourceTitle: string;
  durationLabel: string;
  playing: boolean;
  submitting?: boolean;
  canAnswer?: boolean;
  playbackRate: 0.8 | 1;
  seek?: { uri: string; onStart: () => void };
  onTogglePlay: () => void;
  onReplay: () => void;
  onToggleSpeed: () => void;
  onRetryTranscript?: () => void;
  refreshingTranscript?: boolean;
  onUnderstood: () => void;
  onStillUnclear: () => void;
}) {
  const { t, formatter } = useI18n();
  const hasWords = Boolean(passage.transcript.trim());
  const unavailable = seek !== undefined && !seek.uri;
  const passageActions = (
    <>
      {hasWords && passage.transcriptVisible && (
        <ClipControlButton
          label={t("podcast:clip.hideTranscript")}
          onClick={passage.onToggleTranscript}
        >
          <EyeOff aria-hidden="true" size={18} />
        </ClipControlButton>
      )}
      {!hasWords && onRetryTranscript && (
        <ClipControlButton
          label={t("podcast:review.mobile.retryTranscript")}
          disabled={refreshingTranscript}
          onClick={onRetryTranscript}
        >
          <RefreshCw aria-hidden="true" size={18} />
        </ClipControlButton>
      )}
    </>
  );
  const transport = {
    replay: (
      <ClipControlButton
        label={t("podcast:clip.replay")}
        disabled={unavailable}
        onClick={onReplay}
      >
        <RotateCcw aria-hidden="true" size={20} />
      </ClipControlButton>
    ),
    play: (
      <ClipControlButton
        large
        label={t(playing ? "podcast:clip.pause" : "podcast:clip.play")}
        disabled={unavailable}
        onClick={onTogglePlay}
      >
        {playing ? (
          <Pause aria-hidden="true" className="size-8 fill-current" />
        ) : (
          <Play aria-hidden="true" className="ms-1 size-8 fill-current" />
        )}
      </ClipControlButton>
    ),
    rate: (
      <ClipControlButton
        label={t(
          playbackRate === 1
            ? "podcast:clip.slowSpeed"
            : "podcast:clip.normalSpeed",
        )}
        pressed={playbackRate !== 1}
        disabled={unavailable}
        onClick={onToggleSpeed}
      >
        <bdi dir="ltr" className="text-sm font-semibold tabular-nums">
          {formatter.formatNumber(playbackRate, { minimumFractionDigits: 1 })}×
        </bdi>
      </ClipControlButton>
    ),
  };

  return (
    <div className="w-full min-w-0">
      <header className="mb-5 flex min-h-14 items-center gap-4 md:mb-7 md:min-h-16">
        <span
          aria-hidden="true"
          className="grid size-12 shrink-0 place-items-center rounded-2xl border border-border-subtle bg-surface-card text-text-secondary"
        >
          <Headphones size={23} />
        </span>
        <div className="min-w-0">
          <h1
            dir="auto"
            className="break-words font-sans text-xl font-semibold leading-tight tracking-tight text-text-primary sm:text-[1.75rem]"
          >
            {title}
          </h1>
          {sourceTitle && (
            <p dir="auto" className="mt-1 text-sm text-text-secondary">
              {sourceTitle}
            </p>
          )}
        </div>
      </header>
      <section
        aria-label={t("podcast:review.activity.title")}
        className="rounded-3xl border border-border-default bg-surface-card px-4 sm:px-8 lg:px-10"
      >
        <ReviewPassage {...passage} />
        {seek && passage.audio ? (
          <ClipReviewSeekControls
            audio={passage.audio}
            uri={seek.uri}
            onStart={seek.onStart}
            playing={playing}
            durationLabel={durationLabel}
            passageActions={passageActions}
            transport={transport}
          />
        ) : (
          <>
            <div className="mt-3 flex items-center justify-between gap-2">
              <span className="text-sm tabular-nums text-text-secondary">
                {durationLabel}
              </span>
              <div className="flex">{passageActions}</div>
            </div>
            <div
              aria-hidden="true"
              data-playing={playing}
              className="flex h-14 items-center justify-center gap-1"
            >
              {decorativePeaks.map((height, index) => (
                <span
                  key={index}
                  style={{ height: `${height}%` }}
                  className={`w-1 rounded-full ${playing ? "bg-text-primary" : "bg-text-muted/50"}`}
                />
              ))}
            </div>
            <ClipTransportRow {...transport} />
          </>
        )}
        {canAnswer && (
          <div className="flex items-stretch gap-1 border-t border-border-default py-3 sm:py-4">
            <button
              type="button"
              disabled={submitting}
              className={choiceButton}
              onClick={onStillUnclear}
            >
              {t("podcast:clip.stillUnclear")}
            </button>
            <span
              aria-hidden="true"
              className="my-2.5 w-px bg-border-default"
            />
            <button
              type="button"
              disabled={submitting}
              className={choiceButton}
              onClick={onUnderstood}
            >
              {t("podcast:clip.understood")}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
