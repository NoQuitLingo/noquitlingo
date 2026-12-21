import type { ReviewQueueObservation } from "../hooks/useReviewQueue";

export type ReviewActivityMode = "due" | "random" | "new";
export type ReviewActivityKind = "sentence" | "article" | "podcast_clip";

export type ReviewActivityFlushReason =
  | "heartbeat"
  | "item_change"
  | "hidden"
  | "background"
  | "route_exit"
  | "unmount"
  | "manual";

export interface ReviewActivityItem {
  reviewKind: ReviewActivityKind;
  reviewItemId: string;
  reviewMode: ReviewActivityMode;
  sourceType: string;
  sourceId: string;
  reviewSessionId?: string;
}

export interface ReviewActiveDelta {
  eventVersion: 2;
  sessionId: string;
  sequence: number;
  dedupeKey: string;
  reviewKind: ReviewActivityKind;
  reviewItemId: string;
  reviewMode: ReviewActivityMode;
  sourceType: string;
  sourceId: string;
  reviewSessionId?: string;
  durationMs: number;
  reason: ReviewActivityFlushReason;
  occurredAt: string;
  foreground: boolean;
  idle: boolean;
}

export type ReviewActivityAnalyticsSource = "web" | "mobile" | "desktop";

export const resolveReviewSourceType = (
  sourceId: string,
  sourceType?: string | null,
): string => {
  const explicitType = sourceType?.trim();
  if (explicitType) return explicitType;
  const separatorIndex = sourceId.indexOf(":");
  if (separatorIndex > 0) return sourceId.slice(0, separatorIndex);
  return "unknown";
};

export interface ReviewActiveAnalyticsEvent {
  event_name: "review_active_delta";
  module: "review";
  action: "active_delta";
  source: ReviewActivityAnalyticsSource;
  source_type: "review";
  source_id: string;
  content_id: string;
  session_id: string;
  duration_ms: number;
  event_version: 2;
  client_event_id: string;
  dedupe_key: string;
  occurred_at: string;
  attributes: {
    sequence: number;
    review_kind: ReviewActivityKind;
    review_mode: ReviewActivityMode;
    review_item_id: string;
    review_session_id?: string;
    source_type: string;
    source_id: string;
    flush_reason: ReviewActivityFlushReason;
    foreground: boolean;
    idle: boolean;
    timing_authority: "review_active_v2";
  };
}

export const buildReviewActiveAnalyticsEvent = (
  delta: ReviewActiveDelta,
  source: ReviewActivityAnalyticsSource,
): ReviewActiveAnalyticsEvent => ({
  event_name: "review_active_delta",
  module: "review",
  action: "active_delta",
  source,
  source_type: "review",
  source_id: delta.sourceId,
  content_id: delta.reviewItemId,
  session_id: delta.sessionId,
  duration_ms: delta.durationMs,
  event_version: 2,
  client_event_id: delta.dedupeKey,
  dedupe_key: delta.dedupeKey,
  occurred_at: delta.occurredAt,
  attributes: {
    sequence: delta.sequence,
    review_kind: delta.reviewKind,
    review_mode: delta.reviewMode,
    review_item_id: delta.reviewItemId,
    ...(delta.reviewSessionId
      ? { review_session_id: delta.reviewSessionId }
      : {}),
    source_type: delta.sourceType,
    source_id: delta.sourceId,
    flush_reason: delta.reason,
    foreground: delta.foreground,
    idle: delta.idle,
    timing_authority: "review_active_v2",
  },
});

export interface ReviewAnswerAnalyticsInput {
  kind: "answer" | "correction";
  action: string;
  durationMs: number;
  result: {
    item_id: string | number;
    rating: unknown;
    transition_id: string | number;
  };
}

export interface ReviewAnswerAnalyticsEvent {
  event_name: "review_submit" | "review_correct";
  module: "review";
  action: string;
  source_type: "review";
  content_id: string;
  event_version: 2;
  attributes: {
    rating: unknown;
    transition_id: string | number;
    answer_latency_ms: number;
    timing_authority: "review_active_v2";
  };
}

export const buildReviewAnswerAnalyticsEvent = (
  event: ReviewAnswerAnalyticsInput,
): ReviewAnswerAnalyticsEvent => ({
  event_name: event.kind === "answer" ? "review_submit" : "review_correct",
  module: "review",
  action: event.action,
  source_type: "review",
  content_id: String(event.result.item_id),
  event_version: 2,
  attributes: {
    rating: event.result.rating,
    transition_id: event.result.transition_id,
    answer_latency_ms: event.durationMs,
    timing_authority: "review_active_v2",
  },
});

