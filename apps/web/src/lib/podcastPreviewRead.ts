import { authService, AuthRuntimeChangedError } from "@noquitlingo/api";
import type { CacheDomain } from "@noquitlingo/shared/client-cache";
import { clientReadQueryMeta } from "@noquitlingo/shared/client-cache/react-query";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "./webClientCache";

/** Short-lived list/discovery display only. No persistent payloads or playback
 * authority; the existing cache lifecycle retires snapshots on mutations/scope. */
export async function readPodcastPreview<T>(
  key: readonly unknown[],
  domain: CacheDomain,
  load: (signal: AbortSignal) => Promise<T>,
  freshMs = 30_000,
): Promise<T> {
  const cache = getWebClientCache();
  const admission = cache.getAdmission();
  const isCurrentRuntime = authService.captureRuntimeGuard();
  const assertCurrent = () => {
    if (cache.getAdmission() !== admission || !isCurrentRuntime())
      throw new AuthRuntimeChangedError();
  };
  const data = admission.scope
    ? await getWebClientReadQueryClient().fetchQuery({
        queryKey: [
          "web-podcast-preview",
          admission.scope,
          admission.epoch,
          ...key,
        ],
        meta: clientReadQueryMeta(admission.scope, domain),
        staleTime: freshMs,
        gcTime: Math.max(freshMs, 30 * 60_000),
        queryFn: async ({ signal }) => {
          assertCurrent();
          const result = await load(signal);
          assertCurrent();
          return result;
        },
      })
    : await load(new AbortController().signal);
  assertCurrent();
  return data;
}
