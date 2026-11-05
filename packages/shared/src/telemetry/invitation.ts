import { isRecord, type AnalyticsStorage } from "./contracts";

export const INVITATION_ACTIVE_MS = 3 * 60 * 60 * 1000;
export const INVITATION_COPY = {
  title: "Help improve LumoraLingo",
  body: "Would you like to share usage analytics? This helps us understand which features people use and improve the app.",
  privacy: "We won't send your reading content, audio, or AI conversations.",
} as const;
const KEY = "lumora:analytics:invitation:v1";
interface InvitationState {
  version: 1;
  activeMs: number;
  offered: boolean;
}

/**
 * Only a local total and offered bit, never a reconstructable activity history.
 * Platform owner supplies matching, non-overlapping measured intervals from its
 * existing lifecycle/player checkpoints. No positions, timestamps or IDs persist.
 */
export class AnalyticsInvitation {
  private state: InvitationState = { version: 1, activeMs: 0, offered: false };
  private available = true;
  private savedActiveMs = 0;

  constructor(private readonly storage: AnalyticsStorage) {
    try {
      const raw = storage.getItem(KEY);
      if (raw) {
        if (raw.length > 256) throw new Error("invalid invitation state");
        const value: unknown = JSON.parse(raw);
        if (
          !isRecord(value) ||
          value.version !== 1 ||
          typeof value.activeMs !== "number" ||
          !Number.isFinite(value.activeMs) ||
          value.activeMs < 0 ||
          value.activeMs > INVITATION_ACTIVE_MS ||
          typeof value.offered !== "boolean"
        )
          throw new Error("invalid invitation state");
        this.state = {
          version: 1,
          activeMs: value.activeMs,
          offered: value.offered,
        };
        this.savedActiveMs = value.activeMs;
      }
    } catch {
      this.available = false;
    }
  }

  get counting(): boolean {
    return (
      this.available &&
      !this.state.offered &&
      this.state.activeMs < INVITATION_ACTIVE_MS
    );
  }

  get eligible(): boolean {
    return (
      this.available &&
      !this.state.offered &&
      this.state.activeMs >= INVITATION_ACTIVE_MS
    );
  }

  /**
   * Durations refer to the SAME elapsed-real-time window, not seek position.
   * max(foreground,audio) is a conservative lower bound of their union: overlap
   * counts once; disjoint activity in one window may undercount, never overcount.
   * Foreground must already exclude idle; audio must exclude pause/buffering.
   */
  observeInterval(window: {
    elapsedMs: number;
    foregroundActiveMs: number;
    audioPlayingMs: number;
  }): void {
    if (!this.counting) return;
    const { elapsedMs, foregroundActiveMs, audioPlayingMs } = window;
    if (
      ![elapsedMs, foregroundActiveMs, audioPlayingMs].every(
        (n) => Number.isFinite(n) && n >= 0,
      ) ||
      foregroundActiveMs > elapsedMs ||
      audioPlayingMs > elapsedMs
    )
      return;
    this.state.activeMs = Math.min(
      INVITATION_ACTIVE_MS,
      this.state.activeMs + Math.max(foregroundActiveMs, audioPlayingMs),
    );
    // At most one tiny write per minute of admitted activity, plus transitions.
    if (this.eligible || this.state.activeMs - this.savedActiveMs >= 60_000)
      this.checkpoint();
  }

  checkpoint(): void {
    if (!this.available || this.savedActiveMs === this.state.activeMs) return;
    this.persist();
  }

  /** Persist before showing: crash/dismissal/refusal must not nag on next launch. */
  claimOffer(state: {
    visible: boolean;
    naturalStop: boolean;
    playing: boolean;
    allowedContext: boolean;
    hasDecision: boolean;
  }): boolean {
    if (
      !this.eligible ||
      !state.visible ||
      !state.naturalStop ||
      state.playing ||
      !state.allowedContext ||
      state.hasDecision
    )
      return false;
    this.state.offered = true;
    return this.persist();
  }

  /** A Settings choice also retires the installation-wide invitation. */
  suppress(): void {
    if (!this.available || this.state.offered) return;
    this.state.offered = true;
    this.persist();
  }

  private persist(): boolean {
    try {
      this.storage.setItem(KEY, JSON.stringify(this.state));
      this.savedActiveMs = this.state.activeMs;
      return true;
    } catch {
      this.available = false;
      return false;
    }
  }
}
