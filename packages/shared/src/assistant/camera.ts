import type { components } from "@noquitlingo/api/src/assistant-v2";
import { newLocalEvidenceId } from "../localData/identity";

export type CameraLimits = components["schemas"]["CameraLimits"];
export const cameraThumbnailSize = { width: 16, height: 12 } as const;
type Thumbnail = Uint8Array | Uint8ClampedArray; // RGBA, local only
export interface CameraSample {
  capturedAt: number;
  thumbnail: Thumbnail | (() => Thumbnail);
  width: number;
  height: number;
  jpeg(): string;
}

function readThumbnail(shot: CameraSample) {
  const pixels =
    typeof shot.thumbnail === "function" ? shot.thumbnail() : shot.thumbnail;
  if (
    pixels.length !==
    cameraThumbnailSize.width * cameraThumbnailSize.height * 4
  )
    throw Error("invalid_camera_thumbnail");
  return pixels;
}
type Sample = (current: () => boolean) => Promise<CameraSample | null>;

/** Fixed phases only. Never pass device errors, image data or frame IDs. */
export type CameraDiagnostic =
  | "native_ready"
  | "photo_ready"
  | "clock_fallback"
  | "photo_retry"
  | "photo_resized"
  | "network_hold"
  | "network_resumed"
  | "frame_reduced"
  | "first_accepted"
  | "preview_failed"
  | "revoked"
  | "capture_failed"
  | "thumbnail_failed"
  | "size_failed"
  | "send_failed"
  | "receipt_timeout";

/** Only for streams with packets during silence. A burst of old packets after
 * a gap is not yet evidence that the connection can carry another picture. */
export class CameraAudioClock {
  private lastPacket = performance.now();
  private lastGap = -Infinity;

  received() {
    const now = performance.now();
    if (now - this.lastPacket >= 1000) this.lastGap = now;
    this.lastPacket = now;
  }

  get stalled() {
    return (
      performance.now() - this.lastPacket >= 1000 ||
      this.lastPacket - this.lastGap < 1000
    );
  }

  get constrained() {
    return performance.now() - this.lastGap < 15_000;
  }
}

interface CameraOptions {
  clock?: CameraAudioClock;
  trace?(phase: CameraDiagnostic): void;
  continuous?: boolean;
  immediateSpeechFrame?: boolean;
  available(): boolean;
  writable(): boolean;
  start(): boolean;
  frame(id: string, jpeg: string, width: number, height: number): boolean;
  failed(revoked: boolean): void;
}

function sceneChanged(previous: Thumbnail, now: Thumbnail) {
  let difference = 0,
    changedCells = 0;
  const cells = now.length / 4;
  for (let i = 0; i < now.length; i += 4) {
    const delta =
      Math.abs(now[i] - previous[i]) +
      Math.abs(now[i + 1] - previous[i + 1]) +
      Math.abs(now[i + 2] - previous[i + 2]);
    difference += delta;
    if (delta >= 3 * 36) changedCells++;
  }
  // Ignore minor exposure/encoder noise; also detect a new object in part of the view.
  return difference >= cells * 3 * 14 || changedCells >= cells * 0.1;
}

/** Switching the camera off/on must not bypass a native capture or outstanding upload. */
export class CameraSlot {
  sampling = false;
  nextSendAt = 0;
  inFlight?: string;
  imageWireBytes = 0;
  wake?: (timedOut?: string) => void;
  private deadline?: ReturnType<typeof setTimeout>;

