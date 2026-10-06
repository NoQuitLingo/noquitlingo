import { CacheReadError, cacheReadErrorForStatus } from "./errors";
import { runWithRequestDeadline } from "@lumoralingo/api";
import type { CacheFetchResult, CacheValidators } from "./types";
import { readBoundedCacheJson } from "./boundedJson";
import { readContentRetention } from "./localRetention";

/**
 * Explicit conditional HTTP seam for a domain resource, not a GET interceptor.
 * The caller supplies its authenticated request and a persistence-safe projection.
 */
interface ConditionalJsonOptions<T> {
  signal: AbortSignal;
  validators: CacheValidators;
  request: (init: {
    signal: AbortSignal;
    headers: Record<string, string>;
  }) => Promise<Response>;
  project: (json: unknown) => T;
  maxResponseBytes?: number;
  content?: { key: string; revisionOf(data: T): string };
  /** A negotiated resource may bound only its edge response, not server JSON.
   * Runs under the same whole-request deadline and projects exactly once. */
  readJson?: (response: Response, signal: AbortSignal) => Promise<unknown>;
  /** Retain physical request/body ownership after a deadline or parent abort.
   * Chapter delivery opts in; ordinary callers retain their existing wait. */
  drainOnAbort?: boolean;
}

export async function fetchConditionalCacheJson<T>(
  options: ConditionalJsonOptions<T>,
): Promise<CacheFetchResult<T>> {
  let completion: Promise<CacheFetchResult<T>> | undefined;
  try {
    return await runWithRequestDeadline(
      (signal) => {
        completion = readConditionalCacheJson({ ...options, signal });
        return completion;
      },
      15_000,
      options.signal,
    );
  } catch (error) {
    if (options.signal.aborted) throw new CacheReadError("obsolete");
    if (error instanceof CacheReadError) throw error;
    throw new CacheReadError("unavailable");
  } finally {
    // Preserve the mapped race outcome, but never let late headers, a digest,
    // or native cancellation silently outlive the owning resource.fetch slot.
    if (options.drainOnAbort) await completion?.catch(() => undefined);
  }
}

async function readConditionalCacheJson<T>(
  options: ConditionalJsonOptions<T>,
): Promise<CacheFetchResult<T>> {
  const headers: Record<string, string> = {};
  if (options.validators.etag)
    headers["If-None-Match"] = options.validators.etag;
  else if (options.validators.lastModified)
    headers["If-Modified-Since"] = options.validators.lastModified;
  let response: Response;
  try {
    response = await options.request({ signal: options.signal, headers });
  } catch (error) {
    if (options.signal.aborted) throw new CacheReadError("obsolete");
    if (error instanceof CacheReadError) throw error;
    const status = (error as { status?: unknown } | null)?.status;
    throw typeof status === "number"
      ? cacheReadErrorForStatus(status)
      : new CacheReadError("unavailable");
  }
  if (options.signal.aborted) {
    if (options.drainOnAbort)
      await response.body?.cancel().catch(() => undefined);
    throw new CacheReadError("obsolete");
  }
  const cacheable = !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(
    response.headers.get("Cache-Control") ?? "",
  );
  const retention = options.content
    ? readContentRetention(response.headers, {
        key: options.content.key,
        previous:
          response.status === 304 ? options.validators.retention : undefined,
      })
    : undefined;
  const validators: CacheValidators = {
    ...(retention ? { retention } : {}),
    ...(response.headers.get("ETag")
      ? { etag: response.headers.get("ETag")! }
      : {}),
    ...(response.headers.get("Last-Modified")
      ? { lastModified: response.headers.get("Last-Modified")! }
      : {}),
  };
  if (response.status === 304)
    return { status: "not-modified", cacheable, ...validators };
  if (!response.ok) throw cacheReadErrorForStatus(response.status);
  try {
    const data = options.project(
      options.readJson
        ? await options.readJson(response, options.signal)
        : options.maxResponseBytes === undefined
          ? await response.json()
          : await readBoundedCacheJson(
              response,
              options.signal,
              options.maxResponseBytes,
            ),
    );
    if (options.signal.aborted) throw new CacheReadError("obsolete");
    if (retention && options.content?.revisionOf(data) !== retention.revision)
      throw new CacheReadError("invalid-response");
    return { status: "modified", data, cacheable, ...validators };
  } catch (error) {
    if (error instanceof CacheReadError) throw error;
    throw new CacheReadError("invalid-response");
  }
}
