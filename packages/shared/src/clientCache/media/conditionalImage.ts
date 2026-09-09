import { runWithRequestDeadline } from "@lumoralingo/api";
import { CacheReadError, cacheReadErrorForStatus } from "../errors";
import type { CacheValidators } from "../types";
import {
  MEDIA_CACHE_LIMITS,
  type CachedImageMime,
  type MediaCacheLimits,
} from "./types";
import { sniffCachedImage } from "./validation";

export type ConditionalImage = CacheValidators &
  (
    | { status: "not-modified"; cacheable: boolean }
    | {
        status: "modified";
        cacheable: boolean;
        bytes: Uint8Array;
        mime: CachedImageMime;
      }
  );

export async function fetchConditionalImage(options: {
  request(init: {
    signal: AbortSignal;
    headers: Record<string, string>;
    cache: "no-cache";
  }): Promise<Response>;
  signal: AbortSignal;
  validators: CacheValidators;
  limits?: MediaCacheLimits;
}): Promise<ConditionalImage> {
  const limits = options.limits ?? MEDIA_CACHE_LIMITS;
  try {
    return await runWithRequestDeadline(
      async (signal) => {
        const headers: Record<string, string> = {
          Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif",
        };
        if (options.validators.etag)
          headers["If-None-Match"] = options.validators.etag;
        else if (options.validators.lastModified)
          headers["If-Modified-Since"] = options.validators.lastModified;
        const response = await options.request({
          signal,
          headers,
          cache: "no-cache",
        });
        if (signal.aborted) throw new CacheReadError("obsolete");
        const cacheable = !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(
          response.headers.get("Cache-Control") ?? "",
        );
        const validators = {
          ...(response.headers.get("ETag")
            ? { etag: response.headers.get("ETag")! }
            : {}),
          ...(response.headers.get("Last-Modified")
            ? { lastModified: response.headers.get("Last-Modified")! }
            : {}),
        };
        if (response.status === 304)
          return { status: "not-modified", cacheable, ...validators };
        if (response.status !== 200)
          throw response.ok
            ? new CacheReadError("invalid-response")
            : cacheReadErrorForStatus(response.status);
        const lengthHeader = response.headers.get("Content-Length");
        const length = lengthHeader == null ? null : Number(lengthHeader);
        if (
          length !== null &&
          (!Number.isSafeInteger(length) ||
            length < 12 ||
            length > limits.maxEntryBytes)
        ) {
          void response.body?.cancel().catch(() => undefined);
          throw new CacheReadError("invalid-response");
        }
        let bytes: Uint8Array;
        if (response.body?.getReader) {
          const reader = response.body.getReader();
          const chunks: Uint8Array[] = [];
          let size = 0;
          const abort = () => {
            void reader.cancel().catch(() => undefined);
          };
          signal.addEventListener("abort", abort, { once: true });
          try {
            while (true) {
              const part = await reader.read();
              if (signal.aborted) throw new CacheReadError("obsolete");
              if (part.done) break;
              size += part.value.byteLength;
              if (size > limits.maxEntryBytes) {
                void reader.cancel().catch(() => undefined);
                throw new CacheReadError("invalid-response");
              }
              chunks.push(part.value);
            }
            bytes = new Uint8Array(size);
            let offset = 0;
            for (const chunk of chunks) {
              bytes.set(chunk, offset);
              offset += chunk.byteLength;
            }
          } finally {
            signal.removeEventListener("abort", abort);
            reader.releaseLock();
          }
        } else {
          // Legacy native fetch has no streaming body. Do not buffer an unbounded
          // response without a declared length; direct-image fallback remains usable.
          if (length === null) throw new CacheReadError("unavailable");
          bytes = new Uint8Array(await response.arrayBuffer());
        }
        if (signal.aborted) throw new CacheReadError("obsolete");
        const mime = sniffCachedImage(bytes, limits);
        const declared = response.headers
          .get("Content-Type")
          ?.split(";")[0]
          .trim()
          .toLowerCase();
        if (
          !mime ||
          (declared &&
            declared !== mime &&
            declared !== "application/octet-stream" &&
            !(declared === "image/jpg" && mime === "image/jpeg"))
        )
          throw new CacheReadError("invalid-response");
        return { status: "modified", cacheable, bytes, mime, ...validators };
      },
      15_000,
      options.signal,
    );
  } catch (error) {
    if (options.signal.aborted) throw new CacheReadError("obsolete");
    if (error instanceof CacheReadError) throw error;
    const status = (error as { status?: unknown } | null)?.status;
    throw typeof status === "number"
      ? cacheReadErrorForStatus(status)
      : new CacheReadError("unavailable");
  }
}
