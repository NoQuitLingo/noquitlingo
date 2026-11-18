import {
  parseActualPlayingSnapshot,
  type ActualPlayingSnapshot,
} from "./actualPlaying";
import type { AnalyticsInvitation } from "./invitation";

const IDLE_MS = 30_000;
const UNOBSERVED_FOREGROUND_MS = 60_000;
type AudioReader = () => unknown;
interface Checkpoint {
  beforeMs: number;
  afterMs: number;
  foregroundBeforeMs: number;
  foregroundAfterMs: number;
  audio: ActualPlayingSnapshot | null;
}

/**
 * Event-driven, installation-local measurement only. Domain owners supply live
 * readiness/interaction and a fresh native scalar reader, never functional
 * journals. One foreground surface and one audio owner can contribute at a time.
 * Nothing here schedules a timer or persists a reconstructable activity history.
 */
export class ActiveUseClock {
  private visible = false;
  private foreground: {
    ready: boolean;
    activeUntil: number;
    onActive?: (milliseconds: number) => void;
  } | null = null;
  private audio: {
    read: AudioReader;
    onActive?: (milliseconds: number) => void;
  } | null = null;
  private lastAtMs: number;
  private foregroundMs = 0;
  private previous: Checkpoint | null = null;
  private generation = 0;
  private sampling = false;

  constructor(
    private readonly invitation: Pick<
      AnalyticsInvitation,
      "counting" | "observeInterval" | "checkpoint"
    >,
    private readonly admitted: () => boolean,
    private readonly now: () => number = () => performance.now(),
    private readonly isObserved: () => boolean = () => false,
  ) {
    this.lastAtMs = now();
  }

  /** Retire at the auth/context boundary, before any asynchronous teardown. */
  reset(): void {
    this.generation++;
    this.foreground = null;
    this.audio = null;
    this.previous = null;
    this.foregroundMs = 0;
    this.lastAtMs = this.now();
  }

  setVisible(visible: boolean): void {
    // Sample before reopening foreground, so native background playback is not
    // also treated as foreground use. No JS keepalive is needed while hidden.
    this.checkpoint();
    this.visible = visible;
    this.invitation.checkpoint();
  }

  beginForeground(onActive?: (milliseconds: number) => void) {
    this.checkpoint();
    const owner = { ready: false, activeUntil: this.now() + IDLE_MS, onActive };
    this.foreground = owner;
    return {
      ready: () => {
        if (this.foreground !== owner) return;
        this.checkpoint();
        owner.ready = true;
      },
      interact: () => {
        if (this.foreground !== owner) return;
        this.checkpoint();
        owner.activeUntil = this.now() + IDLE_MS;
      },
      checkpoint: () => {
        if (this.foreground === owner) this.checkpoint();
      },
      dispose: () => {
        if (this.foreground !== owner) return;
        this.checkpoint();
        this.foreground = null;
        this.invitation.checkpoint();
      },
    };
  }

  attachAudio(read: AudioReader, onActive?: (milliseconds: number) => void) {
    this.checkpoint();
    const owner = { read, onActive };
    this.generation++;
    this.audio = owner;
    this.previous = null;
    this.checkpoint(); // Baseline only, never the new player's lifetime total.
    return {
      checkpoint: () => {
        if (this.audio === owner) this.checkpoint();
      },
      dispose: () => {
        if (this.audio !== owner) return;
        this.checkpoint();
        this.generation++;
        this.audio = null;
        this.previous = null;
        this.checkpoint();
        this.invitation.checkpoint();
      },
    };
  }

  checkpoint(): void {
    if (this.sampling) return;
    this.sampling = true;
    try {
      this.sample();
    } catch {
      // Optional measurement cannot break playback or learning. Failed reads
      // cannot leak their old window into the next successful reconciliation.
      this.previous = null;
    } finally {
      this.sampling = false;
    }
  }

  private sample(): void {
    if (!this.admitted() || (!this.invitation.counting && !this.isObserved())) {
      this.previous = null;
      this.foregroundMs = 0;
      this.lastAtMs = this.now();
      return;
    }
    const generation = this.generation;
    const foregroundOwner = this.foreground;
    const audioOwner = this.audio;
    const beforeMs = this.advanceForeground();
    const foregroundBeforeMs = this.foregroundMs;
    let rawAudio: unknown = null;
    try {
      rawAudio = this.audio?.read() ?? null;
    } catch {
      /* unavailable */
    }
    const audio = parseActualPlayingSnapshot(rawAudio);
    const afterMs = this.advanceForeground();
    if (generation !== this.generation || !this.admitted()) {
      this.previous = null;
      return;
    }
    if (rawAudio !== null && !audio) {
      this.previous = null;
      return;
    }
    const current = {
      beforeMs,
      afterMs,
      foregroundBeforeMs,
      foregroundAfterMs: this.foregroundMs,
      audio,
    };
    const previous = this.previous;
    this.previous = current;
    if (!previous) return;

    // Foreground is bracketed INSIDE consecutive native sampling instants;
    // neither matching clock origins nor zero native-read latency is assumed.
    let foregroundActiveMs = foregroundBeforeMs - previous.foregroundAfterMs;
    let elapsedMs = beforeMs - previous.afterMs;
    let audioPlayingMs = 0;
    if (audio) {
      if (!previous.audio || previous.audio.epoch !== audio.epoch) return;
      elapsedMs = audio.sampledAtMs - previous.audio.sampledAtMs;
      audioPlayingMs = audio.actualPlayingMs - previous.audio.actualPlayingMs;
      // Native Android timestamps have integer-ms resolution while JS may be
      // fractional. Cap foreground to this independently measured window;
      // quantization must not discard otherwise valid native audio as well.
      foregroundActiveMs = Math.min(foregroundActiveMs, elapsedMs);
    }
    if (
      ![elapsedMs, foregroundActiveMs, audioPlayingMs].every(
        (n) => Number.isFinite(n) && n >= 0,
      ) ||
      foregroundActiveMs > elapsedMs ||
      audioPlayingMs > elapsedMs
    ) {
      this.previous = null;
      return;
    }
    // A missing audio read may credit foreground only; current.audio is null so
    // later recovery starts a baseline and cannot count that same window again.
    this.invitation.observeInterval({
      elapsedMs,
      foregroundActiveMs,
      audioPlayingMs,
    });
    // Independent optional sinks can outlive invitation eligibility. They receive
    // only this validated window, never the cumulative/local installation total.
    if (foregroundOwner === this.foreground) {
      try {
        foregroundOwner?.onActive?.(foregroundActiveMs);
      } catch {
        /* optional */
      }
    }
    if (audioOwner === this.audio) {
      try {
        audioOwner?.onActive?.(audioPlayingMs);
      } catch {
        /* optional */
      }
    }
  }

  private advanceForeground(): number {
    const now = this.now();
    if (!Number.isFinite(now) || now < 0 || now < this.lastAtMs) {
      this.previous = null;
      this.lastAtMs = now;
      throw new Error("Invalid monotonic activity clock");
    }
    if (
      this.visible &&
      this.foreground?.ready &&
      now - this.lastAtMs <= UNOBSERVED_FOREGROUND_MS
    ) {
      this.foregroundMs += Math.max(
        0,
        Math.min(now, this.foreground.activeUntil) - this.lastAtMs,
      );
    }
    this.lastAtMs = now;
    return now;
  }
}
