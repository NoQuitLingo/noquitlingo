export type EpisodeProgressFilter = "all" | "unfinished" | "finished";

export interface EpisodeProgressLike {
  id: number;
  position_seconds?: number;
  progress_percent?: number | null;
  is_finished?: boolean;
  duration_seconds?: number;
}

export interface EpisodeLocalProgressState {
  current_position: number;
  is_finished: boolean;
}

interface ResolveEpisodeFinishedStateArgs {
  episode: EpisodeProgressLike;
  isCurrentEpisode: boolean;
  currentTime: number;
  duration: number;
  localState?: EpisodeLocalProgressState;
  finishedEpisodes: Set<number>;
}

interface FilterPodcastEpisodesForPlaybackQueueArgs<
  Episode extends EpisodeProgressLike,
> {
  episodes: readonly Episode[];
  currentEpisodeId?: number | null;
  currentTime: number;
  duration: number;
  localProgress: Record<number, EpisodeLocalProgressState | undefined>;
  finishedEpisodes: Set<number>;
  progressFilter: EpisodeProgressFilter;
}

function normalizeNumber(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}

function percentFromPosition(position: number, duration: number): number {
  const denominator = duration > 0 ? duration : 1;
  return clampPercent((Math.max(0, position) / denominator) * 100);
}

export function resolveEpisodeProgressSnapshot({
  episode,
  isCurrentEpisode,
  currentTime,
  duration,
  localState,
  finishedEpisodes,
}: ResolveEpisodeFinishedStateArgs): {
  position: number;
  progressPercent: number;
  isFinished: boolean;
} {
  const episodeDuration =
    isCurrentEpisode && duration > 0 ? duration : episode.duration_seconds || 0;

  let position = normalizeNumber(episode.position_seconds) ?? 0;
  let isFinished =
    finishedEpisodes.has(episode.id) || Boolean(episode.is_finished);

  if (isCurrentEpisode) {
    position = currentTime;
    isFinished = isFinished || (duration > 0 && currentTime >= duration - 3);
  } else if (localState) {
    position = localState.current_position;
    isFinished = localState.is_finished || isFinished;
  }

  const computedProgressPercent = percentFromPosition(
    position,
    episodeDuration,
  );
  const serverProgressPercent = normalizeNumber(episode.progress_percent);
  let progressPercent =
    serverProgressPercent === null
      ? computedProgressPercent
      : clampPercent(serverProgressPercent);

  return {
    position,
    progressPercent,
    isFinished,
  };
}

export function resolveEpisodeFinishedState(
  args: ResolveEpisodeFinishedStateArgs,
): boolean {
  return resolveEpisodeProgressSnapshot(args).isFinished;
}

export function matchesEpisodeProgressFilter(
  filter: EpisodeProgressFilter,
  isFinished: boolean,
): boolean {
  if (filter === "finished") {
    return isFinished;
  }
  if (filter === "unfinished") {
    return !isFinished;
  }
  return true;
}

export function filterPodcastEpisodesForPlaybackQueue<
  Episode extends EpisodeProgressLike,
>({
  episodes,
  currentEpisodeId,
  currentTime,
  duration,
  localProgress,
  finishedEpisodes,
  progressFilter,
}: FilterPodcastEpisodesForPlaybackQueueArgs<Episode>): Episode[] {
  return episodes.filter((episode) => {
    const isFinished = resolveEpisodeProgressSnapshot({
      episode,
      isCurrentEpisode: currentEpisodeId === episode.id,
      currentTime,
      duration,
      localState: localProgress[episode.id],
      finishedEpisodes,
    }).isFinished;

    return matchesEpisodeProgressFilter(progressFilter, isFinished);
  });
}
