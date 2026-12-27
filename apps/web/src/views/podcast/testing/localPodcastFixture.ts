import { authService, type LearningSnapshot } from "@noquitlingo/api";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
import {
  registerLearning,
  registerPodcastLists,
} from "@noquitlingo/shared/local-data";
import { vi } from "vitest";
import { createWebLocalFixture } from "../../../test/localDataFixture";

export function podcastTestCache(account = "account-a") {
  const cache = new ClientReadCache(createMemoryCacheStorage());
  const scope = createCacheScope("https://backend.test", account)!;
  authService.setBaseUrl("https://backend.test");
  authService.setSessionScope(scope);
  cache.setScope(scope);
  return cache;
}

export async function createPodcastBusinessFixture(cache: ClientReadCache) {
  const fixture = await createWebLocalFixture(cache);
  // Exercise foreground resources and commands explicitly, not idle preparation.
  // Retire the startup timer before owners register their background recipes.
  vi.spyOn(fixture.runtime, "wake").mockImplementation(() => undefined);
  fixture.runtime.setScope(cache.getScope());
  await fixture.runtime.context();
  const owners = [
    registerPodcastLists(fixture.runtime),
    registerLearning(fixture.runtime),
  ];
  return {
    ...fixture,
    // Keep storage/runtime getters live after the file-backed owner's restart.
    get runtime() {
      return fixture.runtime;
    },
    get storage() {
      return fixture.storage;
    },
    async reopen(nextCache: ClientReadCache, available = false) {
      owners
        .splice(0)
        .reverse()
        .forEach((remove) => remove());
      await fixture.reopen(nextCache, available);
      vi.spyOn(fixture.runtime, "wake").mockImplementation(() => undefined);
      fixture.runtime.setScope(nextCache.getScope());
      await fixture.runtime.context();
      owners.push(
        registerPodcastLists(fixture.runtime),
        registerLearning(fixture.runtime),
      );
    },
    dispose() {
      owners
        .splice(0)
        .reverse()
        .forEach((remove) => remove());
      fixture.dispose();
    },
  };
}
export type PodcastBusinessFixture = Awaited<
  ReturnType<typeof createPodcastBusinessFixture>
>;

export function localOperationCommand(payload: unknown): {
  type?: string;
  action?: string;
} {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return {};
  }
  const command = (payload as Record<string, unknown>).command;
  if (!command || typeof command !== "object" || Array.isArray(command)) {
    return {};
  }
  const fields = command as Record<string, unknown>;
  return {
    ...(typeof fields.type === "string" ? { type: fields.type } : {}),
    ...(typeof fields.action === "string" ? { action: fields.action } : {}),
  };
}

export function preparedPodcastReview({
  title = "Review episode",
  signals,
  progressState,
}: {
  title?: string;
  signals: Array<Record<string, unknown>>;
  progressState?: Record<string, unknown>;
}): LearningSnapshot {
  return {
    protocol_version: 3,
    learning_language: "en",
    domain: "podcast",
    target: "42",
    content_revision: "podcast:8:legacy",
    basis: `sha256:${"a".repeat(64)}`,
    data: {
      eligible: true,
      item: { id: 42, title, metadata: { episode_id: 8 } },
      session_id: null,
      signals,
      progress_state: { review_type: "podcast_episode", ...progressState },
    },
  };
}

export function retainedPodcastCore(value: Record<string, unknown>) {
  const revision = "a".repeat(64);
  return Response.json(
    {
      ...value,
      metadata: {
        ...((value.metadata as Record<string, unknown>) ?? {}),
        transcript_revision: "legacy",
        local_content_revision: revision,
      },
    },
    {
      headers: {
        "Cache-Control": "private, max-age=0",
        "X-NoQuitLingo-Local-Retention": "v1",
        "X-NoQuitLingo-Content-Key": "player-core/podcast%3A8/v1",
        "X-NoQuitLingo-Content-Revision": revision,
        ETag: `"${revision}"`,
      },
    },
  );
}