  sent(
    id: string,
    interval: number,
    base64Length: number,
    clock?: CameraAudioClock,
  ) {
    this.inFlight = id;
    this.imageWireBytes = base64Length + 1024; // leave the existing PCM queue budget available
    this.nextSendAt = performance.now() + interval;
    const expire = () => {
      this.disconnect();
      this.wake?.(id);
    };
    this.deadline = setTimeout(() => {
      // Keep the same single upload outstanding during a temporary outage.
      // Never retransmit it or grant extra time on a healthy connection.
      if (clock?.stalled) this.deadline = setTimeout(expire, 7000);
      else expire();
    }, 7000);
  }
  receipt(id: string) {
    if (this.inFlight !== id) return;
    this.disconnect();
    this.wake?.();
  }
  disconnect() {
    clearTimeout(this.deadline);
    this.inFlight = undefined;
    this.imageWireBytes = 0;
  }
}

/** One explicit share, sampled on speech or continuously. Never queue a picture for later. */
export class CameraCapture {
  private readonly lifetime = new AbortController();
  readonly signal = this.lifetime.signal;
  private sample?: Sample;
  private startOnProviderEdge = false;
  private started = false;
  private initial = true;
  private speaking = false;
  private turn = 0;
  private turnStartedAt = 0;
  private opening = false;
  private nextProbeAt = 0;
  private networkHold = false;
  private wake = (timedOut?: string) => {
    if (timedOut && this.pending?.id === timedOut)
      this.failed(false, "receipt_timeout");
    else this.schedule();
  };
  private accepted?: Thumbnail;
  private pending?: {
    id: string;
    thumbnail?: Thumbnail;
    initial: boolean;
    turn?: number;
  };
  private wakeup?: ReturnType<typeof setTimeout>;
  private deadline?: ReturnType<typeof setTimeout>;

  constructor(
    readonly limits: CameraLimits,
    private slot: CameraSlot,
    private io: CameraOptions,
  ) {
    this.deadline = setTimeout(() => this.failed(), 30000);
  }

  get continuous() {
    return this.io.continuous ?? false;
  }

  get immediateSpeechFrame() {
    return this.io.immediateSpeechFrame ?? false;
  }

  /** Called only after permission and preview readiness. Rebinding a view is not another Share. */
  attach(sample: Sample, { startOnProviderEdge = false } = {}) {
    if (!this.signal.aborted && this.io.available()) {
      if (!this.started) {
        if (!this.io.start()) {
          this.failed();
          return () => {};
        }
        this.started = true;
        clearTimeout(this.deadline);
      }
      this.sample = sample;
      this.startOnProviderEdge = startOnProviderEdge;
      this.slot.wake = this.wake;
      this.schedule();
    }
    return () => {
      if (this.sample === sample) {
        this.sample = undefined;
        clearTimeout(this.wakeup);
      }
    };
  }

  setSpeaking(active: boolean) {
    if (this.continuous || active === this.speaking || this.signal.aborted)
      return;
    this.speaking = this.opening = active;
    this.turn++;
    if (active) {
      this.turnStartedAt = performance.now();
      this.nextProbeAt = 0;
    }
    this.schedule(active && !this.initial && this.startOnProviderEdge);
  }

  get reduceFrame() {
    return this.io.clock?.constrained ?? false;
  }

  private writable() {
    const hold = this.io.clock?.stalled ?? false;
    if (hold !== this.networkHold) {
      this.networkHold = hold;
      this.trace(hold ? "network_hold" : "network_resumed");
    }
    return !hold && this.io.writable();
  }

  private get wantsFrame() {
    return this.initial || this.speaking || this.continuous;
  }

  private schedule(immediate = false) {
    clearTimeout(this.wakeup);
    if (
      !this.sample ||
      this.slot.sampling ||
      this.slot.inFlight ||
      !this.wantsFrame ||
      !this.io.available()
    )
      return;
    const due = Math.max(this.slot.nextSendAt, this.nextProbeAt);
    // A provider-only preview can request the next native frame before the
    // reply UI re-renders. Local speech edges must stay off the mic callback.
    const delay = Math.ceil(due - performance.now());
    if (immediate && delay <= 0) void this.take();
    else this.wakeup = setTimeout(() => void this.take(), Math.max(0, delay));
  }

