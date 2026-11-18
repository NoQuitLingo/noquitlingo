import {
  type ContentIndexRefreshResponse,
  type ContentIndexStatusResponse,
  type LocalSourceLibrarySource,
  type SourceOpenResponse,
} from "@lumoralingo/api";
import {
  getSemanticBackgroundTasks,
  libraryActivity,
  type ActivityResourceRef,
} from "@lumoralingo/shared/current-activity";

import { resolveLocalSourceOpenTarget } from "@lumoralingo/shared/local-data";
import { getActivityPlatform } from "../currentActivity/platform";
import { apiGet, apiPost } from "../api/auth";
import type { DesktopSettingsSnapshot } from "./desktopBridge";

type GetLocalSourceLibraryOptions = {
  sourceId?: string | null;
  collectionKey?: string | null;
  searchQuery?: string | null;
  itemsLimit?: number;
  itemsOffset?: number;
};

type LocalSourceLibraryResponse = {
  schema_version: string;
  sources: LocalSourceLibrarySource[];
};

function ignoreDesktopSettings(
  settings?: DesktopSettingsSnapshot | null,
): void {
  void settings;
}

type IndexActivityRef = {
  taskId: string;
  platform: ReturnType<typeof getActivityPlatform>;
  sourceId: string;
  resource: ActivityResourceRef;
};

const indexActivityRefs = new Map<string, IndexActivityRef>();
const indexPollTimers = new Map<string, ReturnType<typeof setTimeout>>();

function hasIndexTask(taskId: string): boolean {
  return getSemanticBackgroundTasks().some((task) => task.id === taskId);
}

function observeIndexStatus(status: ContentIndexStatusResponse): void {
  const scope = status.scope || "reading";
  const activityRef = indexActivityRefs.get(scope);
  if (!activityRef || !hasIndexTask(activityRef.taskId)) return;
  const normalized = status.status.toLowerCase();
  if (normalized === "running" || status.rerun_requested) {
    libraryActivity.indexRefreshProgress({
      ...activityRef,
      stage: normalized === "running" ? "processing" : "queued",
    });
    return;
  }
  indexActivityRefs.delete(scope);
  if (normalized === "failed") {
    libraryActivity.indexRefreshFailed({
      ...activityRef,
      errorCode: "index_refresh_failed",
    });
    return;
  }
  libraryActivity.indexRefreshCompleted({
    ...activityRef,
    indexedCount:
      typeof status.stats?.indexed_items === "number"
        ? status.stats.indexed_items
        : undefined,
  });
}

async function fetchIndexStatus(
  scope: string,
): Promise<ContentIndexStatusResponse> {
  const params = new URLSearchParams();
  params.set("scope", scope);
  return apiGet(
    `/api/content/index/status?${params.toString()}`,
  ) as Promise<ContentIndexStatusResponse>;
}

function scheduleIndexPoll(scope: string): void {
  if (indexPollTimers.has(scope)) return;
  const poll = async () => {
    indexPollTimers.delete(scope);
    const activityRef = indexActivityRefs.get(scope);
    if (!activityRef || !hasIndexTask(activityRef.taskId)) return;
    try {
      const status = await fetchIndexStatus(scope);
      observeIndexStatus(status);
      if (hasIndexTask(activityRef.taskId)) {
        indexPollTimers.set(scope, setTimeout(poll, 2000));
      }
    } catch {
      if (hasIndexTask(activityRef.taskId)) {
        indexPollTimers.set(scope, setTimeout(poll, 5000));
      }
    }
  };
  indexPollTimers.set(scope, setTimeout(poll, 1000));
}

function getLocalSourceLibraryUrl(
  options?: GetLocalSourceLibraryOptions,
): string {
  const params = new URLSearchParams();
  if (options?.sourceId) params.set("source_id", options.sourceId);
  if (options?.collectionKey)
    params.set("collection_key", options.collectionKey);
  if (options?.searchQuery) params.set("search_query", options.searchQuery);
  if (typeof options?.itemsLimit === "number") {
    params.set("items_limit", String(options.itemsLimit));
  }
  if (typeof options?.itemsOffset === "number") {
    params.set("items_offset", String(options.itemsOffset));
  }
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return `/api/content/local-source-library${suffix}`;
}

export const sourceLibraryAdapter = {
  async getLocalSourceLibrary(
    options?: GetLocalSourceLibraryOptions,
    settings?: DesktopSettingsSnapshot | null,
  ): Promise<LocalSourceLibraryResponse> {
    ignoreDesktopSettings(settings);
    return apiGet(
      getLocalSourceLibraryUrl(options),
    ) as Promise<LocalSourceLibraryResponse>;
  },

  async getContentIndexStatus(
    options?: { scope?: string },
    settings?: DesktopSettingsSnapshot | null,
  ): Promise<ContentIndexStatusResponse> {
    ignoreDesktopSettings(settings);
    const scope = options?.scope ?? "reading";
    const status = await fetchIndexStatus(scope);
    observeIndexStatus(status);
    return status;
  },

  async refreshContentIndex(
    options?: { scope?: string; wait?: boolean },
    settings?: DesktopSettingsSnapshot | null,
  ): Promise<ContentIndexRefreshResponse> {
    ignoreDesktopSettings(settings);
    const scope = options?.scope ?? "reading";
    const params = new URLSearchParams();
    params.set("scope", scope);
    params.set("wait", String(options?.wait ?? false));
    const response = (await apiPost(
      `/api/content/index/refresh?${params.toString()}`,
      {},
    )) as ContentIndexRefreshResponse;
    const activityRef: IndexActivityRef = {
      taskId: `library-index:${scope}:${Date.now()}`,
      platform: getActivityPlatform(),
      sourceId: "web:library-index",
      resource: {
        type: "library_collection",
        id: scope,
      },
    };
    indexActivityRefs.set(scope, activityRef);
    libraryActivity.indexRefreshStarted({
      ...activityRef,
      stage: options?.wait ? "processing" : "queued",
    });
    scheduleIndexPoll(scope);
    return response;
  },

  async openItem(
    itemDbId: number,
    mode: string,
    settings?: DesktopSettingsSnapshot | null,
  ): Promise<SourceOpenResponse> {
    ignoreDesktopSettings(settings);
    return resolveLocalSourceOpenTarget(
      itemDbId,
      mode,
      () =>
        apiPost(`/api/shelf/items/${itemDbId}/open`, {
          mode,
        }) as Promise<SourceOpenResponse>,
    );
  },
};
