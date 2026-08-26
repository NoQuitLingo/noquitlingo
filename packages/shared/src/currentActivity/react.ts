import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  getCurrentActivityContext,
  getCurrentActivityRuntimeEpoch,
  removeActivitySource,
  subscribeCurrentActivity,
  upsertActivitySource,
  type UpsertActivitySourceInput,
} from "./store";
import {
  getPodcastBackgroundTasks,
  subscribePodcastBackgroundTasks,
} from "./domains/podcastTaskStore";
import {
  getSemanticBackgroundTasks,
  subscribeSemanticBackgroundTasks,
} from "./domains/semanticTaskStore";
import { createSemanticTasksActivityContribution } from "./contributionBuilders";
import type {
  ActivityPlatform,
  CurrentActivityContextV1,
  PodcastBackgroundTaskActivity,
  SemanticBackgroundTaskActivity,
} from "./types";

export type ActivitySourceInput = UpsertActivitySourceInput | null | undefined;

export function useCurrentActivityContext(): CurrentActivityContextV1 {
  return useSyncExternalStore(
    subscribeCurrentActivity,
    getCurrentActivityContext,
    getCurrentActivityContext,
  );
}

export function usePodcastBackgroundTasks(): readonly PodcastBackgroundTaskActivity[] {
  return useSyncExternalStore(
    subscribePodcastBackgroundTasks,
    getPodcastBackgroundTasks,
    getPodcastBackgroundTasks,
  );
}

export function useSemanticBackgroundTasks(): readonly SemanticBackgroundTaskActivity[] {
  return useSyncExternalStore(
    subscribeSemanticBackgroundTasks,
    getSemanticBackgroundTasks,
    getSemanticBackgroundTasks,
  );
}

export function useSemanticBackgroundActivitySources(
  platform: ActivityPlatform,
  ownerPrefix: string,
): void {
  const tasks = useSemanticBackgroundTasks();
  const visual = useMemo(
    () =>
      createSemanticTasksActivityContribution({
        id: `${ownerPrefix}:visual-background-tasks`,
        platform,
        domain: "visual",
        tasks,
      }),
    [ownerPrefix, platform, tasks],
  );
  const library = useMemo(
    () =>
      createSemanticTasksActivityContribution({
        id: `${ownerPrefix}:library-background-tasks`,
        platform,
        domain: "library",
        tasks,
      }),
    [ownerPrefix, platform, tasks],
  );
  const visualSignature = useMemo(
    () => JSON.stringify(visual?.state ?? null),
    [visual?.state],
  );
  const librarySignature = useMemo(
    () => JSON.stringify(library?.state ?? null),
    [library?.state],
  );

  useActivitySource(
    `${ownerPrefix}:visual-background-tasks`,
    visual
      ? {
          contribution: visual,
          role: "companion",
          attention: "background",
          signature: visualSignature,
        }
      : null,
  );
  useActivitySource(
    `${ownerPrefix}:library-background-tasks`,
    library
      ? {
          contribution: library,
          role: "companion",
          attention: "background",
          signature: librarySignature,
        }
      : null,
  );
}

export function useActivitySource(
  ownerId: string,
  input: ActivitySourceInput,
): void {
  const runtimeEpoch = useSyncExternalStore(
    subscribeCurrentActivity,
    getCurrentActivityRuntimeEpoch,
    getCurrentActivityRuntimeEpoch,
  );

  useEffect(() => {
    if (!input) {
      removeActivitySource(ownerId);
      return;
    }
    upsertActivitySource(ownerId, input);
  }, [ownerId, input, runtimeEpoch]);

  useEffect(
    () => () => {
      removeActivitySource(ownerId);
    },
    [ownerId],
  );
}
