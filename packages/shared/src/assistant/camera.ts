import type { components } from "@lumoralingo/api/src/assistant-v2";
import { newLocalEvidenceId } from "../localData/identity";

export type CameraLimits = components["schemas"]["CameraLimits"];
export const cameraThumbnailSize = { width: 16, height: 12 } as const;
type Thumbnail = Uint8Array | Uint8ClampedArray; // RGBA, local only
interface FrameMark { capturedAt: number; thumbnail: Thumbnail }
export interface CameraSample extends FrameMark { width: number; height: number; jpeg(): string }
type Sample = (current: () => boolean) => Promise<CameraSample | null>;

interface CameraCallbacks {
  available(): boolean;
  writable(): boolean;
  start(): boolean;
  frame(id: string, jpeg: string, width: number, height: number): boolean;
  failed(revoked: boolean): void;
}

function sceneChanged(previous: Thumbnail, now: Thumbnail) {
  let difference = 0, changedCells = 0;
  const cells = now.length / 4;
  for (let i = 0; i < now.length; i += 4) {
    const delta = Math.abs(now[i] - previous[i]) + Math.abs(now[i + 1] - previous[i + 1]) + Math.abs(now[i + 2] - previous[i + 2]);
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

  sent(id: string, interval: number, base64Length: number) {
    this.inFlight = id;
    this.imageWireBytes = base64Length + 1024; // leave the existing PCM queue budget available
    this.nextSendAt = performance.now() + interval;
    this.deadline = setTimeout(() => { this.disconnect(); this.wake?.(id); }, 7000);
  }
  receipt(id: string) {
    if (this.inFlight !== id) return;
    this.disconnect();
    this.wake?.();
  }
  disconnect() { clearTimeout(this.deadline); this.inFlight = undefined; this.imageWireBytes = 0; }
}

/** One explicit share, then speech-triggered snapshots. Never queue a picture for later. */
export class CameraCapture {
  private readonly lifetime = new AbortController();
  readonly signal = this.lifetime.signal;
  private sample?: Sample;
  private started = false;
  private initial = true;
  private speaking = false;
  private turn = 0;
  private turnStartedAt = 0;
  private opening = false;
  private nextProbeAt = 0;
  private wake = (timedOut?: string) => {
    if (timedOut && this.pending?.id === timedOut) this.failed();
    else this.schedule();
  };
  private accepted?: FrameMark;
  private pending?: { id: string; mark: FrameMark; initial: boolean; turn?: number };
  private wakeup?: ReturnType<typeof setTimeout>;
  private deadline?: ReturnType<typeof setTimeout>;

  constructor(readonly limits: CameraLimits, private slot: CameraSlot, private io: CameraCallbacks) {
    this.deadline = setTimeout(() => this.failed(), 30000);
  }

  /** Called only after permission and preview readiness. Rebinding a view is not another Share. */
  attach(sample: Sample) {
    if (!this.signal.aborted && this.io.available()) {
      if (!this.started) {
        if (!this.io.start()) { this.failed(); return () => {}; }
        this.started = true;
        clearTimeout(this.deadline);
      }
      this.sample = sample;
      this.slot.wake = this.wake;
      this.schedule();
    }
    return () => {
      if (this.sample === sample) { this.sample = undefined; clearTimeout(this.wakeup); }
    };
  }

  setSpeaking(active: boolean) {
    if (active === this.speaking || this.signal.aborted) return;
    this.speaking = this.opening = active;
    this.turn++;
    if (active) { this.turnStartedAt = performance.now(); this.nextProbeAt = 0; }
    this.schedule();
  }

  private schedule() {
    clearTimeout(this.wakeup);
    if (!this.sample || this.slot.sampling || this.slot.inFlight || (!this.initial && !this.speaking) || !this.io.available()) return;
    const due = Math.max(this.slot.nextSendAt, this.nextProbeAt);
    // Includes immediate onsets: never do image work on the mic buffer callback's stack.
    this.wakeup = setTimeout(() => void this.take(), Math.max(0, Math.ceil(due - performance.now())));
  }

  private async take() {
    const sample = this.sample, initial = this.initial, turn = this.turn;
    if (!sample || this.slot.inFlight || this.slot.sampling || (!initial && !this.speaking) || !this.io.available()) return;
    const now = performance.now();
    if (now < Math.max(this.nextProbeAt, this.slot.nextSendAt)) { this.schedule(); return; }
    if (!this.io.writable()) { this.nextProbeAt = now + 200; this.schedule(); return; }
    const current = () => this.sample === sample && !this.signal.aborted && this.io.available()
      && (this.turn === turn ? initial || this.speaking : initial && this.speaking);
    this.slot.sampling = true;
    this.nextProbeAt = now + this.limits.min_interval_ms;
    try {
      const shot = await sample(current);
      if (!shot || !current() || (this.turn !== turn && shot.capturedAt < this.turnStartedAt)) return;
      this.nextProbeAt = shot.capturedAt + this.limits.min_interval_ms;
      if (shot.thumbnail.length !== cameraThumbnailSize.width * cameraThumbnailSize.height * 4) throw Error("invalid_camera_thumbnail");
      if (!initial && !this.opening && this.accepted && !sceneChanged(this.accepted.thumbnail, shot.thumbnail)) return;
      if (!this.io.writable()) return;
      const jpeg = shot.jpeg();
      if (!jpeg || jpeg.length > 4 * Math.ceil(this.limits.max_bytes / 3)) throw Error("invalid_camera_size");
      const id = newLocalEvidenceId();
      if (!this.io.frame(id, jpeg, shot.width, shot.height)) return;
      this.slot.sent(id, this.limits.min_interval_ms, jpeg.length);
      // Keep only the tiny comparison image and its acquisition time, not the JPEG/encoder.
      this.pending = { id, initial, mark: {capturedAt: shot.capturedAt, thumbnail: shot.thumbnail},
        turn: this.speaking && shot.capturedAt >= this.turnStartedAt ? this.turn : undefined };
    } catch { if (current()) this.failed(); }
    finally { this.slot.sampling = false; this.slot.wake?.(); }
  }

  acknowledge(id: string, status: components["schemas"]["FrameReceipt"]["status"]) {
    const sent = this.pending;
    if (!sent || sent.id !== id) return;
    this.pending = undefined;
    if (status === "accepted") {
      this.accepted = sent.mark;
      if (sent.initial) this.initial = false;
      if (sent.turn === this.turn) this.opening = false;
    }
    // A NACK does not move the baseline or the clock. The slot wakes the current
    // grant after either receipt; only a still-live demand can take a new photo.
  }

  failed(revoked = false) {
    if (!this.signal.aborted) this.io.failed(revoked);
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
