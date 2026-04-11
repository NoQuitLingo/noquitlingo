interface UnclearMarkPlaybackParams {
  startTime: number;
  sentenceIndex: number;
  playbackRate?: number;
}

export function buildUnclearMarkPlaybackRequest(
  params: UnclearMarkPlaybackParams,
): Required<UnclearMarkPlaybackParams> {
  return {
    startTime: params.startTime,
    sentenceIndex: params.sentenceIndex,
    playbackRate:
      typeof params.playbackRate === "number" ? params.playbackRate : 1,
  };
}
