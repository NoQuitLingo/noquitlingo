export type EpisodeProgressFilter = "all" | "unfinished" | "finished";

export interface EpisodeProgressLike {
  id: number;
  current_position?: number;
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
    isCurrentEpisode && duration > 0 ? duration : episode.duration_seconds || 1;

  let position = episode.current_position ?? 0;
  let isFinished =
    finishedEpisodes.has(episode.id) || Boolean(episode.is_finished);

  if (isCurrentEpisode) {
    position = currentTime;
    isFinished = isFinished || (duration > 0 && currentTime >= duration - 2);
  } else if (localState) {
    position = localState.current_position;
    isFinished = localState.is_finished || isFinished;
  }

  const progressPercent = Math.min(
    100,
    Math.round((position / episodeDuration) * 100),
  );

  isFinished = isFinished || (position > 0 && progressPercent >= 99);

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