  private async take() {
    const sample = this.sample,
      initial = this.initial,
      turn = this.turn;
    if (
      !sample ||
      this.slot.inFlight ||
      this.slot.sampling ||
      !this.wantsFrame ||
      !this.io.available()
    )
      return;
    const now = performance.now();
    if (now < Math.max(this.nextProbeAt, this.slot.nextSendAt)) {
      this.schedule();
      return;
    }
    if (!this.writable()) {
      this.nextProbeAt = now + 200;
      this.schedule();
      return;
    }
    const current = () =>
      this.sample === sample &&
      !this.signal.aborted &&
      this.io.available() &&
      (this.turn === turn ? this.wantsFrame : initial && this.speaking);
    this.slot.sampling = true;
    this.nextProbeAt = now + this.limits.min_interval_ms;
    let failure: CameraDiagnostic = "capture_failed";
    try {
      const shot = await sample(current);
      if (
        !shot ||
        !current() ||
        (this.turn !== turn && shot.capturedAt < this.turnStartedAt)
      )
        return;
      this.nextProbeAt = shot.capturedAt + this.limits.min_interval_ms;
      // Continuous sharing needs no local comparison image. In speech mode,
      // defer only a mandatory opening's thumbnail until just after enqueue.
      const defer =
        !initial && this.opening && typeof shot.thumbnail === "function";
      failure = "thumbnail_failed";
      const thumbnail =
        this.continuous || defer ? undefined : readThumbnail(shot);
      if (
        !initial &&
        !this.opening &&
        this.accepted &&
        thumbnail &&
        !sceneChanged(this.accepted, thumbnail)
      )
        return;
      if (!this.writable()) return;
      failure = "size_failed";
      const jpeg = shot.jpeg();
      if (!jpeg || jpeg.length > 4 * Math.ceil(this.limits.max_bytes / 3))
        throw Error("invalid_camera_size");
      failure = "send_failed";
      const id = newLocalEvidenceId();
      if (!this.io.frame(id, jpeg, shot.width, shot.height)) return;
      this.slot.sent(
        id,
        this.limits.min_interval_ms,
        jpeg.length,
        this.io.clock,
      );
      // Never retain the JPEG/encoder in the upload slot.
      failure = "thumbnail_failed";
      this.pending = {
        id,
        initial,
        thumbnail: defer ? readThumbnail(shot) : thumbnail,
        turn:
          this.speaking && shot.capturedAt >= this.turnStartedAt
            ? this.turn
            : undefined,
      };
    } catch {
      if (current()) this.failed(false, failure);
    } finally {
      this.slot.sampling = false;
      this.slot.wake?.();
    }
  }

  acknowledge(
    id: string,
    status: components["schemas"]["FrameReceipt"]["status"],
  ) {
    const sent = this.pending;
    if (!sent || sent.id !== id) return;
    this.pending = undefined;
    if (status === "accepted") {
      this.accepted = sent.thumbnail;
      if (sent.initial) {
        this.initial = false;
        this.trace("first_accepted");
      }
      if (sent.turn === this.turn) this.opening = false;
    }
    // A NACK does not move the baseline or the clock. The slot wakes the current
    // grant after either receipt; only a still-live demand can take a new photo.
  }

  trace(phase: CameraDiagnostic) {
    if (this.signal.aborted) return;
    try {
      this.io.trace?.(phase);
    } catch {
      // Optional diagnostics must never prevent camera shutdown.
    }
  }

  failed(revoked = false, phase: CameraDiagnostic = "preview_failed") {
    if (this.signal.aborted) return;
    this.trace(revoked ? "revoked" : phase);
    this.io.failed(revoked);
  }

  release() {
    if (this.slot.wake === this.wake) this.slot.wake = undefined;
    this.lifetime.abort();
    clearTimeout(this.wakeup);
    clearTimeout(this.deadline);
    this.sample = this.pending = this.accepted = undefined;
    return this.started;
  }
}
