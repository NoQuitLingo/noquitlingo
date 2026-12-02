import { useEffect, useState, type RefObject } from "react";
import { ChevronLeft, ChevronRight, Flag, X } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";
import { useOptionalToast } from "../ui/Toast";

const PEAKS = 64;
const MAX_CLIP_BYTES = 16 * 1024 * 1024;
const MIN_LOOP_SECONDS = 0.25;
const SKIP_SECONDS = 0.5;
const transportButton =
  "inline-flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl border border-border px-2 text-xs font-medium hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg disabled:opacity-40";

async function sampleClip(uri: string, signal: AbortSignal) {
  // Only sample the same verified, already-local audio that the player leased.
  if (!uri.startsWith("blob:") && !uri.startsWith("lumoralingo-media:")) return;
  const response = await fetch(uri, { signal });
  const size = Number(response.headers.get("content-length"));
  if (!response.ok || size <= 0 || size > MAX_CLIP_BYTES) {
    await response.body?.cancel();
    return;
  }
  const bytes = await response.arrayBuffer();
  if (signal.aborted || bytes.byteLength !== size) return;
  const audio = await new OfflineAudioContext(1, 1, 8_000).decodeAudioData(
    bytes,
  );
  if (signal.aborted || audio.duration > 31) return;
  const samples = audio.getChannelData(0);
  return Array.from({ length: PEAKS }, (_, index) => {
    const start = Math.floor((index * samples.length) / PEAKS);
    const end = Math.floor(((index + 1) * samples.length) / PEAKS);
    let peak = 0;
    for (let sample = start; sample < end; sample++)
      peak = Math.max(peak, Math.abs(samples[sample]));
    return Math.max(2, Math.min(31, Math.round(peak * 31)));
  });
}

/** Transport is scoped to one admitted Clip lease, never to the episode file. */
export function ClipReviewSeekControls({
  audio,
  uri,
  onStart,
}: {
  audio: RefObject<HTMLAudioElement | null>;
  uri: string;
  onStart: () => void;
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
    void sampleClip(uri, controller.signal)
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
  const previous = t("podcast:player.skipBack", { time: seconds(SKIP_SECONDS) });
  const next = t("podcast:player.skipForward", { time: seconds(SKIP_SECONDS) });
  const markLabel = t(a === undefined ? "player:loop.setA" : "player:loop.setB");
  const clearLabel = t("podcast:review.mobile.closeLoop");
  return (
    <div className="mx-auto mt-2 max-w-sm" dir="ltr">
      <div className="relative rounded-lg bg-surface-raised focus-within:ring-2 focus-within:ring-action-primary-bg">
        <svg
          data-clip-review-waveform=""
          aria-hidden="true"
          viewBox={`0 0 ${PEAKS * 4} 32`}
          preserveAspectRatio="none"
          className="pointer-events-none block h-11 w-full"
        >
          <path d={`M0 16h${PEAKS * 4}`} className="stroke-border-default" />
          {peaks.map((peak, index) => (
            <rect
              key={index}
              x={4 * index + 1}
              y={(32 - peak) / 2}
              height={peak}
              width="2"
              rx="1"
              className={
                index / PEAKS < progress
                  ? "fill-action-primary-bg"
                  : "fill-text-muted"
              }
            />
          ))}
          {a !== undefined && b !== undefined ? (
            <path
              d={`M${fraction(a) * PEAKS * 4} 1H${fraction(b) * PEAKS * 4}`}
              className="stroke-action-primary-bg stroke-2"
            />
          ) : null}
          {[a, b, position].map((point, index) =>
            point === undefined ? null : (
              <path
                key={index}
                d={`M${fraction(point) * PEAKS * 4} 0v32`}
                className="stroke-action-primary-bg"
              />
            ),
          )}
        </svg>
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
      <p dir="auto" className="mt-1 text-xs tabular-nums text-text-muted">
        {elapsed}
      </p>
      <div className="my-2 flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          aria-label={previous}
          title={previous}
          className={transportButton}
          disabled={!duration || position <= 0}
          onClick={() => seek((audio.current?.currentTime ?? 0) - SKIP_SECONDS)}
        >
          <ChevronLeft aria-hidden="true" className="h-4 w-4" />
          {seconds(SKIP_SECONDS)}
        </button>
        <button
          type="button"
          aria-label={next}
          title={next}
          className={transportButton}
          disabled={!duration || position >= duration}
          onClick={() => seek((audio.current?.currentTime ?? 0) + SKIP_SECONDS)}
        >
          {seconds(SKIP_SECONDS)}
          <ChevronRight aria-hidden="true" className="h-4 w-4" />
        </button>
        <button
          type="button"
          aria-label={b === undefined ? markLabel : clearLabel}
          title={b === undefined ? markLabel : clearLabel}
          className={transportButton}
          disabled={!duration}
          onClick={b === undefined ? mark : () => setLoop(null)}
        >
          {b === undefined ? (
            <Flag aria-hidden="true" className="h-4 w-4" />
          ) : (
            <X aria-hidden="true" className="h-4 w-4" />
          )}
          {a === undefined ? "A" : b === undefined ? "B" : "A–B"}
        </button>
        {a !== undefined && b === undefined ? (
          <button
            type="button"
            aria-label={clearLabel}
            title={clearLabel}
            className={transportButton}
            onClick={() => setLoop(null)}
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        ) : null}
      </div>
    </div>
  );
}
