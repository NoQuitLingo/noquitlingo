import { useEffect } from "react";
import { authService } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { useCacheAdmission } from "@lumoralingo/shared";
import {
  CacheReadError,
  readingCoreResource,
} from "@lumoralingo/shared/client-cache";
import { authFetch } from "../../api/auth";
import { getWebClientCache } from "../../lib/webClientCache";

/** Content only: never open another reader, fetch learning state, or advance progress. */
export function ReadingNextChapterPrefetch({ sourceId }: { sourceId: string }) {
  const cache = getWebClientCache();
  const admission = useCacheAdmission(cache);
  const { locale } = useI18n();
  useEffect(() => {
    if (!admission.scope) return;
    const runtimeCurrent = authService.captureRuntimeGuard();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let retired = false;
    let complete = false;
    const current = () =>
      !retired && runtimeCurrent() && cache.getAdmission() === admission;
    const stop = () => {
      clearTimeout(timer);
      controller?.abort();
      controller = undefined;
    };
    const schedule = () => {
      stop();
      if (
        !current() ||
        complete ||
        document.visibilityState !== "visible" ||
        navigator.onLine === false
      )
        return;
      timer = setTimeout(() => {
        if (!current()) return;
        controller = new AbortController();
        const resource = readingCoreResource(
          async (path, init) => {
            if (!current()) throw new CacheReadError("obsolete");
            const response = await authFetch(path, init);
            if (!current()) throw new CacheReadError("obsolete");
            return response;
          },
          { sourceId, locale, includeSentences: false },
        );
        void cache
          .read(resource, { signal: controller.signal })
          .then(() => {
            complete = true;
          })
          .catch(() => {
            // Speculation is optional. Entry retains normal access/error handling.
          });
      }, 750);
    };
    const unsubscribe = cache.subscribe((change) => {
      if (
        change.kind === "scope" ||
        (change.scope === admission.scope &&
          change.mode !== "refresh" &&
          (!change.domains || change.domains.includes("reading-core")))
      ) {
        retired = true;
        stop();
      }
    });
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      retired = true;
      stop();
      unsubscribe();
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [admission, cache, locale, sourceId]);
  return null;
}
