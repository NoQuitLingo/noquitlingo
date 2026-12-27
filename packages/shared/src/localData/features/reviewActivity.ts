import { analyticsApi, ApiError, authService } from "@noquitlingo/api";
import { LocalDataError } from "../contracts";
import { getLocalDataRuntime, type LocalDataRuntime } from "../runtime";
import { projectedRecord, readRecord } from "../records";
import {
  buildReviewActiveAnalyticsEvent,
  type ReviewActiveDelta,
  type ReviewActivityAnalyticsSource,
  type ReviewActiveAnalyticsEvent,
} from "../../utils/reviewActivityTracker";

export interface SavedReviewActivity {
  kind: "review";
  event: ReviewActiveAnalyticsEvent;
  delivered: boolean;
}
function reviewActivityRecord(value: SavedReviewActivity) {
  return projectedRecord("activity-events", value.event.dedupe_key, value, {
    parent: "review",
    order: value.event.occurred_at,
  });
}
/** This is the durable owner of review-active v2 events. General factual
 * analytics keep their existing queue; the same event never enters both. */
export function createReviewActivityWriter(
  source: ReviewActivityAnalyticsSource,
) {
  const guard = authService.captureLocalAdmissionGuard();
  return async (delta: ReviewActiveDelta) => {
    if (!guard()) throw new LocalDataError("retired");
    await saveReviewActivity(delta, source);
  };
}
export async function saveReviewActivity(
  delta: ReviewActiveDelta,
  source: ReviewActivityAnalyticsSource,
): Promise<void> {
  const runtime = getLocalDataRuntime();
  if (!runtime) throw new LocalDataError("storage-unavailable");
  const admission = runtime.getAdmission(),
    context = await runtime.context();
  if (admission?.epoch !== runtime.getAdmission()?.epoch)
    throw new LocalDataError("retired");
  const isPodcastClip = delta.reviewKind === "podcast_clip";
  const alternateMode = isPodcastClip ? "new" : "random";
  if (
    !/^[a-zA-Z0-9._-]{1,128}$/.test(delta.sessionId) ||
    !Number.isSafeInteger(delta.sequence) ||
    delta.sequence < 1 ||
    delta.sequence > 2147483647 ||
    delta.dedupeKey !==
      `review-active-v2:${delta.sessionId}:${delta.sequence}` ||
    !Number.isSafeInteger(delta.durationMs) ||
    delta.durationMs < 1 ||
    delta.durationMs > 60000 ||
    !["sentence", "article", "podcast_clip"].includes(delta.reviewKind) ||
    (delta.reviewMode !== "due" && delta.reviewMode !== alternateMode) ||
    (isPodcastClip && !delta.reviewSessionId?.trim()) ||
    !Number.isFinite(Date.parse(delta.occurredAt))
  )
    throw new LocalDataError("invalid-data");
  const event = buildReviewActiveAnalyticsEvent(delta, source);
  const previous = await readRecord(
    context,
    "activity-events",
    event.dedupe_key,
  );
  if (previous) {
    if (
      JSON.stringify(
        (previous.value as unknown as SavedReviewActivity).event,
      ) !== JSON.stringify(event)
    )
      throw new LocalDataError("conflict");
    return;
  }
  const row = reviewActivityRecord({ kind: "review", event, delivered: false });
  await context.commit({
    origin: "local",
    upserts: [row],
    operation: {
      id: event.dedupe_key,
      command: "review.activity",
      collection: "activity-events",
      entityId: event.dedupe_key,
      payload: row.value,
      basis: null,
    },
  });
  void runtime.flush().catch(() => undefined);
}
export function registerReviewActivity(runtime: LocalDataRuntime) {
  runtime.registerCommand({
    id: "review.activity",
    async execute(operation, context) {
      const value = operation.payload as unknown as SavedReviewActivity;
      if (context.signal.aborted) throw new LocalDataError("retired");
      try {
        const response = await analyticsApi.batchEvents(
          { events: [value.event] },
          { signal: context.signal },
        );
        if (response.rejected || response.accepted + response.deduped !== 1)
          return { status: "conflict" };
        return {
          status: "acknowledged",
          records: [reviewActivityRecord({ ...value, delivered: true })],
        };
      } catch (error) {
        if (error instanceof ApiError && error.status === 409)
          return { status: "conflict" };
        if (error instanceof ApiError && error.status === 403)
          return { status: "restricted" };
        throw error;
      }
    },
  });
}
