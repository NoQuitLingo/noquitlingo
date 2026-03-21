const AUTO_RESUME_END_TOLERANCE_SECONDS = 1;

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
