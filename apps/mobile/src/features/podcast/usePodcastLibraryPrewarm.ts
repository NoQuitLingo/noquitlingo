import { useCallback, useRef } from "react";
import { useFocusEffect } from "expo-router";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { authFetch, podcastApi } from "@lumoralingo/api";
import { useCacheAdmission } from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  podcastFavoritesResource,
  podcastRecentResource,
  podcastCategoriesResource,
  podcastTrendingResource,
  type CacheResource,
} from "@lumoralingo/shared/client-cache";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { loadOnlinePodcastPreview } from "./podcastReadNetwork";
import type { PodcastTopTab } from "./podcastHomeHelpers";

// Let navigation/foreground queries start before warming hidden metadata.
const PREWARM_IDLE_MS = 750;

/** One background reader for the focused Podcast hub. It never enables hidden
 * Query observers, so reconnect cannot turn warming into parallel refetches. */
export function usePodcastLibraryPrewarm(
  activeTab: PodcastTopTab,
  enabled: boolean,
  playlistPickerOpen: boolean,
  prewarmPlaylists: (signal: AbortSignal) => Promise<void>,
) {
  const cache = getMobileClientCache();
  const admission = useCacheAdmission(cache);
  const { locale } = useI18n();
  const deniedAdmission = useRef<typeof admission | null>(null);

  useFocusEffect(
    useCallback(() => {
      if (!enabled || !admission.scope) return;
      let disposed = false;
      let controller: AbortController | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const eligible = () =>
        !disposed &&
        cache.getAdmission() === admission &&
        deniedAdmission.current !== admission &&
        focusManager.isFocused() &&
        onlineManager.isOnline();
      const stop = () => {
        clearTimeout(timer);
        controller?.abort();
      };
      const schedule = () => {
        stop();
        if (!eligible()) return;
        const owner = new AbortController();
        controller = owner;
        timer = setTimeout(() => {
          const tasks: Array<() => Promise<unknown>> = [];
          const enqueue = (resource: CacheResource<unknown>) => {
            tasks.push(() =>
              cache.prefetch(resource, { signal: owner.signal }),
            );
          };
          if (activeTab !== "favorites" && activeTab !== "downloads")
            enqueue(
              podcastFavoritesResource(
                () =>
                  loadOnlinePodcastPreview(() =>
                    podcastApi.getFavorites(200, 0),
                  ),
                { locale, limit: 200, offset: 0 },
              ),
            );
          if (activeTab !== "playlists" && !playlistPickerOpen)
            tasks.push(() => prewarmPlaylists(owner.signal));
          if (activeTab !== "library")
            enqueue(podcastRecentResource(authFetch, locale));
          if (activeTab !== "search") {
            enqueue(
              podcastCategoriesResource(
                () =>
                  loadOnlinePodcastPreview(() => podcastApi.getCategories()),
                locale,
              ),
            );
            enqueue(
              podcastTrendingResource(
                () =>
                  loadOnlinePodcastPreview(() => podcastApi.getTrending(100)),
                { locale, limit: 100 },
              ),
            );
          }
          void (async () => {
            for (const task of tasks) {
              if (!eligible() || owner.signal.aborted) return;
              try {
                await task();
              } catch {
                // Best effort; a later focus/reconnect can try again. Denials
                // remain latched and user-facing reads own recovery feedback.
                return;
              }
            }
          })();
        }, PREWARM_IDLE_MS);
      };
      const unsubscribe = cache.subscribe((event) => {
        if (event.kind === "scope") {
          stop();
          return;
        }
        if (event.scope !== admission.scope) return;
        if (
          event.domains &&
          !event.domains.some(
            (domain) =>
              domain === "podcast-catalog" || domain === "user-state-preview",
          )
        )
          return;
        if (event.kind === "denied") deniedAdmission.current = admission;
        if (event.mode === "refresh") schedule();
        else stop();
      });
      const offFocus = focusManager.subscribe(schedule);
      const offOnline = onlineManager.subscribe(schedule);
      schedule();
      return () => {
        disposed = true;
        stop();
        unsubscribe();
        offFocus();
        offOnline();
      };
    }, [
      activeTab,
      admission,
      cache,
      enabled,
      locale,
      playlistPickerOpen,
      prewarmPlaylists,
    ]),
  );
}
