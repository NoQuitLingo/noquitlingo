import { getLocalPodcastClipAccess } from "@noquitlingo/api";
import type { NavigationRequest } from "../../clientCache/resources/navigation";
import {
  sentenceReviewPreviewResource,
  readingReviewPreviewResource,
  podcastReviewPreviewResource,
  projectSentenceReviewPreview,
  projectReadingReviewPreview,
  projectPodcastReviewPreview,
} from "../../clientCache/resources/reviewPreview";
import { LocalDataError, type LocalResource } from "../contracts";
import { snapshotLocalResource } from "../snapshot";
import { learningQueueResource } from "./learning";

// Ordinary revalidation can follow live inventory changes. snapshotLocalResource
// still fences denial; only an explicit refreshRequested Retry readmits it.
const refreshMs = 0;
const collections = [
  "resource-snapshots",
  "review-items",
  "review-sessions",
] as const;

/** Display snapshots are durable as-of projections, never session selections.
 * Local reads overlay the existing prepared queue/evidence owner without HTTP,
 * acquiring material, inventing scheduling, or admitting a denied snapshot. */
export function sentenceReviewHubResource(
  request: NavigationRequest,
  locale: string,
) {
  const snapshot = snapshotLocalResource(
    "learning",
    sentenceReviewPreviewResource(request, locale),
  );
  const queue = learningQueueResource("sentence");
  return {
    ...snapshot,
    refreshMs,
    collections,
    recordIds: {
      "resource-snapshots": snapshot.recordIds?.["resource-snapshots"]?.concat(
        queue.id,
      ),
    },
    async read(context) {
      const local = await queue.read(context);
      // Check saved admission after the overlay read as well, so a concurrent
      // display denial cannot revive prepared rows and a first sync isn't lost.
      const saved = await snapshot.read(context);
      if (!local.data) return { ...saved, complete: false };
      return {
        data: projectSentenceReviewPreview({
          ...local.data,
          items: local.data.items.slice(0, 4),
        }),
        complete: local.complete,
      };
    },
  } satisfies LocalResource<ReturnType<typeof projectSentenceReviewPreview>>;
}

export function readingReviewHubResource(
  request: NavigationRequest,
  locale: string,
) {
  const snapshot = snapshotLocalResource(
    "learning",
    readingReviewPreviewResource(request, locale),
  );
  const queue = learningQueueResource("reading");
  return {
    ...snapshot,
    refreshMs,
    collections,
    recordIds: {
      "resource-snapshots": snapshot.recordIds?.["resource-snapshots"]?.concat(
        queue.id,
      ),
    },
    async read(context) {
      const local = await queue.read(context);
      const saved = await snapshot.read(context);
      if (!local.data) return { ...saved, complete: false };
      return {
        data: projectReadingReviewPreview({
          ...local.data,
          items: local.data.items.slice(0, 20),
        }),
        complete: local.complete,
      };
    },
  } satisfies LocalResource<ReturnType<typeof projectReadingReviewPreview>>;
}

export function podcastReviewHubResource(
  request: NavigationRequest,
  locale: string,
) {
  const snapshot = snapshotLocalResource(
    "learning",
    podcastReviewPreviewResource(request, locale),
  );
  return {
    ...snapshot,
    refreshMs,
    collections,
    // The imperative clip inventory reads its own admission/preparation/session
    // snapshots. Do not inherit only the display snapshot's exact record IDs.
    recordIds: undefined,
    async read(context) {
      try {
        const access = getLocalPodcastClipAccess();
        if (!access) throw new LocalDataError("missing");
        const inventory = await access.inventory({ localOnly: true });
        // The clip owner is an imperative binding. Retire its awaited result on
        // cancellation/account ABA, just like reads through the scoped context.
        if (context.signal.aborted) throw new LocalDataError("retired");
        await snapshot.read(context); // A saved denial also fences local inventory.
        return { data: projectPodcastReviewPreview(inventory), complete: true };
      } catch (error) {
        if (context.signal.aborted) throw new LocalDataError("retired");
        if (!(error instanceof LocalDataError) || error.code !== "missing")
          throw error;
        return { ...(await snapshot.read(context)), complete: false };
      }
    },
  } satisfies LocalResource<ReturnType<typeof projectPodcastReviewPreview>>;
}
