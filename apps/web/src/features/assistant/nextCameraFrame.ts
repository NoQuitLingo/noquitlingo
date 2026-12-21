// A new compositor callback can still present a frame captured before speech.
// Wait for a camera timestamp in the same clock as the request, never a paint time.
export function nextCameraFrame(
  video: Pick<
    HTMLVideoElement,
    "requestVideoFrameCallback" | "cancelVideoFrameCallback"
  >,
  signal: AbortSignal,
  current: () => boolean,
): Promise<number | null> {
  const requested = performance.now();
  if (signal.aborted || !current()) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    let pending: number;
    const stop = () => {
      clearTimeout(deadline);
      signal.removeEventListener("abort", cancel);
      video.cancelVideoFrameCallback(pending);
    };
    const cancel = () => {
      stop();
      resolve(null);
    };
    const fail = () => {
      stop();
      reject(Error("fresh_frame_unavailable"));
    };
    const frame: VideoFrameRequestCallback = (_, { captureTime }) => {
      if (!current() || signal.aborted) return cancel();
      const now = performance.now();
      if (
        captureTime == null ||
        !Number.isFinite(captureTime) ||
        now - requested >= 1000
      )
        return fail();
      if (captureTime <= requested || captureTime > now) {
        pending = video.requestVideoFrameCallback(frame);
        return;
      }
      stop();
      resolve(captureTime);
    };
    pending = video.requestVideoFrameCallback(frame);
    const deadline = setTimeout(fail, 1000);
    signal.addEventListener("abort", cancel, { once: true });
  });
}