export interface ReviewObservationAnalyticsEvent {
  event_name:
    | "review_submit"
    | "review_correct"
    | "review_response_recorded"
    | "review_help_requested"
    | "review_help_response"
    | "review_help_skipped"
    | "review_item_advanced"
    | "review_context_revealed"
    | "review_audio_played"
    | "review_session_started"
    | "review_session_completed"
    | "review_session_exited";
  module: "review";
  action: string;
  source: ReviewActivityAnalyticsSource;
  source_type: "review";
  source_id?: string;
  content_id?: string;
  session_id: string;
  duration_ms?: number;
  event_version: 1 | 2;
  client_event_id: string;
  dedupe_key: string;
  occurred_at: string;
  attributes: Record<string, unknown>;
}

export const buildReviewObservationAnalyticsEvent = (
  observation: ReviewQueueObservation,
  source: ReviewActivityAnalyticsSource,
): ReviewObservationAnalyticsEvent | null => {
  if (
    observation.type === "context_visibility_changed" &&
    !observation.visible
  ) {
    return null;
  }

  const item = "item" in observation ? observation.item : undefined;
  const sourceType = item
    ? resolveReviewSourceType(item.sourceId, item.sourceType)
    : undefined;
  const dedupeKey = `review-observation-v1:${observation.reviewSessionId}:${observation.sequence}:${observation.type}`;
  const attributes: Record<string, unknown> = {
    sequence: observation.sequence,
    review_mode: observation.reviewMode,
    review_session_id: observation.reviewSessionId,
    ...(item
      ? {
          review_item_id: item.id,
          source_type: sourceType,
          source_id: item.sourceId,
        }
      : {}),
  };

  let eventName: ReviewObservationAnalyticsEvent["event_name"];
  let action: string;
  let eventVersion: 1 | 2 = 1;

  switch (observation.type) {
    case "response_recorded":
      eventName =
        observation.outcomeAuthority === "schedule_transition"
          ? observation.responseKind === "answer"
            ? "review_submit"
            : "review_correct"
          : "review_response_recorded";
      action = observation.action;
      eventVersion =
        observation.outcomeAuthority === "schedule_transition" ? 2 : 1;
      attributes.response_kind = observation.responseKind;
      attributes.trigger = observation.trigger;
      attributes.outcome_authority = observation.outcomeAuthority;
      attributes.answer_latency_ms = observation.durationMs;
      if (observation.result) {
        attributes.rating = observation.result.rating;
        attributes.transition_id = observation.result.transition_id;
        attributes.timing_authority = "review_active_v2";
      }
      break;
    case "help_requested":
      eventName = "review_help_requested";
      action = "request_help";
      attributes.help_stage = observation.helpStage;
      attributes.trigger = observation.trigger;
      break;
    case "help_responded":
      eventName = "review_help_response";
      action = observation.response;
      attributes.help_stage = observation.helpStage;
      attributes.advances = observation.advances;
      break;
    case "help_skipped":
      eventName = "review_help_skipped";
      action = observation.reason;
      attributes.help_stage = observation.helpStage;
      break;
    case "item_advanced":
      eventName = "review_item_advanced";
      action = observation.reason;
      attributes.to_item_id = observation.toItemId;
      attributes.queue_completed = observation.queueCompleted;
      break;
    case "context_visibility_changed":
      eventName = "review_context_revealed";
      action = "reveal";
      break;
    case "audio_played":
      eventName = "review_audio_played";
      action = "play";
      attributes.target = observation.target;
      attributes.trigger = observation.trigger;
      break;
    case "session_started":
      eventName = "review_session_started";
      action = "start";
      attributes.initial_item_count = observation.initialItemCount;
      break;
    case "session_completed":
      eventName = "review_session_completed";
      action = "complete";
      attributes.reviewed_item_count = observation.reviewedItemCount;
      break;
    case "session_exited":
      eventName = "review_session_exited";
      action = "exit";
      attributes.reviewed_item_count = observation.reviewedItemCount;
      attributes.reason = observation.reason;
      break;
    default: {
      const exhaustive: never = observation;
      return exhaustive;
    }
  }

  return {
    event_name: eventName,
    module: "review",
    action,
    source,
    source_type: "review",
    source_id: item?.sourceId,
    content_id: item?.id,
    session_id: observation.reviewSessionId,
    event_version: eventVersion,
    client_event_id: dedupeKey,
    dedupe_key: dedupeKey,
    occurred_at: observation.observedAt,
    attributes,
  };
};

