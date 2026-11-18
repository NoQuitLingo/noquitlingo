import { CLIENT_CACHE_MAX_PAGES } from "./policies";
import type { CacheEntry } from "./types";

/** Validated in storage too: renderer inputs cannot bypass the page budget. */
export function isCachePageMetadataValid(entry: CacheEntry): boolean {
  if (entry.pageFamily == null)
    return entry.pageIndex == null && entry.pageRevision == null;
  return (
    typeof entry.pageFamily === "string" &&
    entry.pageFamily.length > 0 &&
    entry.pageFamily.length <= 4096 &&
    Number.isSafeInteger(entry.pageIndex) &&
    entry.pageIndex! >= 0 &&
    entry.pageIndex! < CLIENT_CACHE_MAX_PAGES &&
    (entry.pageIndex === 0
      ? entry.key === entry.pageFamily &&
        (entry.pageRevision == null ||
          (Number.isSafeInteger(entry.pageRevision) && entry.pageRevision > 0))
      : Number.isSafeInteger(entry.pageRevision) && entry.pageRevision! > 0)
  );
}

export function isCachePageCurrent(
  entry: CacheEntry,
  head: CacheEntry | null | undefined,
  now: number,
): boolean {
  if (entry.pageFamily == null || entry.pageIndex === 0) return true;
  return Boolean(
    head &&
    head.scope === entry.scope &&
    head.key === entry.pageFamily &&
    head.pageFamily === head.key &&
    head.domain === entry.domain &&
    head.representation === entry.representation &&
    head.pageIndex === 0 &&
    head.pageRevision === entry.pageRevision &&
    head.retainUntil > now,
  );
}

export function reserveCachePageRevision(counter: number): number {
  if (!Number.isSafeInteger(counter + 1))
    throw new Error("Cache revision exhausted");
  return counter + 1;
}

/** Called inside the same short transaction as head/tail writes and eviction.
 * A per-scope monotonic counter survives eviction/deletion; recreating a first
 * page can never reuse a revision carried by a delayed old page response.
 */
export function planCachePageWrite(
  entry: CacheEntry,
  head: CacheEntry | null | undefined,
  counter: number,
  now: number,
  previous?: CacheEntry | null,
): {
  entry: CacheEntry;
  counter: number;
  replaceTail: boolean;
  discardFamily?: boolean;
} | null {
  if (entry.pageFamily == null) return { entry, counter, replaceTail: false };
  if (entry.pageIndex !== 0) {
    if (!isCachePageCurrent(entry, head, now)) return null;
    // A changed middle page can reorder later offsets without changing the head.
    // Drop this finite family, including its head fence, in the same transaction.
    // The current response remains usable online; its successors cannot restore
    // old disk pages. A later head read establishes a new monotonic revision.
    return {
      entry,
      counter,
      replaceTail: false,
      discardFamily: Boolean(
        previous &&
        previous.pageRevision === entry.pageRevision &&
        previous.payload !== entry.payload,
      ),
    };
  }
  const unchanged =
    head?.pageIndex === 0 &&
    head.pageRevision != null &&
    head.retainUntil > now &&
    head.payload === entry.payload &&
    head.representation === entry.representation;
  if (entry.pageRevision != null) {
    // A read reserved this revision before fetching. An older head publication
    // cannot overwrite a newer head or attach its delayed tail to that head.
    if (
      entry.pageRevision > counter ||
      (head?.pageRevision != null && entry.pageRevision < head.pageRevision) ||
      (entry.pageRevision === head?.pageRevision && !unchanged)
    )
      return null;
    return {
      entry,
      counter,
      replaceTail: entry.pageRevision !== head?.pageRevision,
    };
  }
  if (unchanged)
    return {
      entry: { ...entry, pageRevision: head.pageRevision },
      counter,
      replaceTail: false,
    };
  const revision = reserveCachePageRevision(counter);
  return {
    entry: { ...entry, pageRevision: revision },
    counter: revision,
    replaceTail: true,
  };
}
