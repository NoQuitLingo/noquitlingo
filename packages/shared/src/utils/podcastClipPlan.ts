export type PodcastClipCoverage = 0 | 1 | 2 | 3;

export const PODCAST_CLIP_COVERAGE_STEPS = [
  { label: "Essential", ratio: 0.28 },
  { label: "Balanced", ratio: 0.53 },
  { label: "Deep", ratio: 0.78 },
  { label: "All", ratio: 1 },
] as const;

export function getPodcastClipPlanScopeKey(
  episodeId: string | number | null | undefined,
): string | null {
  const numericEpisodeId = Number(episodeId);
  if (!Number.isSafeInteger(numericEpisodeId) || numericEpisodeId <= 0) {
    return null;
  }
  return `podcast-episode:${numericEpisodeId}`;
}

export interface PodcastClipPlanSnapshot {
  coverage: PodcastClipCoverage;
  coverageLabel: string;
  clipCount: number;
  estimatedMinutes: number;
  manualClipCount: number;
}

export function getPodcastClipPlanSnapshot({
  totalCandidates,
  manualClipCount,
  coverage,
}: {
  totalCandidates: number;
  manualClipCount: number;
  coverage: PodcastClipCoverage;
}): PodcastClipPlanSnapshot {
  const safeTotal = Math.max(0, Math.floor(totalCandidates));
  const safeManualClipCount = Math.min(
    safeTotal,
    Math.max(0, Math.floor(manualClipCount)),
  );
  const step = PODCAST_CLIP_COVERAGE_STEPS[coverage];
  const proportionalCount =
    safeTotal === 0 ? 0 : Math.max(1, Math.round(safeTotal * step.ratio));
  const clipCount = Math.min(
    safeTotal,
    Math.max(safeManualClipCount, proportionalCount),
  );

  return {
    coverage,
    coverageLabel: step.label,
    clipCount,
    estimatedMinutes:
      clipCount === 0 ? 0 : Math.max(1, Math.round(clipCount * 0.6)),
    manualClipCount: safeManualClipCount,
  };
}
