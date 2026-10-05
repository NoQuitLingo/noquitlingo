import {
  ApiError,
  bindContentActivityWriter,
  contentProgressApi,
  type ContentActivityRequest,
} from "@lumoralingo/api";
import { newReadingProgressWriteId } from "../../utils/readingProgressOutbox";
import { LocalDataError, type LocalReadContext } from "../contracts";
import { projectedRecord, readRecord } from "../records";
import type { LocalDataRuntime } from "../runtime";
import { defineFeatureData } from "../registry";

export const activityData = defineFeatureData({
  id: "learning-activity",
  preparation: {
    mode: "delegated",
    owner: "activity-lifecycle",
    detail:
      "ContentActivityBuffer, PodcastSessionTracker and Review activity append measured facts; replay shares the runtime journal.",
  },
  resources: [
    {
      id: "events",
      policy: "synced-records",
      owner: "learning-activity-journal",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
  ],
  commands: [
    {
      id: "activity.record",
      owner: "learning-activity-journal",
      mode: "local",
    },
    { id: "podcast.context", owner: "podcast-activity-journal", mode: "local" },
    {
      id: "podcast.activity",
      owner: "podcast-activity-journal",
      mode: "local",
    },
    { id: "review.activity", owner: "review-activity-journal", mode: "local" },
  ],
});
export interface SavedActivity {
  request: Omit<ContentActivityRequest, "mode"> & {
    event_id: string;
    mode:
      ContentActivityRequest["mode"] | "podcast_normal" | "podcast_intensive";
  };
  contributions?: Array<{ date: string; seconds: number }>;
  delivered: boolean;
}
export function projectActivity(
  input: ContentActivityRequest,
): ContentActivityRequest & { event_id: string } {
  if (
    !["epub", "plain_text", "comic", "pdf", "youtube"].includes(
      input.source_type,
    ) ||
    !input.source_id ||
    input.source_id.length > 2048 ||
    !["reading", "sentence_study", "youtube"].includes(input.mode) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(input.local_date) ||
    !Number.isSafeInteger(input.active_seconds_delta) ||
    input.active_seconds_delta < 1 ||
    input.active_seconds_delta > 300
  )
    throw new LocalDataError("invalid-data");
  const id = input.event_id ?? newReadingProgressWriteId();
  if (!/^[a-zA-Z0-9:_-]{1,128}$/.test(id))
    throw new LocalDataError("invalid-data");
  const result: ContentActivityRequest & { event_id: string } = {
    event_id: id,
    source_id: input.source_id,
    source_type: input.source_type,
    mode: input.mode,
    local_date: input.local_date,
    active_seconds_delta: input.active_seconds_delta,
  };
  if (input.anchor) {
    if (
      !["sentence", "page"].includes(input.anchor.kind) ||
      !Number.isSafeInteger(input.anchor.index) ||
      input.anchor.index < 0
    )
      throw new LocalDataError("invalid-data");
    result.anchor = { kind: input.anchor.kind, index: input.anchor.index };
  }
  if (input.update_resume !== undefined)
    result.update_resume = input.update_resume;
  if (input.document_revision != null) {
    if (!/^[a-zA-Z0-9:_@.\-]{1,256}$/.test(input.document_revision))
      throw new LocalDataError("invalid-data");
    result.document_revision = input.document_revision;
  }
  return result;
}
export function activityRecord(value: SavedActivity) {
  return projectedRecord("activity-events", value.request.event_id, value, {
    parent: value.request.local_date,
    order: value.request.local_date,
  });
}
async function saveActivity(
  context: LocalReadContext,
  request: ContentActivityRequest & { event_id: string },
  signal?: AbortSignal,
) {
  const previous = await readRecord(
    context,
    "activity-events",
    request.event_id,
  );
  if (previous) {
    if (
      JSON.stringify((previous.value as unknown as SavedActivity).request) !==
      JSON.stringify(request)
    )
      throw new LocalDataError("conflict");
    return;
  }
  if (signal?.aborted) throw new LocalDataError("retired");
  const event: SavedActivity = { request, delivered: false };
  await context.commit({
    origin: "local",
    upserts: [activityRecord(event)],
    operation: {
      id: request.event_id,
      command: "activity.record",
      collection: "activity-events",
      entityId: request.event_id,
      payload: activityRecord(event).value,
      basis: null,
    },
  });
}
export function registerActivityCommands(runtime: LocalDataRuntime) {
  runtime.registerCommand({
    id: "activity.record",
    async execute(operation, context) {
      const event = operation.payload as unknown as SavedActivity;
      try {
        const response = await contentProgressApi.sendActivity(
          event.request as ContentActivityRequest,
          { signal: context.signal },
        );
        if (response.status !== "ok" || response.event_id !== operation.id)
          throw new LocalDataError("invalid-data");
        return {
          status: "acknowledged",
          records: [activityRecord({ ...event, delivered: true })],
        };
      } catch (error) {
        if (error instanceof ApiError && error.status === 409)
          return { status: "conflict" };
        if (error instanceof ApiError && [403, 404, 410].includes(error.status))
          return { status: "restricted" };
        throw error; // Token expiry/connectivity retains pending intent for reauth.
      }
    },
  });
  return bindContentActivityWriter(async (data, options) => {
    const admission = runtime.getAdmission();
    const context = await runtime.context();
    if (
      admission?.epoch !== runtime.getAdmission()?.epoch ||
      options?.signal?.aborted
    )
      throw new LocalDataError("retired");
    const request = projectActivity(data);
    await saveActivity(context, request, options?.signal ?? undefined);
    void runtime.flush().catch(() => undefined);
    return { status: "saved", event_id: request.event_id };
  });
}
