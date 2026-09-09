import { runWithRequestDeadline, type components } from "@lumoralingo/api";
import { CacheReadError, cacheReadErrorForStatus } from "../clientCache/errors";
import { loadReadingContent } from "./loadReadingContent";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import type { CacheDenialReason } from "../clientCache/types";

export type SentenceStudyProgress =
  components["schemas"]["StudyProgressResponse"];

export async function readSentenceStudyProgress(
  request: NavigationRequest,
  sourceId: string,
  signal: AbortSignal,
): Promise<SentenceStudyProgress> {
  try {
    return await runWithRequestDeadline(
      async (activeSignal) => {
        const init = {
          signal: activeSignal,
          cache: "no-store" as const,
          headers: {},
        };
        const response = await request(
          `/api/sentence-study/${encodeURIComponent(sourceId)}/progress`,
          init,
        );
        if (!response.ok) throw cacheReadErrorForStatus(response.status);
        const value: unknown = await response.json();
        if (activeSignal.aborted) throw new CacheReadError("obsolete");
        if (!value || typeof value !== "object")
          throw new CacheReadError("invalid-response");
        const raw = value as Record<string, unknown>;
        if (
          raw.source_id !== sourceId ||
          ![
            "studied_count",
            "clear_count",
            "unclear_count",
            "current_index",
          ].every((key) => Number.isSafeInteger(raw[key])) ||
          (raw.current_index as number) < 0 ||
          (raw.studied_count as number) < 0
        )
          throw new CacheReadError("invalid-response");
        return {
          source_id: sourceId,
          studied_count: raw.studied_count as number,
          clear_count: raw.clear_count as number,
          unclear_count: raw.unclear_count as number,
          current_index: raw.current_index as number,
        };
      },
      15_000,
      signal,
    );
  } catch (error) {
    if (signal.aborted) throw new CacheReadError("obsolete");
    if (error instanceof CacheReadError) throw error;
    const status = (error as { status?: unknown } | null)?.status;
    throw typeof status === "number"
      ? cacheReadErrorForStatus(status)
      : new CacheReadError("unavailable");
  }
}

/** The reusable core may be displayed early. Learning counters and the canonical
 * cursor remain live; failed requests are never interpreted as an empty history. */
export async function loadSentenceStudyContent(
  options: Parameters<typeof loadReadingContent>[0],
) {
  const { cache, signal, request } = options;
  const scope = cache.getScope();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (!scope || signal.aborted) throw new CacheReadError("obsolete");
  signal.addEventListener("abort", cancel, { once: true });
  let denial: CacheDenialReason | undefined;
  const unsubscribe = cache.subscribe((change) => {
    if (change.kind === "scope" && change.scope !== scope) cancel();
    if (
      change.kind === "denied" &&
      change.scope === scope &&
      (!change.domains || change.domains.includes("reading-core"))
    ) {
      denial = change.reason;
      cancel();
    }
  });
  const assertCurrent = () => {
    if (denial) throw new CacheReadError(denial);
    if (controller.signal.aborted || cache.getScope() !== scope)
      throw new CacheReadError("obsolete");
  };
  try {
    const content = await loadReadingContent({
      ...options,
      includeSentences: true,
      signal: controller.signal,
    });
    assertCurrent();
    const progress = await readSentenceStudyProgress(
      request,
      content.core.id,
      controller.signal,
    );
    assertCurrent();
    return { ...content, progress };
  } catch (error) {
    if (denial) throw new CacheReadError(denial);
    const status = (error as { status?: unknown } | null)?.status;
    const failure =
      error instanceof CacheReadError
        ? error
        : typeof status === "number"
          ? cacheReadErrorForStatus(status)
          : new CacheReadError("unavailable");
    if (["unauthorized", "forbidden", "not-found"].includes(failure.code)) {
      void cache.invalidateScope(
        scope,
        ["reading-core"],
        failure.code as "unauthorized" | "forbidden" | "not-found",
      );
      throw failure;
    }
    assertCurrent();
    throw failure;
  } finally {
    unsubscribe();
    signal.removeEventListener("abort", cancel);
  }
}

export type SentenceStudyContent = Awaited<
  ReturnType<typeof loadSentenceStudyContent>
>;
export type SentenceStudyReadyContent = Pick<
  SentenceStudyContent,
  "core" | "article" | "progress"
>;
