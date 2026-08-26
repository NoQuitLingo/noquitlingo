import {
  sourcesApi,
  type ContentIndexRefreshResponse,
  type ContentIndexStatusResponse,
} from "@lumoralingo/api";
import {
  getSemanticBackgroundTasks,
  libraryActivity,
  type ActivityResourceRef,
} from "@lumoralingo/shared/current-activity";

type IndexActivityRef = {
  taskId: string;
  platform: "mobile";
  sourceId: string;
  resource: ActivityResourceRef;
};

const activityRefs = new Map<string, IndexActivityRef>();
const pollTimers = new Map<string, ReturnType<typeof setTimeout>>();

function hasTask(taskId: string): boolean {
  return getSemanticBackgroundTasks().some((task) => task.id === taskId);
}

function observeStatus(status: ContentIndexStatusResponse): void {
  const scope = status.scope || "reading";
  const activityRef = activityRefs.get(scope);
  if (!activityRef || !hasTask(activityRef.taskId)) return;
  const normalized = status.status.toLowerCase();
  if (normalized === "running" || status.rerun_requested) {
    libraryActivity.indexRefreshProgress({
      ...activityRef,
      stage: normalized === "running" ? "processing" : "queued",
    });
    return;
  }

  activityRefs.delete(scope);
  if (normalized === "failed") {
    libraryActivity.indexRefreshFailed({
      ...activityRef,
      errorCode: "index_refresh_failed",
    });
  } else {
    libraryActivity.indexRefreshCompleted({
      ...activityRef,
      indexedCount:
        typeof status.stats?.indexed_items === "number"
          ? status.stats.indexed_items
          : undefined,
    });
  }
}

function schedulePoll(scope: string): void {
  if (pollTimers.has(scope)) return;
  const poll = async () => {
    pollTimers.delete(scope);
    const activityRef = activityRefs.get(scope);
    if (!activityRef || !hasTask(activityRef.taskId)) return;
    try {
      const status = await sourcesApi.getContentIndexStatus({ scope });
      observeStatus(status);
      if (hasTask(activityRef.taskId)) {
        pollTimers.set(scope, setTimeout(poll, 2000));
      }
    } catch {
      if (hasTask(activityRef.taskId)) {
        pollTimers.set(scope, setTimeout(poll, 5000));
      }
    }
  };
  pollTimers.set(scope, setTimeout(poll, 1000));
}

export async function refreshMobileLibraryIndex(
  options: { scope?: string; wait?: boolean } = {},
): Promise<ContentIndexRefreshResponse> {
  const scope = options.scope ?? "reading";
  const response = await sourcesApi.refreshContentIndex({
    scope,
    wait: options.wait ?? false,
  });
  const activityRef: IndexActivityRef = {
    taskId: `library-index:${scope}:${Date.now()}`,
    platform: "mobile",
    sourceId: "mobile:library-index",
    resource: {
      type: "library_collection",
      id: scope,
      title: `${scope} library index`,
    },
  };
  activityRefs.set(scope, activityRef);
  libraryActivity.indexRefreshStarted({
    ...activityRef,
    stage: options.wait ? "processing" : "queued",
  });
  schedulePoll(scope);
  return response;
}
