import { isReadingTargetId } from "@lumoralingo/api";
import type { LocalReadContext } from "../contracts";
import { projectedRecord, readRecord, readRecords } from "../records";

export interface ReviewAcknowledgement {
  key: string;
  transition: number;
  operation: string;
}
const acknowledgementId = (key: string) => `review:accepted:${key}`;

/** Separate from the mutable preparation, so a fresh cycle cannot erase history
 * needed to interpret an older browse snapshot. Never grants answer authority. */
export async function acceptedReviewRecord(
  context: LocalReadContext,
  key: string,
  transition: unknown,
  operation: string,
) {
  if (
    typeof transition !== "number" ||
    !Number.isSafeInteger(transition) ||
    transition < 1
  )
    return null;
  const old = (
    await readRecord(context, "review-items", acknowledgementId(key))
  )?.value as unknown as ReviewAcknowledgement | undefined;
  if (old && old.transition >= transition) return null;
  return projectedRecord(
    "review-items",
    acknowledgementId(key),
    { key, transition, operation },
    { parent: "review:accepted" },
  );
}
export async function readReviewAcknowledgements(
  context: LocalReadContext,
  keys: readonly string[],
) {
  const rows = await readRecords(
    context,
    "review-items",
    keys.map(acknowledgementId),
  );
  return new Map(
    rows.map((row) => {
      const value = row.value as unknown as ReviewAcknowledgement;
      return [value.key, value] as const;
    }),
  );
}

/** Only locally prepared/answered owners are probed, never the remote catalogue.
 * Walk the existing local collection in bounded pages, including legacy rows. */
export async function reviewCountCandidates(
  context: LocalReadContext,
  category: "reading" | "podcast",
) {
  const keys = new Set<string>();
  let after;
  do {
    const page = await context.query({
      collection: "review-items",
      after,
      limit: 100,
    });
    for (const record of page.records) {
      const row = record.value as Record<string, unknown>;
      if (!row || typeof row !== "object" || Array.isArray(row)) continue;
      let key: string | undefined;
      if (record.parent === "review:accepted" && typeof row.key === "string")
        key = row.key;
      else if (record.id.startsWith("clip:answer:"))
        key = `podcast_clip:${record.id.slice(12)}`;
      else if (row.snapshot && typeof row.snapshot === "object") {
        const snapshot = row.snapshot as { domain?: string; target?: string };
        if (snapshot.domain === "reading-target")
          key = `reading_target:${snapshot.target}`;
      }
      if (
        key &&
        (/^podcast_clip:[1-9]\d*$/.test(key) ||
          (key.startsWith("reading_target:") &&
            isReadingTargetId(key.slice(15)))) &&
        (category === "podcast") === key.startsWith("podcast_clip:")
      )
        keys.add(key);
    }
    after = page.next ?? undefined;
  } while (after);
  return [...keys].sort();
}
