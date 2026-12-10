const AUTO_RESUME_END_TOLERANCE_SECONDS = 1;
const DEFAULT_SILENT_STALL_TIMEOUT_MS = 4_000;
const DEFAULT_BUFFERING_TIMEOUT_MS = 45_000;
const DEFAULT_STARTUP_TIMEOUT_MS = 18_000;
const PROGRESS_EPSILON_SECONDS = 0.05;

export type PodcastPlaybackRecoveryPhase =
  | "idle"
  | "loading"
  | "playing"
  | "buffering"
  | "recovering"
  | "paused"
  | "failed";

export type PodcastPlaybackRecoveryReason =
  "network-error" | "silent-stall" | "buffer-timeout" | "startup-timeout";

type PodcastPlaybackFailureReason =
  PodcastPlaybackRecoveryReason | "media-error" | "insecure_audio_source";

export type PodcastPlaybackRecoveryEvent =
  | { type: "episode-started"; positionSeconds: number }
  | { type: "play-requested"; positionSeconds: number }
  | { type: "playing"; positionSeconds: number }
  | { type: "progress"; positionSeconds: number }
  | { type: "buffering"; positionSeconds: number }
  | { type: "recovery-source-assigned"; positionSeconds: number }
  | { type: "network-error"; positionSeconds: number }
  | {
      type: "media-error";
      positionSeconds: number;
      reason?: "insecure_audio_source";
    }
  | { type: "paused"; positionSeconds: number }
  | { type: "manual-retry"; positionSeconds: number }
  | { type: "visibility-changed"; hidden: boolean }
  | { type: "ended" }
  | { type: "reset" };

export interface PodcastPlaybackRecoveryRequest {
  automatic: true;
  positionSeconds: number;
  reason: PodcastPlaybackRecoveryReason;
}

export interface PodcastPlaybackRecoverySnapshot {
  phase: PodcastPlaybackRecoveryPhase;
  automaticAttemptsUsed: number;
  failureReason: PodcastPlaybackFailureReason | null;
}

interface PodcastPlaybackRecoveryControllerOptions {
  onRecoveryRequested: (request: PodcastPlaybackRecoveryRequest) => void;
  onSnapshotChanged?: (snapshot: PodcastPlaybackRecoverySnapshot) => void;
  onRecoveryFailed?: (snapshot: PodcastPlaybackRecoverySnapshot) => void;
  maxAutomaticAttempts?: number;
  silentStallTimeoutMs?: number;
  bufferingTimeoutMs?: number;
  startupTimeoutMs?: number;
}

export interface PodcastPlaybackRecoveryController {
  dispatch: (
    event: PodcastPlaybackRecoveryEvent,
  ) => PodcastPlaybackRecoverySnapshot;
  getSnapshot: () => PodcastPlaybackRecoverySnapshot;
  dispose: () => void;
}

