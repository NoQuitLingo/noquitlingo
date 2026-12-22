import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { SkipBack, SkipForward, X } from "lucide-react";
import { formatTime } from "../content/renderers/audioContentRendererHelpers";
import { useI18n } from "@noquitlingo/i18n/react";
import { ABLoopIcon } from "../ui/ABLoopIcon";
import { useOptionalToast } from "../ui/Toast";
import {
  PODCAST_CLIP_WAVEFORM_PEAKS as PEAKS,
  sampleLocalPodcastClipWaveform,
} from "../../lib/podcastClipWaveform";

const MIN_LOOP_SECONDS = 0.25;
const SKIP_SECONDS = 0.5;
export function ClipControlButton({
  label,
  onClick,
  children,
  pressed,
  disabled,
  large = false,
  appearance = "bare",
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  pressed?: boolean;
  disabled?: boolean;
  large?: boolean;
  appearance?: "bare" | "quiet";
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex shrink-0 items-center justify-center gap-1 rounded-xl px-1 transition-colors hover:bg-text-primary/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-border-focus disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent ${
        appearance === "quiet"
          ? "text-text-secondary"
          : "text-text-primary aria-pressed:bg-text-primary/10"
      } ${large ? "size-14" : "min-h-11 min-w-11"}`}
    >
      {children}
    </button>
  );
}

type Transport = { replay: ReactNode; play: ReactNode; rate: ReactNode };

export function ClipTransportRow({
  replay,
  back,
  play,
  forward,
  rate,
}: Transport & { back?: ReactNode; forward?: ReactNode }) {
  return (
    <div
      dir="ltr"
      className="mx-auto grid w-full max-w-md auto-cols-fr grid-flow-col items-center justify-items-center gap-1 py-3 sm:py-4"
    >
      {replay}
      {back}
      {play}
      {forward}
      {rate}
    </div>
  );
}

function clipClock(seconds: number, precise: boolean) {
  const hundredths = Math.round(seconds * 100);
  return precise && hundredths % 100
    ? `${formatTime(hundredths / 100)}.${String(hundredths % 100).padStart(2, "0")}`
    : formatTime(precise ? hundredths / 100 : seconds);
}

/** Transport is scoped to one admitted Clip lease, never to the episode file. */
export function ClipReviewSeekControls({
  audio,
  uri,
  onStart,
  playing,
  durationLabel,
  passageActions,
  transport,
}: {
  audio: RefObject<HTMLAudioElement | null>;
  uri: string;
  onStart: () => void;
  playing: boolean;
  durationLabel: string;
  passageActions: ReactNode;
  transport: Transport;
}) {
  const { formatter, t } = useI18n();
  const toast = useOptionalToast();
  const [clock, setClock] = useState({ position: 0, duration: 0 });
  const [peaks, setPeaks] = useState<number[]>([]);
  const [loop, setLoop] = useState<{ a: number; b?: number } | null>(null);
  const { position, duration } = clock;
  const seconds = (value: number) =>
    formatter.formatNumber(value, {
      style: "unit",
      unit: "second",
      unitDisplay: "short",
      maximumFractionDigits: 2,
    });
  const elapsed = t("podcast:review.progressPosition", {
    current: seconds(position),
    total: seconds(duration),
  });
  const a = loop?.a;
  const b = loop?.b;

  useEffect(() => {
    const controller = new AbortController();
    void sampleLocalPodcastClipWaveform(uri, controller.signal)
      .then((result) => {
        if (result && !controller.signal.aborted) setPeaks(result);
      })
      // Optional artwork for the range: failed decoding doesn't gate seeking.
      .catch(() => undefined);
    return () => controller.abort();
  }, [uri]);

  useEffect(() => {
    const element = audio.current;
    if (!element) return;
    const update = () =>
      setClock({
        position: element.currentTime,
        duration: Number.isFinite(element.duration) ? element.duration : 0,
      });
    const events = ["loadedmetadata", "durationchange", "timeupdate", "seeked"];
    events.forEach((event) => element.addEventListener(event, update));
    update();
    return () => {
      events.forEach((event) => element.removeEventListener(event, update));
    };
  }, [audio, uri]);

  useEffect(() => {
    const element = audio.current;
    if (!element || a === undefined || b === undefined) return;
    let frame = 0;
    const stop = () => cancelAnimationFrame(frame);
    const tick = () => {
      if (element.paused || document.hidden) return;
      if (element.currentTime >= b) element.currentTime = a;
      frame = requestAnimationFrame(tick);
    };
    const run = () => {
      stop();
      tick();
    };
    const ended = () => {
      if (document.hidden) return;
      element.currentTime = a;
      onStart();
    };
    const seeking = () => {
      if (element.currentTime < a - 0.01 || element.currentTime > b + 0.01) {
        stop();
        setLoop(null);
      }
    };
    element.addEventListener("play", run);
    element.addEventListener("pause", stop);
    element.addEventListener("seeking", seeking);
    element.addEventListener("ended", ended);
    run();
    return () => {
      stop();
      element.removeEventListener("play", run);
      element.removeEventListener("pause", stop);
      element.removeEventListener("seeking", seeking);
      element.removeEventListener("ended", ended);
    };
  }, [a, audio, b, onStart]);

  const seek = (value: number) => {
    const element = audio.current;
    if (!element || !duration) return;
    const target = Math.min(duration, Math.max(0, value));
    if (a !== undefined && b !== undefined && (target < a || target >= b))
      setLoop(null);
    element.currentTime = target;
    setClock({ position: target, duration });
  };
  const mark = () => {
    const element = audio.current;
    if (!element || !duration) return;
    const point = element.currentTime;
    if (a === undefined) {
      if (duration - point < MIN_LOOP_SECONDS) {
        toast?.addToast(
          t("podcast:review.mobile.loopMoveBack", {
            time: seconds(MIN_LOOP_SECONDS),
          }),
          "info",
        );
        return;
      }
      setLoop({ a: point });
    } else if (point - a < MIN_LOOP_SECONDS) {
      toast?.addToast(
        t("podcast:review.mobile.loopMoveForward", {
          time: seconds(MIN_LOOP_SECONDS),
        }),
        "info",
      );
    } else {
      element.currentTime = a;
      setLoop({ a, b: point });
      if (element.paused) onStart();
    }
  };

  const fraction = (value: number) => (duration > 0 ? value / duration : 0);
  const progress = fraction(position);
  const previous = t("podcast:player.skipBack", {
    time: seconds(SKIP_SECONDS),
  });
  const next = t("podcast:player.skipForward", { time: seconds(SKIP_SECONDS) });
  const markLabel = t(
    a === undefined ? "player:loop.setA" : "player:loop.setB",
  );
  const clearLabel = t("podcast:review.mobile.closeLoop");
  return (
    <>
      <div className="mt-3 flex min-h-11 items-center justify-between gap-2">
        <p
          dir="ltr"
          className="whitespace-nowrap text-base tabular-nums text-text-secondary"
        >
          <strong className="font-semibold text-text-primary">
            {clipClock(position, !playing)}
          </strong>
          <span className="mx-1.5 text-text-muted">/</span>
          {duration ? clipClock(duration, true) : durationLabel}
        </p>
        <div className="flex flex-wrap items-center justify-end gap-0.5">
          {passageActions}
          <ClipControlButton
            label={b === undefined ? markLabel : clearLabel}
            pressed={b !== undefined}
            appearance="quiet"
            disabled={b === undefined && duration < MIN_LOOP_SECONDS}
            onClick={b === undefined ? mark : () => setLoop(null)}
          >
            <ABLoopIcon
              mark={b !== undefined ? "AB" : a !== undefined ? "B" : "A"}
              size={20}
              emphasized={a !== undefined}
            />
          </ClipControlButton>
          {a !== undefined && b === undefined && (
            <ClipControlButton label={clearLabel} onClick={() => setLoop(null)}>
              <X size={16} aria-hidden="true" />
            </ClipControlButton>
          )}
        </div>
      </div>
      <div
        dir="ltr"
        className="relative my-1 rounded-md focus-within:outline focus-within:outline-2 focus-within:outline-border-focus"
      >
        <svg
          data-clip-review-waveform=""
          aria-hidden="true"
          viewBox={`0 0 ${PEAKS * 4} 32`}
          preserveAspectRatio="none"
          className="pointer-events-none block h-14 w-full"
        >
          <path
            d={`M0 16h${PEAKS * 4}`}
            vectorEffect="non-scaling-stroke"
            className="stroke-border-default"
          />
          {peaks.map((peak, index) => (
            <rect
              key={index}
              x={4 * index + 1}
              y={(32 - peak) / 2}
              height={peak}
              width="1.5"
              rx="0.75"
              className={
                index / PEAKS < progress
                  ? "fill-text-primary"
                  : "fill-text-muted/75"
              }
            />
          ))}
          {a !== undefined && b !== undefined && (
            <path
              d={`M${fraction(a) * PEAKS * 4} 1H${fraction(b) * PEAKS * 4}`}
              className="stroke-action-primary-bg stroke-2"
            />
          )}
          {[a, b].map(
            (point, index) =>
              point !== undefined && (
                <path
                  key={index}
                  d={`M${fraction(point) * PEAKS * 4} 0v32`}
                  className="stroke-action-primary-bg"
                />
              ),
          )}
        </svg>
        <span
          aria-hidden="true"
          style={{ left: `${progress * 100}%` }}
          className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 rounded-full bg-text-primary before:absolute before:left-1/2 before:top-0 before:size-2 before:-translate-x-1/2 before:rounded-full before:bg-text-primary"
        />
        {/* The newly placed marker must remain visible over a paused playhead. */}
        {[a, b].map(
          (point, index) =>
            point !== undefined && (
              <span
                key={index}
                aria-hidden="true"
                className={`pointer-events-none absolute grid size-4 -translate-x-1/2 place-items-center rounded bg-action-primary-bg text-[10px] font-bold leading-none text-action-primary-fg ${index === 0 ? "top-0" : "bottom-0"}`}
                style={{
                  left: `clamp(0.5rem, ${fraction(point) * 100}%, calc(100% - 0.5rem))`,
                }}
              >
                {index === 0 ? "A" : "B"}
              </span>
            ),
        )}
        <input
          type="range"
          aria-label={t("player:actions.seekAudio")}
          aria-valuetext={elapsed}
          className="absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
          min={0}
          max={duration || 1}
          step={0.05}
          value={position}
          disabled={!duration}
          onChange={(event) => seek(event.currentTarget.valueAsNumber)}
        />
      </div>
      <ClipTransportRow
        {...transport}
        back={
          <ClipControlButton
            label={previous}
            disabled={!duration || position <= 0}
            onClick={() =>
              seek((audio.current?.currentTime ?? 0) - SKIP_SECONDS)
            }
          >
            <SkipBack size={19} aria-hidden="true" className="fill-current" />
          </ClipControlButton>
        }
        forward={
          <ClipControlButton
            label={next}
            disabled={!duration || position >= duration}
            onClick={() =>
              seek((audio.current?.currentTime ?? 0) + SKIP_SECONDS)
            }
          >
            <SkipForward
              size={19}
              aria-hidden="true"
              className="fill-current"
            />
          </ClipControlButton>
        }
      />
    </>
  );
}
