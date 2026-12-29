import { runWithRequestDeadline } from "@noquitlingo/api";
import { CacheReadError, cacheReadErrorForStatus } from "../errors";
import type { CacheValidators } from "../types";
import { readContentRetention } from "../localRetention";
import {
  MEDIA_CACHE_LIMITS,
  type CachedImageMime,
  type MediaCacheLimits,
} from "./types";
import { sniffCachedImage } from "./validation";
import {
  createImageReadSession,
  type CoverDeliveryTransport,
  type ImageReadSession,
  type ImageRequestInit,
} from "./coverDelivery";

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
  request(init: ImageRequestInit): Promise<Response>;
  signal: AbortSignal;
  validators: CacheValidators;
  limits?: MediaCacheLimits;
  delivery?: CoverDeliveryTransport;
  imageSession?: ImageReadSession;
  content?: { key: string; sha256(bytes: Uint8Array): Promise<string> };
}): Promise<ConditionalImage> {
  let limits = options.limits ?? MEDIA_CACHE_LIMITS;
  const imageSession = options.imageSession ?? createImageReadSession();
  try {
    return await runWithRequestDeadline(
      (signal) =>
        imageSession.track(async (): Promise<ConditionalImage> => {
          const headers: Record<string, string> = {
            Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif",
          };
          if (options.validators.etag)
            headers["If-None-Match"] = options.validators.etag;
          else if (options.validators.lastModified)
            headers["If-Modified-Since"] = options.validators.lastModified;
          const response = await imageSession.request(
            options.delivery,
            options.request,
            {
              signal,
              headers,
              cache: "no-store",
            },
          );
          if (signal.aborted) {
            if (imageSession.managed)
              await response.body?.cancel().catch(() => undefined);
            throw new CacheReadError("obsolete");
          }
          const profile = imageSession.managedProfile;
          if (profile)
            limits = {
              ...limits,
              maxEntryBytes: Math.min(limits.maxEntryBytes, profile.maxBytes),
            };
          // A managed image needs an explicit, validated storage grant.
          // HTTP revalidation policy alone never authorizes a reusable file.
          const cacheable = imageSession.managed
            ? !!imageSession.retention
            : !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(
                response.headers.get("Cache-Control") ?? "",
              );
          const retention =
            imageSession.retention ??
            (options.content &&
            (response.status === 200 || response.status === 304)
              ? readContentRetention(response.headers, {
                  key: options.content.key,
                })
              : undefined);
          if (
            options.content &&
            retention &&
            retention.etag !== `"${retention.revision}"`
          )
            throw new CacheReadError("invalid-response");
          if (
            response.status === 304 &&
            retention &&
            options.validators.retention &&
            (retention.key !== options.validators.retention.key ||
              retention.revision !== options.validators.retention.revision ||
              retention.etag !== options.validators.retention.etag)
          ) {
            throw new CacheReadError("invalid-response");
          }
          const validators = {
            ...(retention ? { retention } : {}),
            ...(response.headers.get("ETag")
              ? { etag: response.headers.get("ETag")! }
              : {}),
            ...(response.headers.get("Last-Modified")
              ? { lastModified: response.headers.get("Last-Modified")! }
              : {}),
          };
          if (response.status === 304 && !imageSession.managed)
            return { status: "not-modified", cacheable, ...validators };
          if (response.status !== 200 && response.status !== 304)
            throw response.ok
              ? new CacheReadError("invalid-response")
              : cacheReadErrorForStatus(response.status);
          const lengthHeader = response.headers.get("Content-Length");
          const length = lengthHeader == null ? null : Number(lengthHeader);
          if (
            length !== null &&
            ((imageSession.managed && !/^[0-9]+$/.test(lengthHeader!)) ||
              !Number.isSafeInteger(length) ||
              length < 12 ||
              length > limits.maxEntryBytes)
          ) {
            const cancelled = response.body?.cancel().catch(() => undefined);
            if (imageSession.managed) await cancelled;
            throw new CacheReadError("invalid-response");
          }
          if (response.status === 304) {
            const declared = response.headers
              .get("Content-Type")
              ?.split(";")[0]
              .trim()
              .toLowerCase();
            if (profile && declared && !profile.mimeTypes.includes(declared))
              throw new CacheReadError("delivery-terminal");
            return { status: "not-modified", cacheable, ...validators };
          }
          const bytes = await readBoundedImageBytes(
            response,
            signal,
            limits.maxEntryBytes,
            imageSession.managed,
          );
          const mime = sniffCachedImage(bytes, limits);
          const declared = response.headers
            .get("Content-Type")
            ?.split(";")[0]
            .trim()
            .toLowerCase();
          if (
            !mime ||
            (profile &&
              (!profile.mimeTypes.includes(mime) ||
                declared !== mime ||
                (length !== null && length !== bytes.byteLength))) ||
            (declared &&
              declared !== mime &&
              declared !== "application/octet-stream" &&
              !(declared === "image/jpg" && mime === "image/jpeg"))
          )
            throw new CacheReadError("invalid-response");
          if (
            options.content &&
            retention &&
            (await options.content.sha256(bytes)) !== retention.revision
          )
            throw new CacheReadError("invalid-response");
          return { status: "modified", cacheable, bytes, mime, ...validators };
        }),
      imageSession.remainingMs(),
      options.signal,
    );
  } catch (error) {
    if (
      options.signal.aborted ||
      (error instanceof Error && error.name === "AbortError")
    )
      throw new CacheReadError("obsolete");
    if (imageSession.managed) {
      if (
        error instanceof CacheReadError &&
        [
          "obsolete",
          "unauthorized",
          "forbidden",
          "not-found",
          "revision-changed",
          "unavailable",
        ].includes(error.code)
      )
        throw error;
      if (
        error instanceof TypeError ||
        (error instanceof Error && error.name === "TimeoutError")
      )
        throw new CacheReadError("unavailable");
      throw new CacheReadError("delivery-terminal");
    }
    if (error instanceof CacheReadError) throw error;
    const status = (error as { status?: unknown } | null)?.status;
    throw typeof status === "number"
      ? cacheReadErrorForStatus(status)
      : new CacheReadError("unavailable");
  }
}

/** Shared transport bound for raster cache reads and transient native originals.
 * Callers validate the transport, length headers, and allowed formats separately. */
export async function readBoundedImageBytes(
  response: Response,
  signal: AbortSignal,
  maxEntryBytes: number,
  managed = false,
) {
  let bytes: Uint8Array;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let cancellation: Promise<void> | undefined;
    const abort = () => {
      cancellation ??= reader.cancel().catch(() => undefined);
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      while (true) {
        const part = await reader.read();
        if (signal.aborted) throw new CacheReadError("obsolete");
        if (part.done) break;
        size += part.value.byteLength;
        if (size > maxEntryBytes) {
          abort();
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
    } catch (error) {
      if (managed) abort();
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
      if (managed) await cancellation;
      reader.releaseLock();
    }
  } else {
    // Legacy native fetch has no streaming body. Do not buffer an unbounded
    // response without a declared length; direct-image fallback remains usable.
    if (!response.headers.has("Content-Length"))
      throw new CacheReadError("unavailable");
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  if (signal.aborted) throw new CacheReadError("obsolete");

  return bytes;
}