export function createPodcastPlaybackRecoveryController({
  onRecoveryRequested,
  onSnapshotChanged,
  onRecoveryFailed,
  maxAutomaticAttempts = 1,
  silentStallTimeoutMs = DEFAULT_SILENT_STALL_TIMEOUT_MS,
  bufferingTimeoutMs = DEFAULT_BUFFERING_TIMEOUT_MS,
  startupTimeoutMs = DEFAULT_STARTUP_TIMEOUT_MS,
}: PodcastPlaybackRecoveryControllerOptions): PodcastPlaybackRecoveryController {
  let snapshot: PodcastPlaybackRecoverySnapshot = {
    phase: "idle",
    automaticAttemptsUsed: 0,
    failureReason: null,
  };
  let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
  let lastProgressPositionSeconds = 0;
  let documentHidden = false;
  let recoveryAttemptActive = false;
  let recoverySourceAssigned = false;

  const normalizePosition = (positionSeconds: number): number =>
    Number.isFinite(positionSeconds) ? Math.max(0, positionSeconds) : 0;

  const clearWatchdog = () => {
    if (watchdogTimer === null) return;
    clearTimeout(watchdogTimer);
    watchdogTimer = null;
  };

  const publish = (
    nextSnapshot: PodcastPlaybackRecoverySnapshot,
  ): PodcastPlaybackRecoverySnapshot => {
    const previousSnapshot = snapshot;
    snapshot = nextSnapshot;
    const didChange =
      previousSnapshot.phase !== snapshot.phase ||
      previousSnapshot.automaticAttemptsUsed !==
        snapshot.automaticAttemptsUsed ||
      previousSnapshot.failureReason !== snapshot.failureReason;
    if (didChange) {
      onSnapshotChanged?.(snapshot);
    }
    if (
      snapshot.phase === "failed" &&
      (previousSnapshot.phase !== "failed" ||
        previousSnapshot.failureReason !== snapshot.failureReason)
    ) {
      onRecoveryFailed?.(snapshot);
    }
    return snapshot;
  };

  const requestAutomaticRecovery = (
    reason: PodcastPlaybackRecoveryReason,
    positionSeconds: number,
  ) => {
    clearWatchdog();
    if (snapshot.automaticAttemptsUsed >= maxAutomaticAttempts) {
      recoveryAttemptActive = false;
      publish({
        ...snapshot,
        phase: "failed",
        failureReason: reason,
      });
      return;
    }

    publish({
      phase: "recovering",
      automaticAttemptsUsed: snapshot.automaticAttemptsUsed + 1,
      failureReason: null,
    });
    recoveryAttemptActive = true;
    recoverySourceAssigned = false;
    armWatchdog("startup-timeout", startupTimeoutMs);
    onRecoveryRequested({
      automatic: true,
      positionSeconds: Math.max(0, positionSeconds),
      reason,
    });
  };

  const armWatchdog = (
    reason: "silent-stall" | "buffer-timeout" | "startup-timeout",
    timeoutMs: number,
  ) => {
    clearWatchdog();
    if ((documentHidden && reason !== "startup-timeout") || timeoutMs <= 0)
      return;
    watchdogTimer = setTimeout(() => {
      watchdogTimer = null;
      requestAutomaticRecovery(reason, lastProgressPositionSeconds);
    }, timeoutMs);
  };

  const starting = () =>
    snapshot.phase === "loading" || snapshot.phase === "recovering";

  const armWatchdogForCurrentPhase = () => {
    if (snapshot.phase === "playing") {
      armWatchdog("silent-stall", silentStallTimeoutMs);
    } else if (snapshot.phase === "buffering") {
      armWatchdog("buffer-timeout", bufferingTimeoutMs);
    }
  };

  return {
    dispatch: (event) => {
      // Late media/pause events must not erase a terminal policy failure.
      if (
        snapshot.failureReason === "insecure_audio_source" &&
        event.type !== "episode-started" &&
        event.type !== "reset" &&
        event.type !== "visibility-changed"
      )
        return snapshot;
      switch (event.type) {
        case "episode-started":
        case "manual-retry":
          clearWatchdog();
          recoveryAttemptActive = false;
          recoverySourceAssigned = false;
          lastProgressPositionSeconds = normalizePosition(
            event.positionSeconds,
          );
          publish({
            phase: "loading",
            automaticAttemptsUsed: 0,
            failureReason: null,
          });
          armWatchdog("startup-timeout", startupTimeoutMs);
          break;
        case "play-requested":
          if (starting()) break;
          lastProgressPositionSeconds = normalizePosition(
            event.positionSeconds,
          );
          publish({
            ...snapshot,
            phase: "loading",
            failureReason: null,
          });
          armWatchdog("startup-timeout", startupTimeoutMs);
          break;
        case "playing":
          recoveryAttemptActive = false;
          lastProgressPositionSeconds = normalizePosition(
            event.positionSeconds,
          );
          publish({ ...snapshot, phase: "playing", failureReason: null });
          armWatchdog("silent-stall", silentStallTimeoutMs);
          break;
        case "progress": {
          const nextPositionSeconds = normalizePosition(event.positionSeconds);
          const didAdvance =
            Math.abs(nextPositionSeconds - lastProgressPositionSeconds) >=
            PROGRESS_EPSILON_SECONDS;
          if (!didAdvance) break;
          recoveryAttemptActive = false;
          lastProgressPositionSeconds = nextPositionSeconds;
          publish({ ...snapshot, phase: "playing", failureReason: null });
          armWatchdog("silent-stall", silentStallTimeoutMs);
          break;
        }
        case "buffering": {
          const wasAlreadyBuffering = snapshot.phase === "buffering";
          lastProgressPositionSeconds = normalizePosition(
            event.positionSeconds,
          );
          publish({ ...snapshot, phase: "buffering", failureReason: null });
          if (!wasAlreadyBuffering) {
            armWatchdog("buffer-timeout", bufferingTimeoutMs);
          }
          break;
        }
        case "recovery-source-assigned":
          recoverySourceAssigned = recoveryAttemptActive;
          lastProgressPositionSeconds = normalizePosition(event.positionSeconds);
          break;
        case "network-error":
          if (recoveryAttemptActive && !recoverySourceAssigned) {
            break;
          }
          recoveryAttemptActive = false;
          requestAutomaticRecovery("network-error", event.positionSeconds);
          break;
        case "media-error":
          clearWatchdog();
          recoveryAttemptActive = false;
          publish({
            ...snapshot,
            phase: "failed",
            failureReason: event.reason ?? "media-error",
          });
          break;
        case "paused":
          clearWatchdog();
          recoveryAttemptActive = false;
          lastProgressPositionSeconds = normalizePosition(
            event.positionSeconds,
          );
          publish({ ...snapshot, phase: "paused", failureReason: null });
          break;
        case "ended":
        case "reset":
          clearWatchdog();
          recoveryAttemptActive = false;
          recoverySourceAssigned = false;
          publish({
            phase: "idle",
            automaticAttemptsUsed: 0,
            failureReason: null,
          });
          break;
        case "visibility-changed":
          documentHidden = event.hidden;
          if (!starting()) {
            if (documentHidden) clearWatchdog();
            else armWatchdogForCurrentPhase();
          }
          break;
      }
      return snapshot;
    },
    getSnapshot: () => snapshot,
    dispose: clearWatchdog,
  };
}

