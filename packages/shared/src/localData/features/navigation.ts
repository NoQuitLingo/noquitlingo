import { subscribeApiMutations } from "@lumoralingo/api";
import {
  navigationContinueResource,
  navigationSummaryResource,
  type NavigationRequest,
  type NavigationContinueItem,
  type NavigationContinueResponse,
} from "../../clientCache/resources/navigation";
import {
  readReadingBookmark,
  type ReadingBookmarkIdentity,
} from "../../utils/readingBookmarkStore";
import { createReadingProgressBinding } from "../../utils/readingProgressBinding";
import type { ReadingProgressStorage } from "../../utils/readingProgressOutbox";
import { subscribeContentProgressChanged } from "../../utils/contentProgressEvents";
import type { LocalResource } from "../contracts";
import { snapshotLocalResource } from "../snapshot";
import { localFeaturesForMutation } from "../mutationEffects";
import {
  cacheDomainsForMutation,
  isAudiobookProgressMutation,
  isReadingBookmarkMutation,
} from "../../clientCache/mutationInvalidation";
import { requestPreparationRefresh } from "../preparation";
import type { LocalDataRuntime } from "../runtime";
import { defineFeatureData } from "../registry";
import { requestStatisticsRefresh } from "./statistics";
import { requestReadingProgressPreparationRefresh } from "./reading";

export const navigationData = defineFeatureData({
  id: "navigation",
  preparation: {
    mode: "coordinated",
    owner: "registerNavigationPreparation",
    detail:
      "Refresh summary/Continue and project existing bookmarks and saved catalog open targets.",
  },
  resources: [
    {
      id: "summary",
      policy: "synced-records",
      owner: "library-catalog",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "continue",
      policy: "synced-records",
      owner: "domain-progress-projections",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
  ],
  commands: [],
});
const bookmarkStores = new WeakMap<LocalDataRuntime, ReadingProgressStorage>();
export function navigationContinueLocalResource(
  runtime: LocalDataRuntime,
  request: NavigationRequest,
  options: { locale: string; includeDeviceLocal?: boolean },
): LocalResource<NavigationContinueResponse> {
  const resource = snapshotLocalResource(
    "navigation",
    navigationContinueResource(request, options),
  );
  return {
    ...resource,
    collections: ["resource-snapshots", "open-targets", "podcast-episodes"],
    async read(context) {
      const remote = await resource.read(context);
      const store = bookmarkStores.get(runtime);
      if (!store) return remote;
      const entries = await context.query({
        collection: "open-targets",
        parent: "reading:entries",
        limit: 20,
      });
      const remoteItems = remote.data?.items ?? [];
      const local: NavigationContinueItem[] = [];
      const binding = createReadingProgressBinding(
        context.scope,
        () =>
          !context.signal.aborted &&
          runtime.getAdmission()?.scope === context.scope,
      );
      for (const record of entries.records) {
        const entry = record.value as unknown as {
          sourceId: string;
          title: string;
          bookmarkIdentity: ReadingBookmarkIdentity;
        };
        const saved = await readReadingBookmark({
          storage: store,
          binding,
          identity: entry.bookmarkIdentity,
          signal: context.signal,
        });
        if (!saved || saved.value.completed) continue;
        const existing = remoteItems.find(
          (item) =>
            item.source_type === "epub" &&
            item.mode === "reading" &&
            item.source_id === entry.sourceId,
        );
        // A bookmark owns the local position, not the book's display metadata.
        // Keep the server card's cover, grouping identity and activity ordering.
        local.push({
          ...(existing ?? {
            id: `reading:${entry.sourceId}`,
            source_type: "epub",
            content_id: entry.sourceId,
            source_id: entry.sourceId,
            mode: "reading",
            title: entry.title,
            chapter_title: entry.title,
            path: `/reading?source_id=${encodeURIComponent(entry.sourceId)}`,
          }),
          progress_percent:
            (100 * (saved.value.anchor.index + 1)) /
            entry.bookmarkIdentity.total,
        });
      }
      const ids = new Set(local.map((item) => item.source_id));
      const items = [
        ...local,
        ...remoteItems.filter(
          (item) =>
            item.source_type !== "epub" ||
            item.mode !== "reading" ||
            !ids.has(item.source_id),
        ),
      ].slice(0, 20);
      return {
        data: items.length || remote.data ? { items } : undefined,
        complete: !!remote.data,
      };
    },
  };
}
export function registerNavigationPreparation(
  runtime: LocalDataRuntime,
  request: NavigationRequest,
  storage: ReadingProgressStorage,
  includeDeviceLocal = false,
) {
  bookmarkStores.set(runtime, storage);
  const continued = navigationContinueLocalResource(runtime, request, {
    locale: "en-US",
    includeDeviceLocal,
  });
  const summary = snapshotLocalResource(
    "navigation",
    navigationSummaryResource(request, { locale: "en-US", previewLimit: 12 }),
  );
  const removers = [continued, summary].map((resource) =>
    runtime.registerRecipe({
      id: resource.id,
      feature: "navigation",
      kind: "metadata",
      run: async () => {
        await runtime.synchronize(resource as LocalResource<unknown>);
        return false;
      },
    }),
  );
  const progress = subscribeContentProgressChanged(() =>
    runtime.changed(["open-targets", "podcast-episodes"]),
  );
  // The existing typed API-mutation event carries accepted domain effects. It
  // marks declared features due without clearing their local records first.
  const mutations = subscribeApiMutations((event) => {
    if (event.scope !== runtime.getAdmission()?.scope) return;
    if (isReadingBookmarkMutation(event)) {
      runtime.requestResourceRefresh(continued);
      void requestReadingProgressPreparationRefresh(
        runtime,
        event.scope,
        event.contentProgress!,
      ).catch(() => undefined);
      return;
    }
    if (isAudiobookProgressMutation(event)) {
      runtime.requestResourceRefresh(continued);
      void requestStatisticsRefresh(runtime, event.scope).catch(
        () => undefined,
      );
      return;
    }
    const features = localFeaturesForMutation(event);
    runtime.requestRefresh(
      features.filter((feature) => feature !== "statistics"),
    );
    if (features.includes("statistics"))
      void requestStatisticsRefresh(runtime, event.scope).catch(
        () => undefined,
      );
    const domains = cacheDomainsForMutation(event);
    if (event.contentProgress)
      void requestReadingProgressPreparationRefresh(
        runtime,
        event.scope,
        event.contentProgress,
      ).catch(() => undefined);
    const preparation = [
      ...(domains.includes("reading-core") ? ["reading", "learning"] : []),
      ...(domains.includes("review-preview") ? ["learning"] : []),
      ...(domains.includes("podcast-catalog") ? ["podcast"] : []),
    ];
    if (preparation.length)
      void requestPreparationRefresh(runtime, event.scope, preparation).catch(
        () => undefined,
      );
  });
  return () => {
    removers.forEach((remove) => remove());
    progress();
    mutations();
    bookmarkStores.delete(runtime);
  };
}
