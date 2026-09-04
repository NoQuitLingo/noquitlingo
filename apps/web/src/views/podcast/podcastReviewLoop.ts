import { reportWebActionFailure } from "../../utils/actionFailureReporting";

type LoopTimeRef = {
  current: number | null;
};

type LoopListener = () => void;

type LoopAudioElement = {
  currentTime: number;
  play: () => Promise<void>;
  addEventListener: (event: string, listener: LoopListener) => void;
  removeEventListener: (event: string, listener: LoopListener) => void;
};

export function bindPodcastReviewLoop(
  audio: LoopAudioElement,
  segmentStartAtRef: LoopTimeRef,
  segmentStopAtRef: LoopTimeRef,
): () => void {
  const restartLoopPlayback = () => {
    if (segmentStartAtRef.current == null || segmentStopAtRef.current == null) {
      return;
    }

    audio.currentTime = segmentStartAtRef.current;
    void audio.play().catch((error) => {
      reportWebActionFailure(error, {
        operation: "podcast.review.loop_replay",
        severity: "warning",
      });
    });
  };

  const handleTimeUpdate = () => {
    if (
      segmentStartAtRef.current != null &&
      segmentStopAtRef.current != null &&
      audio.currentTime >= segmentStopAtRef.current
    ) {
      restartLoopPlayback();
    }
  };

  const handleEnded = () => {
    restartLoopPlayback();
  };

  audio.addEventListener("timeupdate", handleTimeUpdate);
  audio.addEventListener("ended", handleEnded);

  return () => {
    audio.removeEventListener("timeupdate", handleTimeUpdate);
    audio.removeEventListener("ended", handleEnded);
  };
}