export interface ReviewActivityTrackerOptions {
  emitDelta: (delta: ReviewActiveDelta) => Promise<void> | void;
  now?: () => number;
  createSessionId?: () => string;
  heartbeatMs?: number;
  idleMs?: number;
  maxDeltaMs?: number;
  initialForeground?: boolean;
  scheduleInterval?: (callback: () => void, intervalMs: number) => unknown;
  cancelInterval?: (handle: unknown) => void;
  onEmitError?: (error: unknown) => void;
}

const DEFAULT_HEARTBEAT_MS = 5_000;
const DEFAULT_IDLE_MS = 60_000;
const DEFAULT_MAX_DELTA_MS = 60_000;

const createDefaultSessionId = (): string => {
  const cryptoRef = globalThis.crypto as
    { randomUUID?: () => string } | undefined;
  if (cryptoRef?.randomUUID) return cryptoRef.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
};

const scheduleDefaultInterval = (
  callback: () => void,
  intervalMs: number,
): unknown => globalThis.setInterval(callback, intervalMs);

const cancelDefaultInterval = (handle: unknown): void => {
  globalThis.clearInterval(handle as ReturnType<typeof setInterval>);
};

/**
 * Platform-neutral Review active-time authority.
 *
 * The tracker measures bounded foreground activity and emits immutable,
 * sequence-addressed deltas. Transport retries reuse the same delta and dedupe
 * key, so the server can accept each interval at most once.
 */
export class ReviewActivityTracker {
  readonly sessionId: string;

  private readonly emitDelta: ReviewActivityTrackerOptions["emitDelta"];
  private readonly now: () => number;
  private readonly heartbeatMs: number;
  private readonly idleMs: number;
  private readonly maxDeltaMs: number;
  private readonly scheduleInterval: NonNullable<
    ReviewActivityTrackerOptions["scheduleInterval"]
  >;
  private readonly cancelInterval: NonNullable<
    ReviewActivityTrackerOptions["cancelInterval"]
  >;
  private readonly onEmitError: (error: unknown) => void;

  private item: ReviewActivityItem | null = null;
  private foreground: boolean;
  private running = false;
  private lastSampleAt = 0;
  private lastInteractionAt = 0;
  private pendingMs = 0;
  private sequence = 0;
  private intervalHandle: unknown = null;
  private outbox: ReviewActiveDelta[] = [];
  private drainPromise: Promise<void> | null = null;

  constructor(options: ReviewActivityTrackerOptions) {
    this.emitDelta = options.emitDelta;
    this.now = options.now ?? Date.now;
    this.heartbeatMs = Math.max(
      1,
      Math.floor(options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS),
    );
    this.idleMs = Math.max(1, Math.floor(options.idleMs ?? DEFAULT_IDLE_MS));
    this.maxDeltaMs = Math.max(
      1,
      Math.floor(options.maxDeltaMs ?? DEFAULT_MAX_DELTA_MS),
    );
    this.foreground = options.initialForeground ?? true;
    this.scheduleInterval = options.scheduleInterval ?? scheduleDefaultInterval;
    this.cancelInterval = options.cancelInterval ?? cancelDefaultInterval;
    this.onEmitError = options.onEmitError ?? (() => {});
    this.sessionId = (options.createSessionId ?? createDefaultSessionId)();
  }

  start(item: ReviewActivityItem): void {
    if (this.running) {
      void this.changeItem(item).catch(this.onEmitError);
      return;
    }

    const now = this.readNow();
    this.item = item;
    this.running = true;
    this.lastSampleAt = now;
    this.lastInteractionAt = now;
    this.ensureHeartbeat();
  }

