export interface ReplayTask {
  sentenceIndex: number;
  startTime: number;
  endTime: number;
  remainingLoops: number;
}

interface CreateReplayTaskParams {
  sentenceIndex: number;
  startTime: number;
  endTime: number;
  loops: number;
}

interface TickReplayTaskParams {
  task: ReplayTask | null;
  currentTime: number;
  nowMs: number;
  guardUntilMs: number;
}

interface TickReplayTaskResult {
  task: ReplayTask | null;
  seekTo: number | null;
  guardUntilMs: number;
}

const MIN_END_DELTA_SECONDS = 0.05;
const LOOP_EDGE_EPSILON_SECONDS = 0.1;
const LOOP_GUARD_MS = 150;

export const clampReplayCount = (value: number): number => {
  const normalized = Number.isFinite(value) ? Math.floor(value) : 2;
  return Math.max(0, Math.min(5, normalized));
};

export const createReplayTask = ({
  sentenceIndex,
  startTime,
  endTime,
  loops,
}: CreateReplayTaskParams): ReplayTask | null => {
  const normalizedLoops = clampReplayCount(loops);
  if (normalizedLoops <= 0) return null;

  const safeStart = Math.max(0, Number(startTime) || 0);
  const rawEnd = Number(endTime) || safeStart;
  const safeEnd =
    rawEnd > safeStart ? rawEnd : safeStart + MIN_END_DELTA_SECONDS;

  return {
    sentenceIndex,
    startTime: safeStart,
    endTime: safeEnd,
    remainingLoops: normalizedLoops,
  };
};

export const tickReplayTask = ({
  task,
  currentTime,
  nowMs,
  guardUntilMs,
}: TickReplayTaskParams): TickReplayTaskResult => {
  if (!task) {
    return { task: null, seekTo: null, guardUntilMs };
  }

  if (nowMs < guardUntilMs) {
    return { task, seekTo: null, guardUntilMs };
  }

  if (currentTime < task.endTime - LOOP_EDGE_EPSILON_SECONDS) {
    return { task, seekTo: null, guardUntilMs };
  }

  if (task.remainingLoops > 1) {
    return {
      task: {
        ...task,
        remainingLoops: task.remainingLoops - 1,
      },
      seekTo: task.startTime,
      guardUntilMs: nowMs + LOOP_GUARD_MS,
    };
  }

  return {
    task: null,
    seekTo: null,
    guardUntilMs: nowMs + LOOP_GUARD_MS,
  };
};

export const isOutsideReplayWindow = (
  task: ReplayTask,
  currentTime: number,
): boolean => {
  const startBound = task.startTime - 0.35;
  const endBound = task.endTime + 0.35;
  return currentTime < startBound || currentTime > endBound;
};
