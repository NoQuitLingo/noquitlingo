export type PodcastClipCoverage = 0 | 1 | 2 | 3;
export type PodcastClipCoverageKey = "essential" | "balanced" | "deep" | "all";

export const PODCAST_CLIP_COVERAGE_STEPS = [
  { key: "essential", ratio: 0.28 },
  { key: "balanced", ratio: 0.53 },
  { key: "deep", ratio: 0.78 },
  { key: "all", ratio: 1 },
] as const satisfies ReadonlyArray<{
  key: PodcastClipCoverageKey;
  ratio: number;
}>;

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
  coverageKey: PodcastClipCoverageKey;
  clipCount: number;
  estimatedMinutes: number;
  manualClipCount: number;
}

export function getPodcastClipPlanSnapshot({
  totalCandidates,
  manualClipCount,
  coverage,
  candidates,
}: {
  totalCandidates: number;
  manualClipCount: number;
  coverage: PodcastClipCoverage;
  candidates?: ReadonlyArray<{ minimum_coverage?: number | null }>;
}): PodcastClipPlanSnapshot {
  const safeTotal = Math.max(0, Math.floor(totalCandidates));
  const safeManualClipCount = Math.min(
    safeTotal,
    Math.max(0, Math.floor(manualClipCount)),
  );
  const step = PODCAST_CLIP_COVERAGE_STEPS[coverage];
  const proportionalCount =
    safeTotal === 0 ? 0 : Math.max(1, Math.round(safeTotal * step.ratio));
  const clipCount =
    candidates &&
    candidates.every((candidate) => candidate.minimum_coverage != null)
      ? candidates.filter(
          (candidate) => (candidate.minimum_coverage ?? 0) <= coverage,
        ).length
      : Math.min(safeTotal, Math.max(safeManualClipCount, proportionalCount));

  return {
    coverage,
    coverageKey: step.key,
    clipCount,
    estimatedMinutes:
      clipCount === 0 ? 0 : Math.max(1, Math.round(clipCount * 0.6)),
    manualClipCount: safeManualClipCount,
  };
}
