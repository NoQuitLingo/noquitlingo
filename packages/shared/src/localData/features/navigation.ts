import { subscribeApiMutations, type SourceShelfItem } from "@noquitlingo/api";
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
import type {
  LocalCursor,
  LocalReadContext,
  LocalResource,
} from "../contracts";
import { readRecords } from "../records";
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
import {
  type ContinueBookState,
  continueBookId,
  continueBookStates,
  continueVisibilityKey,
  registerContinueVisibility,
} from "./continueVisibility";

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
  commands: [
    {
      id: "navigation.continue-visibility",
      mode: "local",
      owner: "navigation",
    },
  ],
});
const bookmarkStores = new WeakMap<LocalDataRuntime, ReadingProgressStorage>();
const continueLimit = 20;
type ReadingEntry = {
  sourceId: string;
  filename?: string;
  title: string;
  bookmarkIdentity: ReadingBookmarkIdentity;
};
function continueSnapshot(
  request: NavigationRequest,
  options: { locale: string; includeDeviceLocal?: boolean },
) {
  return snapshotLocalResource(
    "navigation",
    navigationContinueResource(request, options),
    "resource-snapshots",
    (data) => data.visibility?.revision,
  );
}

async function continueCandidates(
  context: LocalReadContext,
  remote: NavigationContinueResponse | undefined,
  withBookmarks: boolean,
) {
  const books = new Map<string, string | undefined>();
  for (const item of remote?.items ?? []) {
    const key = continueVisibilityKey(item);
    if (key) books.set(key, undefined);
  }
  const states = new Map<string, ContinueBookState>();
  const entries: ReadingEntry[] = [];
  let after: LocalCursor | undefined;
  do {
    const page = withBookmarks
      ? await context.query({
          collection: "open-targets",
          parent: "reading:entries",
          limit: continueLimit,
          after,
        })
      : undefined;
    const candidates =
      page?.records.map((row) => row.value as unknown as ReadingEntry) ?? [];
    for (const entry of candidates) {
      const key = continueBookId(entry.sourceId);
      if (key && !states.has(key))
        books.set(key, entry.filename ?? books.get(key));
    }
    for (const [key, value] of await continueBookStates(
      context,
      remote?.visibility,
      books,
    ))
      states.set(key, value);
    books.clear();
    // Hidden chapters must not consume the local window or cause bookmark I/O.
    for (const entry of candidates) {
      if (states.get(continueBookId(entry.sourceId) ?? "")?.hidden) continue;
      entries.push(entry);
      if (entries.length === continueLimit) break;
    }
    after = page?.next ?? undefined;
  } while (after && entries.length < continueLimit);
  return { entries, states };
}