  async changeItem(item: ReviewActivityItem): Promise<void> {
    if (!this.running || !this.item) {
      this.start(item);
      return;
    }
    if (
      this.item.reviewKind === item.reviewKind &&
      this.item.reviewItemId === item.reviewItemId &&
      this.item.reviewMode === item.reviewMode &&
      this.item.sourceType === item.sourceType &&
      this.item.sourceId === item.sourceId &&
      this.item.reviewSessionId === item.reviewSessionId
    )
      return;

    const now = this.readNow();
    this.sample(now);
    this.enqueuePending("item_change", now);
    this.item = item;
    this.lastSampleAt = now;
    this.lastInteractionAt = now;
    await this.drainOutbox();
  }

  recordInteraction(): void {
    if (!this.running || !this.item) return;
    const now = this.readNow();
    this.sample(now);
    if (this.foreground) {
      this.lastInteractionAt = now;
      this.lastSampleAt = now;
    }
  }

  async setForeground(
    foreground: boolean,
    hiddenReason: Extract<
      ReviewActivityFlushReason,
      "hidden" | "background"
    > = "hidden",
  ): Promise<void> {
    if (this.foreground === foreground) return;

    const now = this.readNow();
    if (this.running && this.item) {
      this.sample(now);
    }
    this.foreground = foreground;

    if (foreground) {
      this.lastSampleAt = now;
      this.lastInteractionAt = now;
      return;
    }

    this.enqueuePending(hiddenReason, now);
    await this.drainOutbox();
  }

  async flush(reason: ReviewActivityFlushReason): Promise<void> {
    const now = this.readNow();
    if (this.running && this.item) {
      this.sample(now);
      this.enqueuePending(reason, now);
    }
    await this.drainOutbox();
  }

  async stop(
    reason: Extract<ReviewActivityFlushReason, "route_exit" | "unmount">,
  ): Promise<void> {
    const now = this.readNow();
    if (this.running && this.item) {
      this.sample(now);
      this.enqueuePending(reason, now);
    }
    this.running = false;
    this.item = null;
    this.clearHeartbeat();
    await this.drainOutbox();
  }

  private readNow(): number {
    const value = this.now();
    if (!Number.isFinite(value)) return this.lastSampleAt;
    return Math.max(this.lastSampleAt, value);
  }

  private sample(now: number): void {
    if (!this.running || !this.item) return;

    if (this.foreground) {
      const activeUntil = Math.min(now, this.lastInteractionAt + this.idleMs);
      if (activeUntil > this.lastSampleAt) {
        this.pendingMs += activeUntil - this.lastSampleAt;
      }
    }
    this.lastSampleAt = now;
  }

  private enqueuePending(reason: ReviewActivityFlushReason, now: number): void {
    if (!this.item) return;

    let wholePendingMs = Math.floor(this.pendingMs);
    this.pendingMs -= wholePendingMs;
    while (wholePendingMs > 0) {
      const durationMs = Math.min(wholePendingMs, this.maxDeltaMs);
      wholePendingMs -= durationMs;
      this.sequence += 1;
      this.outbox.push({
        eventVersion: 2,
        sessionId: this.sessionId,
        sequence: this.sequence,
        dedupeKey: `review-active-v2:${this.sessionId}:${this.sequence}`,
        reviewKind: this.item.reviewKind,
        reviewItemId: this.item.reviewItemId,
        reviewMode: this.item.reviewMode,
        sourceType: this.item.sourceType,
        sourceId: this.item.sourceId,
        ...(this.item.reviewSessionId
          ? { reviewSessionId: this.item.reviewSessionId }
          : {}),
        durationMs,
        reason,
        occurredAt: new Date(now).toISOString(),
        foreground: this.foreground,
        idle: now >= this.lastInteractionAt + this.idleMs,
      });
    }
  }

  private drainOutbox(): Promise<void> {
    if (this.drainPromise) return this.drainPromise;
    if (this.outbox.length === 0) return Promise.resolve();

    const drain = async () => {
      while (this.outbox.length > 0) {
        const delta = this.outbox[0];
        if (!delta) return;
        await this.emitDelta(delta);
        this.outbox.shift();
      }
    };
    this.drainPromise = drain().finally(() => {
      this.drainPromise = null;
    });
    return this.drainPromise;
  }

  private ensureHeartbeat(): void {
    if (this.intervalHandle !== null) return;
    this.intervalHandle = this.scheduleInterval(() => {
      void this.flush("heartbeat").catch(this.onEmitError);
    }, this.heartbeatMs);
  }

  private clearHeartbeat(): void {
    if (this.intervalHandle === null) return;
    this.cancelInterval(this.intervalHandle);
    this.intervalHandle = null;
  }
}
