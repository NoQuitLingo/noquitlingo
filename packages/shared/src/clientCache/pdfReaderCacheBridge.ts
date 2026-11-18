import {
  isPdfReaderSessionAdmitted,
  type PdfReaderSession,
} from "../utils/pdfReaderSession";
import { createCacheKey, utf8ByteLength } from "./identity";
import { hasRevisionRetention, validContentRetention } from "./localRetention";
import { CLIENT_CACHE_LIMITS, CLIENT_CACHE_SCHEMA } from "./policies";
import { pdfManifestResource, type PdfManifest } from "./resources/pdfManifest";
import type {
  CacheDenialReason,
  CacheEntry,
  CacheInvalidation,
  CacheStorageSnapshot,
  ClientCacheStorage,
} from "./types";

export const PDF_CACHE_BRIDGE_DEADLINE_MS = 1_500;
export const PDF_CACHE_BRIDGE_MAX_PENDING = 4;
export const PDF_CACHE_BRIDGE_MAX_MESSAGE_CHARS =
  2 * CLIENT_CACHE_LIMITS.domains["visual-content"].maxEntryBytes + 32_768;

export type PdfCacheHostMessage =
  | { type: "PDF_CACHE_RESULT"; requestId: number; ok: true; result: unknown }
  | { type: "PDF_CACHE_RESULT"; requestId: number; ok: false }
  | { type: "PDF_CACHE_INVALIDATED"; change: CacheInvalidation };

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid PDF cache request");
  return value as Record<string, unknown>;
};
const generation = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error("Invalid PDF cache generation");
  return value;
};
const validator = (value: unknown, max: number): string | undefined => {
  if (value == null) return undefined;
  if (typeof value !== "string" || value.length > max || /[\r\n\0]/.test(value))
    throw new Error("Invalid PDF cache validator");
  return value || undefined;
};

/** Only the current document's fixed manifest projection crosses this seam.
 * The host still checks the actual WebView URL and unwraps the session envelope.
 * No SQL, filesystem paths, arbitrary resource keys, or caller budgets. */
