import type { AnalyticsConsent } from "./consent";
import {
  isRandomId,
  type AnalyticsEvent,
  type AnalyticsFeature,
} from "./contracts";

export interface LearningAttempt {
  readonly feature: AnalyticsFeature;
}
interface AttemptState {
  handle: LearningAttempt;
  id: string;
  activeMs: number;
  ready: boolean;
  engaged: boolean;
}

/** Optional milestones only; does not read or modify functional learning journals. */
export class LearningAnalytics {
  private visitId: string | null = null;
  private qualified = false;
  private readonly attempts = new Map<AnalyticsFeature, AttemptState>();
  private readonly unsubscribe: () => void;

  constructor(
    private readonly consent: AnalyticsConsent,
    private readonly randomUUID: () => string,
  ) {
    // Any grant/context/withdrawal transition retires in-flight completion handles.
    this.unsubscribe = consent.subscribe(() => this.beginVisit());
  }

  /** Sampling interest is independent of the one-time invitation counter. */
  get needsActiveTime(): boolean {
    if (!this.consent.snapshot().collecting) return false;
    for (const state of this.attempts.values()) {
      if (state.ready && !state.engaged) return true;
    }
    return false;
  }

  /** Reuse the platform's existing observed-visit boundary; never run a timer here. */
  beginVisit(): void {
    this.visitId = null;
    this.qualified = false;
    this.attempts.clear();
  }

  /** A new observed foreground activation, using existing lifecycle events.
   * Live attempts may span visits. Time thresholds restart; an already accepted
   * study/review completion cannot qualify again merely by switching focus. */
  beginObservedVisit(): void {
    this.visitId = null;
    this.qualified = false;
    for (const state of this.attempts.values()) {
      if (state.handle.feature === "study" || state.handle.feature === "review")
        continue;
      state.activeMs = 0;
      state.engaged = false;
    }
  }

  dispose(): void {
    this.unsubscribe();
    this.beginVisit();
  }

  start(feature: AnalyticsFeature): LearningAttempt | null {
    if (
      !this.consent.snapshot().collecting ||
      !["reading", "podcast", "audiobook", "study", "review"].includes(feature)
    )
      return null;
    let id: string;
    try {
      this.visitId ??= this.randomUUID();
      id = this.randomUUID();
    } catch {
      return null;
    }
    if (!isRandomId(id) || !isRandomId(this.visitId)) return null;
    const state: AttemptState = {
      handle: Object.freeze({ feature }),
      id,
      activeMs: 0,
      ready: false,
      engaged: false,
    };
    this.attempts.set(feature, state);
    if (feature === "reading") this.emit(state, "reading_opened");
    else if (feature === "podcast" || feature === "audiobook")
      this.emit(state, "listening_requested");
    return state.handle;
  }

  ready(handle: LearningAttempt): void {
    const state = this.current(handle);
    if (
      !state ||
      state.ready ||
      handle.feature === "study" ||
      handle.feature === "review"
    )
      return;
    state.ready = true;
    this.emit(
      state,
      handle.feature === "reading" ? "reading_ready" : "listening_started",
    );
  }

  /** Already measured active elapsed time, not media position or wall time while idle. */
  active(handle: LearningAttempt, milliseconds: number): void {
    const state = this.current(handle);
    if (
      !state ||
      !state.ready ||
      state.engaged ||
      !Number.isFinite(milliseconds) ||
      milliseconds < 0
    )
      return;
    const threshold = handle.feature === "reading" ? 60_000 : 30_000;
    state.activeMs = Math.min(threshold, state.activeMs + milliseconds);
    if (state.activeMs < threshold) return;
    state.engaged = true;
    this.emit(
      state,
      handle.feature === "reading" ? "reading_engaged" : "listening_engaged",
    );
    this.qualify(state);
  }

  complete(handle: LearningAttempt): void {
    const state = this.current(handle);
    if (
      !state ||
      state.engaged ||
      (handle.feature !== "study" && handle.feature !== "review")
    )
      return;
    state.engaged = true;
    this.emit(state, "study_activity_completed");
    this.qualify(state);
  }

  stop(handle: LearningAttempt): void {
    if (this.attempts.get(handle.feature)?.handle === handle)
      this.attempts.delete(handle.feature);
  }

  private current(handle: LearningAttempt): AttemptState | null {
    if (!this.consent.snapshot().collecting) return null;
    const state = this.attempts.get(handle.feature);
    return state?.handle === handle ? state : null;
  }

  private emit(state: AttemptState, event: AnalyticsEvent): boolean {
    try {
      this.visitId ??= this.randomUUID();
    } catch {
      return false;
    }
    return (
      isRandomId(this.visitId) &&
      this.consent.capture({
        event,
        feature: state.handle.feature,
        visitId: this.visitId,
        attemptId: state.id,
      })
    );
  }

  private qualify(state: AttemptState): void {
    if (!this.qualified && this.emit(state, "learning_visit_qualified"))
      this.qualified = true;
  }
}
