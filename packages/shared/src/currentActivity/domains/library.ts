import type { ActivityPlatform, ActivityResourceRef } from "../types";
import { defineActivityDomain } from "./definition";
import { publishDomainActivityFact } from "./factFactory";
import {
  removeSemanticBackgroundTask,
  upsertSemanticBackgroundTask,
} from "./semanticTaskStore";

export const libraryActivityDefinition = defineActivityDomain({
  domain: "library",
  facts: {
    itemOpened: {
      type: "library.item_opened.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "item fact follows actual navigation/open",
    },
    indexRefreshStarted: {
      type: "library.index_refresh_started.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "refresh starts only after the index service accepts the request",
    },
    indexRefreshCompleted: {
      type: "library.index_refresh_completed.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "completion follows terminal index status",
    },
    indexRefreshFailed: {
      type: "library.index_refresh_failed.v1",
      projection: "recent_action",
      analytics: "none",
      privacy: "content_free",
      test: "failure exposes only a bounded code and collection target",
    },
  },
  capabilities: {
    browseLibrary: {
      projection: "ongoing",
      authority: "loaded Source Library navigation state",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "journey",
      test: "collection, source, and bounded item previews remain available",
    },
    openItem: {
      projection: "recent_action",
      authority:
        "accepted source-open response and committed navigation target",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["itemOpened"],
      coverage: "journey",
      test: "opened item retains stable resource and mode parameters",
    },
    indexRefresh: {
      projection: "ongoing_and_recent",
      authority: "accepted index refresh and terminal index status",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [
        "indexRefreshStarted",
        "indexRefreshCompleted",
        "indexRefreshFailed",
      ],
      coverage: "contract",
      test: "refresh remains visible cross-route and terminates exactly once",
    },
    indexStatusRead: {
      projection: "none",
      authority: "content index status read",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "none",
      test: "status polling does not manufacture a library mutation",
      reason:
        "Read-only index status refresh is support state, not a confirmed user operation.",
    },
  },
} as const);

interface LibraryIndexTaskReference {
  taskId: string;
  platform: ActivityPlatform;
  sourceId: string;
  resource: ActivityResourceRef;
  occurredAt?: string;
}

function boundedErrorCode(value: string | undefined): string {
  const normalized = value?.trim().toLowerCase();
  return normalized && /^[a-z][a-z0-9_.-]{0,79}$/.test(normalized)
    ? normalized
    : "index_refresh_failed";
}

function indexTaskFact(
  key: "indexRefreshStarted" | "indexRefreshCompleted" | "indexRefreshFailed",
  input: LibraryIndexTaskReference,
  payload: Record<string, unknown>,
) {
  return publishDomainActivityFact({
    definition: libraryActivityDefinition.facts[key],
    domain: "library",
    sourceId: input.sourceId,
    resource: input.resource,
    occurredAt: input.occurredAt,
    id: `${input.taskId}:${key}`,
    payload: { taskId: input.taskId, ...payload },
  });
}

export const libraryActivity = {
  itemOpened(input: {
    sourceId: string;
    resource: ActivityResourceRef;
    librarySource?: { id?: string; title?: string; type?: string };
    mode?: string;
    occurredAt?: string;
    id?: string;
  }) {
    return publishDomainActivityFact({
      definition: libraryActivityDefinition.facts.itemOpened,
      domain: "library",
      sourceId: input.sourceId,
      resource: input.resource,
      occurredAt: input.occurredAt,
      id: input.id,
      payload: {
        librarySource: input.librarySource,
        mode: input.mode?.trim() || undefined,
      },
    });
  },
  indexRefreshStarted(
    input: LibraryIndexTaskReference & {
      progress?: number;
      stage?: "queued" | "processing";
    },
  ) {
    upsertSemanticBackgroundTask({
      id: input.taskId,
      domain: "library",
      activity: "content_index",
      platform: input.platform,
      sourceId: input.sourceId,
      resource: input.resource,
      stage: input.stage ?? "queued",
      progress: input.progress,
      operation: "refresh_index",
      updatedAt: input.occurredAt,
    });
    return indexTaskFact("indexRefreshStarted", input, {
      stage: input.stage ?? "queued",
      outcome: "started",
    });
  },
  indexRefreshProgress(
    input: LibraryIndexTaskReference & {
      progress?: number;
      stage?: "queued" | "processing";
    },
  ) {
    return upsertSemanticBackgroundTask({
      id: input.taskId,
      domain: "library",
      activity: "content_index",
      platform: input.platform,
      sourceId: input.sourceId,
      resource: input.resource,
      stage: input.stage ?? "processing",
      progress: input.progress,
      operation: "refresh_index",
      updatedAt: input.occurredAt,
    });
  },
  indexRefreshCompleted(
    input: LibraryIndexTaskReference & { indexedCount?: number },
  ) {
    removeSemanticBackgroundTask(input.taskId);
    return indexTaskFact("indexRefreshCompleted", input, {
      indexedCount: input.indexedCount,
      outcome: "completed",
    });
  },
  indexRefreshFailed(
    input: LibraryIndexTaskReference & { errorCode?: string },
  ) {
    removeSemanticBackgroundTask(input.taskId);
    return indexTaskFact("indexRefreshFailed", input, {
      errorCode: boundedErrorCode(input.errorCode),
      outcome: "failed",
    });
  },
} as const;