export function createPdfReaderCacheHost(options: {
  session: PdfReaderSession;
  isCurrent: () => boolean;
  canRestore: () => boolean;
  getStorage: () => Promise<ClientCacheStorage>;
  invalidate: (
    reason?: CacheDenialReason,
    mode?: CacheInvalidation["mode"],
  ) => Promise<boolean>;
  postMessage: (message: PdfCacheHostMessage) => void;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const policy = CLIENT_CACHE_LIMITS.domains["visual-content"];
  let alive = true;
  let pending = 0;
  let lastRequestId = 0;
  const current = () =>
    alive &&
    options.isCurrent() &&
    isPdfReaderSessionAdmitted(options.session, now());
  const resourceForLocale = (locale: string) =>
    pdfManifestResource(
      async () => {
        throw new Error("The cache bridge does not fetch content");
      },
      options.session.sourceId,
      locale,
    );
  const resourceForKey = (key: unknown) => {
    if (typeof key !== "string" || key.length > 4096) throw new Error();
    const parts: unknown = JSON.parse(key);
    if (!Array.isArray(parts) || parts.length !== 4) throw new Error();
    if (Object.keys(object(parts[3])).length) throw new Error();
    const resource = resourceForLocale("en-US");
    if (createCacheKey(resource) !== key) throw new Error();
    return resource;
  };
  const validPayload = (entry: CacheEntry) => {
    const resource = resourceForKey(entry.key);
    if (
      entry.scope !== options.session.scope ||
      entry.schema !== CLIENT_CACHE_SCHEMA ||
      entry.domain !== resource.domain ||
      entry.representation !== resource.representation ||
      (entry.needsRevalidation !== undefined &&
        typeof entry.needsRevalidation !== "boolean") ||
      typeof entry.payload !== "string" ||
      entry.payload.length > policy.maxEntryBytes ||
      utf8ByteLength(entry.payload) > policy.maxEntryBytes ||
      !resource.validate(JSON.parse(entry.payload))
    )
      throw new Error();
    if (entry.retention !== undefined) {
      const value = JSON.parse(entry.payload) as PdfManifest;
      if (
        !validContentRetention(entry.retention) ||
        entry.retention.key !==
          `visual-manifest/${encodeURIComponent(options.session.sourceId)}/v1` ||
        entry.retention.revision !== value.metadata.document_revision ||
        entry.retention.etag !== entry.etag
      )
        throw new Error();
    }
  };
  const run = async (request: Record<string, unknown>, deadline: number) => {
    const ensureCurrent = () => {
      if (!current() || now() >= deadline) throw new Error();
    };
    ensureCurrent();
    if (request.operation === "invalidate") {
      const reason = request.reason;
      if (
        reason !== undefined &&
        reason !== "unauthorized" &&
        reason !== "forbidden" &&
        reason !== "not-found" &&
        reason !== "revision-changed"
      )
        throw new Error();
      const mode =
        request.mode === "refresh"
          ? "refresh"
          : request.mode === "repair"
            ? "repair"
            : undefined;
      if (request.mode !== undefined && mode === undefined) throw new Error();
      if (
        !(await options.invalidate(
          reason as CacheDenialReason | undefined,
          reason ? undefined : mode,
        ))
      )
        throw new Error();
      return null;
    }
    if (request.operation !== "read" && request.operation !== "commit")
      throw new Error();
    if (!options.canRestore()) throw new Error();
    // Validate untrusted input before loading any native dependency.
    const entry =
      request.operation === "commit"
        ? (object(request.entry) as unknown as CacheEntry)
        : null;
    const key = entry?.key ?? request.key;
    resourceForKey(key);
    if (entry) validPayload(entry);
    const expected = entry ? generation(request.generation) : 0;
    if (
      entry &&
      (!Number.isSafeInteger(entry.validatedAt) ||
        !Number.isSafeInteger(entry.retainUntil) ||
        entry.retainUntil < entry.validatedAt)
    )
      throw new Error();
    const storage = await options.getStorage();
    ensureCurrent();
    if (!options.canRestore()) throw new Error();
    if (!entry) {
      const snapshot = await storage.read(
        options.session.scope,
        key as string,
        now(),
      );
      ensureCurrent();
      if (!options.canRestore()) throw new Error();
      if (snapshot.entry) {
        try {
          validPayload(snapshot.entry);
        } catch {
          return { generation: snapshot.generation, entry: null };
        }
      }
      return snapshot;
    }
    const timestamp = now();
    const projected: CacheEntry = {
      schema: CLIENT_CACHE_SCHEMA,
      scope: options.session.scope,
      key: entry.key,
      domain: "visual-content",
      representation: "pdf-manifest-v1",
      payload: entry.payload,
      bytes: utf8ByteLength(entry.payload),
      validatedAt: timestamp,
      ...(entry.needsRevalidation === true ? { needsRevalidation: true } : {}),
      accessedAt: timestamp,
      // A no-store response must still remove a previously retained row.
      retainUntil: hasRevisionRetention(entry)
        ? timestamp
        : timestamp +
          Math.min(policy.retainMs, entry.retainUntil - entry.validatedAt),
      ...(entry.retention ? { retention: entry.retention } : {}),
      etag: validator(entry.etag, 2048),
      lastModified: validator(entry.lastModified, 128),
    };
    return storage.commit(projected, expected, CLIENT_CACHE_LIMITS, timestamp);
  };
  return {
    /** Native-only cache restoration for a loading preview. Reuses this host's
     * admission, projection and database; never starts bundle HTTP or renews age. */
    async restoreManifest(locale: string): Promise<PdfManifest | null> {
      if (!current() || pending >= PDF_CACHE_BRIDGE_MAX_PENDING) return null;
      pending++;
      try {
        const snapshot = (await run(
          { operation: "read", key: createCacheKey(resourceForLocale(locale)) },
          now() + PDF_CACHE_BRIDGE_DEADLINE_MS,
        )) as CacheStorageSnapshot;
        const entry = snapshot.entry;
        const timestamp = now();
        if (
          !current() ||
          !options.canRestore() ||
          !entry ||
          !Number.isSafeInteger(entry.validatedAt) ||
          entry.validatedAt < 0 ||
          entry.validatedAt > timestamp ||
          (!hasRevisionRetention(entry) &&
            timestamp - entry.validatedAt >= policy.displayMs) ||
          !Number.isSafeInteger(entry.retainUntil) ||
          (!hasRevisionRetention(entry) && entry.retainUntil <= timestamp)
        )
          return null;
        return JSON.parse(entry.payload) as PdfManifest;
      } catch {
        return null;
      } finally {
        pending--;
      }
    },
    handle(message: unknown): boolean {
      if (!message || typeof message !== "object") return false;
      const request = message as Record<string, unknown>;
      if (request.type !== "PDF_CACHE_REQUEST") return false;
      const id = request.requestId;
      if (
        !current() ||
        typeof id !== "number" ||
        !Number.isSafeInteger(id) ||
        id <= lastRequestId
      )
        return true;
      lastRequestId = id;
      const reply = (message: PdfCacheHostMessage) => {
        if (current()) {
          try {
            options.postMessage(message);
          } catch {
            /* Native transport failure does not become an unhandled rejection. */
          }
        }
      };
      if (
        pending >= PDF_CACHE_BRIDGE_MAX_PENDING ||
        typeof request.expiresAt !== "number" ||
        !Number.isSafeInteger(request.expiresAt) ||
        request.expiresAt <= now() ||
        request.expiresAt > now() + PDF_CACHE_BRIDGE_DEADLINE_MS + 100
      ) {
        reply({ type: "PDF_CACHE_RESULT", requestId: id, ok: false });
        return true;
      }
      pending++;
      void run(
        request,
        Math.min(request.expiresAt, now() + PDF_CACHE_BRIDGE_DEADLINE_MS),
      )
        .then(
          (result) =>
            reply({
              type: "PDF_CACHE_RESULT",
              requestId: id,
              ok: true,
              result,
            }),
          () => reply({ type: "PDF_CACHE_RESULT", requestId: id, ok: false }),
        )
        .finally(() => {
          pending--;
        });
      return true;
    },
    dispose() {
      alive = false;
    },
  };
}
