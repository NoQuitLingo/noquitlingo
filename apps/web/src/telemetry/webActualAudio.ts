import { webUsageActivity } from "./invitationActivity";

interface PlayingElement extends EventTarget {
  readonly paused: boolean;
  readonly ended: boolean;
  readonly seeking: boolean;
  readonly readyState: number;
}
let nextEpoch = 0;

/** Browser elapsed time, never media position/playback rate. Attach only after
 * acquiring the physical audio lease, with that lease and local admission fence.
 * Existing media events supply checkpoints; no interval/visibility keepalive.
 * Ambiguous late/buffering boundaries deliberately undercount rather than infer
 * native playing time from position or a delayed event's dispatch time. */
export function observeWebActualAudio(
  audio: PlayingElement,
  isCurrent: () => boolean,
  feature?: "podcast" | "audiobook",
) {
  const epoch = `web-audio-${++nextEpoch}`;
  const attachedAt = performance.now();
  let previousAt = attachedAt;
  let actualPlayingMs = 0;
  let playing = false;
  let disposed = false;
  const read = () => {
    const now = performance.now();
    // A read closes the observed window. A later queued media event cannot
    // backfill its tail into a newer foreground/audio union window.
    previousAt = now;
    return { epoch, sampledAtMs: now, actualPlayingMs };
  };
  const observation = webUsageActivity.observeAudio(read, isCurrent, feature);
  const onPlaying = (event: Event) => {
    const now = performance.now();
    // Media tasks can outlive a source/lease swap on the same element. A queued
    // old `playing` event is not evidence that the new, paused/loading source ran.
    if (
      disposed ||
      !isCurrent() ||
      audio.paused ||
      audio.ended ||
      audio.seeking ||
      audio.readyState < 3 ||
      !Number.isFinite(event.timeStamp) ||
      event.timeStamp < attachedAt ||
      event.timeStamp > now + 1
    )
      return;
    previousAt = now;
    playing = true;
    observation.status(true);
  };
  const onWaiting = () => {
    previousAt = performance.now();
    playing = false;
    // A pending play/seek is still busy, not an invitation stopping point.
    observation.status(false, !audio.paused && !audio.ended);
  };
  const onStopped = () => {
    previousAt = performance.now();
    playing = false;
    observation.status(false);
  };
  const onProgress = (event: Event) => {
    const now = performance.now();
    const through = Math.min(now, event.timeStamp);
    const elapsed = through - previousAt;
    const advancing =
      playing &&
      !audio.paused &&
      !audio.ended &&
      !audio.seeking &&
      audio.readyState >= 3;
    if (
      !disposed &&
      isCurrent() &&
      advancing &&
      Number.isFinite(through) &&
      event.timeStamp <= now + 1 &&
      elapsed >= 0 &&
      now - previousAt <= 60_000
    )
      actualPlayingMs += elapsed;
    previousAt = now;
    observation.status(advancing, !audio.paused && !audio.ended);
  };
  const listeners: Array<[string, EventListener]> = [
    ["playing", onPlaying],
    ["play", onProgress],
    ["timeupdate", onProgress],
    ["waiting", onWaiting],
    ["stalled", onWaiting],
    ["seeking", onWaiting],
    ["pause", onStopped],
    ["ended", onStopped],
    ["emptied", onStopped],
    ["error", onStopped],
  ];
  for (const [name, listener] of listeners)
    audio.addEventListener(name, listener);
  return {
    checkpoint: () => observation.checkpoint(),
    dispose: () => {
      if (disposed) return;
      observation.dispose();
      disposed = true;
      for (const [name, listener] of listeners)
        audio.removeEventListener(name, listener);
    },
  };
}
