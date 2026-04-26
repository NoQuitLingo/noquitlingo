export type EpisodeProgressFilter = "all" | "unfinished" | "finished";

export interface EpisodeProgressLike {
  id: number;
  current_position?: number;
  resume_position_seconds?: number;
  furthest_position_seconds?: number;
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

function normalizeNumber(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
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

  const resumePosition =
    normalizeNumber(episode.resume_position_seconds) ??
    normalizeNumber(episode.current_position) ??
    0;
  let position = resumePosition;
  let furthestPosition = Math.max(
    normalizeNumber(episode.furthest_position_seconds) ?? resumePosition,
    resumePosition,
  );
  let isFinished =
    finishedEpisodes.has(episode.id) || Boolean(episode.is_finished);

  if (isCurrentEpisode) {
    position = currentTime;
    furthestPosition = Math.max(furthestPosition, currentTime);
    isFinished = isFinished || (duration > 0 && currentTime >= duration - 2);
  } else if (localState) {
    position = localState.current_position;
    furthestPosition = Math.max(furthestPosition, localState.current_position);
    isFinished = localState.is_finished || isFinished;
  }

  const computedProgressPercent = percentFromPosition(
    furthestPosition,
    episodeDuration,
  );
  const serverProgressPercent = normalizeNumber(episode.progress_percent);
  let progressPercent =
    serverProgressPercent === null
      ? computedProgressPercent
      : clampPercent(serverProgressPercent);

  if (episodeDuration > 0) {
    progressPercent = Math.max(progressPercent, computedProgressPercent);
  }

  isFinished = isFinished || (furthestPosition > 0 && progressPercent >= 99);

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