export function navigationContinueLocalResource(
  runtime: LocalDataRuntime,
  request: NavigationRequest,
  options: { locale: string; includeDeviceLocal?: boolean },
): LocalResource<NavigationContinueResponse> {
  const resource = continueSnapshot(request, options);
  return {
    ...resource,
    collections: [
      "resource-snapshots",
      "open-targets",
      "podcast-episodes",
      "library-memberships",
      "library-items",
    ],
    async read(context) {
      const remote = await resource.read(context);
      const store = bookmarkStores.get(runtime);
      const { entries, states } = await continueCandidates(
        context,
        remote.data,
        !!store,
      );
      const stateFor = (item: NavigationContinueItem) =>
        states.get(continueVisibilityKey(item) ?? "");
      const remoteItems = (remote.data?.items ?? []).filter(
        (item) => !stateFor(item)?.hidden,
      );
      const remoteReading = new Map(
        remoteItems
          .filter(
            (item) => item.source_type === "epub" && item.mode === "reading",
          )
          .map((item) => [item.source_id, item]),
      );
      // A synced hide removes the server card. If the reader reopens offline,
      // resolve its title and cover from the admitted shelf, not the chapter.
      const shelfFor = (sourceId: string) =>
        states.get(continueBookId(sourceId) ?? "")?.shelf;
      const missing = entries.flatMap(({ sourceId }) => {
        const shelf = shelfFor(sourceId);
        return shelf && !remoteReading.has(sourceId) ? [shelf.id] : [];
      });
      const shelfItems = new Map(
        (
          await readRecords(context, "library-items", [...new Set(missing)])
        ).map((row) => [row.id, row.value as unknown as SourceShelfItem]),
      );
      const local: NavigationContinueItem[] = [];
      const localReadingIds = new Set<string>();
      const binding = createReadingProgressBinding(
        context.scope,
        () =>
          !context.signal.aborted &&
          runtime.getAdmission()?.scope === context.scope,
      );
      for (const entry of entries) {
        const saved = await readReadingBookmark({
          storage: store!,
          binding,
          identity: entry.bookmarkIdentity,
          signal: context.signal,
        });
        if (!saved) continue;
        const { anchor, completed, pending, confirmed } = saved.value;
        // Opening a reader seeds position zero even when the server has no
        // progress. Don't invent a card or override a real server position.
        if (!completed && anchor.index === 0 && !pending && !confirmed)
          continue;
        // A terminal bookmark supersedes a stale server card even offline.
        // Leave confirmed manual completions at earlier positions to the
        // server: they can be undone independently of the bookmark.
        const atEnd = anchor.index + 1 === entry.bookmarkIdentity.total;
        if (completed && !atEnd && !pending) continue;
        localReadingIds.add(entry.sourceId);
        if (completed || atEnd) continue;
        const existing = remoteReading.get(entry.sourceId);
        const pointer = shelfFor(entry.sourceId);
        const shelf = pointer && shelfItems.get(pointer.id);
        const book =
          shelf && shelf.item_id === pointer?.itemId ? shelf : undefined;
        // A bookmark owns the local position, not the book's display metadata.
        // Keep the server card's cover, grouping identity and activity ordering.
        local.push({
          ...(existing ?? {
            id: `reading:${entry.sourceId}`,
            source_type: "epub",
            content_id: entry.sourceId,
            source_card_id: continueBookId(entry.sourceId),
            source_id: entry.sourceId,
            mode: "reading",
            title: book?.title ?? entry.title,
            cover_image_url: book?.cover?.thumbnail_url ?? book?.cover_url,
            chapter_title: entry.title,
            path: `/reading?source_id=${encodeURIComponent(entry.sourceId)}`,
          }),
          progress_percent: Math.min(
            99,
            Math.round(
              (100 * (anchor.index + 1)) / entry.bookmarkIdentity.total,
            ),
          ),
        });
      }
      const items = [
        ...local,
        ...remoteItems.filter(
          (item) =>
            item.source_type !== "epub" ||
            item.mode !== "reading" ||
            !item.source_id ||
            !localReadingIds.has(item.source_id),
        ),
      ];
      // Advance only the latest eligible chapter. Giving every chapter the same
      // time would reorder the stack and crowd other books out of the window.
      const updated = (item: NavigationContinueItem) =>
        Date.parse(item.updated_at ?? "") || 0;
      const newest = new Map<string, number>();
      items.forEach((item, index) => {
        const key = continueVisibilityKey(item);
        if (!key || !states.get(key)?.reopenedAt) return;
        const previous = newest.get(key);
        if (previous === undefined || updated(item) > updated(items[previous]))
          newest.set(key, index);
      });
      for (const [key, index] of newest) {
        const time = states.get(key)!.reopenedAt!;
        if (Date.parse(time) > updated(items[index]))
          items[index] = { ...items[index], updated_at: time };
      }
      if (newest.size) items.sort((a, b) => updated(b) - updated(a));
      const hasData =
        remote.data ||
        items.length ||
        [...states.values()].some((state) => state.hidden);
      return {
        data: hasData ? { items: items.slice(0, continueLimit) } : undefined,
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
  const options = { locale: "en-US", includeDeviceLocal };
  const continued = navigationContinueLocalResource(runtime, request, options);
  const removeVisibility = registerContinueVisibility(
    runtime,
    continueSnapshot(request, options),
  );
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
    removeVisibility();
    bookmarkStores.delete(runtime);
  };
}
