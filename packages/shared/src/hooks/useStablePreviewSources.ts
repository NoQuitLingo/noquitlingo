import { useState } from "react";
import type { CacheAdmission } from "../clientCache/admission";
import { pickStablePreviewSources } from "../utils/navSourcePreview";

type PreviewSource = { id: string; coverImage?: string | null };

/** A summary contains a sample, not a membership list. Keep the visit's displayed
 * slots across automatic resampling, while updating matching cards' metadata.
 * Rotation, inventory changes and admission retirement still replace the batch.
 * This is presentation state only: never write it back to the cached summary. */
export function useStablePreviewSources<
  K extends string,
  T extends PreviewSource,
>({
  sources,
  counts,
  limit,
  seed,
  admission,
}: {
  sources: Readonly<Record<K, readonly T[]>>;
  counts: Readonly<Record<K, number>>;
  limit: number;
  seed: number;
  admission: CacheAdmission;
}): Record<K, T[]> {
  const [stored, setStored] = useState<{
    sources: typeof sources;
    counts: typeof counts;
    limit: number;
    seed: number;
    admission: CacheAdmission;
    selected: Record<K, T[]>;
  } | null>(null);
  if (
    stored?.sources === sources &&
    stored.counts === counts &&
    stored.limit === limit &&
    stored.seed === seed &&
    stored.admission === admission
  ) {
    return stored.selected;
  }

  const reset =
    !stored ||
    stored.admission !== admission ||
    stored.seed !== seed ||
    stored.limit !== limit;
  const selected = {} as Record<K, T[]>;
  for (const key of Object.keys(sources) as K[]) {
    const size = admission.scope ? Math.min(limit, counts[key]) : 0;
    const sampled = pickStablePreviewSources(sources[key], size, seed);
    if (reset || stored.counts[key] !== counts[key]) {
      selected[key] = sampled;
      continue;
    }
    const latest = new Map(sources[key].map((item) => [item.id, item]));
    const retained = stored.selected[key].map(
      (item) => latest.get(item.id) ?? item,
    );
    const retainedIds = new Set(retained.map((item) => item.id));
    selected[key] = retained
      .concat(sampled.filter((item) => !retainedIds.has(item.id)))
      .slice(0, Math.max(0, Math.floor(size)));
  }
  setStored({ sources, counts, limit, seed, admission, selected });
  return selected;
}