interface MarkResumePendingInput {
  intendedToPlay: boolean;
  userInitiatedPause: boolean;
  audioEnded: boolean;
  currentTime: number;
  duration: number;
}

interface AttemptAutoResumeInput {
  resumePending: boolean;
  intendedToPlay: boolean;
  audioPaused: boolean;
  documentHidden: boolean;
}

const isNearNaturalEnd = (currentTime: number, duration: number): boolean => {
  if (!Number.isFinite(duration) || duration <= 0) return false;
  if (!Number.isFinite(currentTime) || currentTime < 0) return false;
  return currentTime >= duration - AUTO_RESUME_END_TOLERANCE_SECONDS;
};

export const shouldMarkResumePendingOnPause = ({
  intendedToPlay,
  userInitiatedPause,
  audioEnded,
  currentTime,
  duration,
}: MarkResumePendingInput): boolean => {
  if (!intendedToPlay) return false;
  if (userInitiatedPause) return false;
  if (audioEnded) return false;
  if (isNearNaturalEnd(currentTime, duration)) return false;
  return true;
};

export const shouldAttemptAutoResume = ({
  resumePending,
  intendedToPlay,
  audioPaused,
  documentHidden,
}: AttemptAutoResumeInput): boolean => {
  if (!resumePending) return false;
  if (!intendedToPlay) return false;
  if (!audioPaused) return false;
  if (documentHidden) return false;
  return true;
};
