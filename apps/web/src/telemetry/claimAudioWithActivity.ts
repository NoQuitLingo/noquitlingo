import { authService } from "@noquitlingo/api";
import { webAudioOwnership } from "../services/WebAudioOwnership";
import { observeWebActualAudio } from "./webActualAudio";

/** Optional observation follows the physical lease; it never authorizes playback
 * or uses a retained auth proof to send events. No SDK enters this import graph. */
export function claimAudioWithActivity(
  input: Omit<Parameters<typeof webAudioOwnership.claim>[0], "beforeRetire"> & {
    audio: Parameters<typeof observeWebActualAudio>[0] | null;
    feature?: "podcast" | "audiobook";
  },
) {
  let observation: ReturnType<typeof observeWebActualAudio> | null = null;
  const lease = webAudioOwnership.claim({
    kind: input.kind,
    ownerId: input.ownerId,
    stop: input.stop,
    beforeRetire: () => observation?.dispose(),
  });
  try {
    const localCurrent = authService.captureLocalAdmissionGuard();
    if (input.audio && localCurrent()) {
      observation = observeWebActualAudio(
        input.audio,
        () => localCurrent() && lease.isCurrent(),
        input.feature ??
          (input.kind === "podcast-normal"
            ? "podcast"
            : input.kind === "audiobook-normal"
              ? "audiobook"
              : undefined),
      );
    }
  } catch {
    // Optional local bookkeeping must not prevent a physical playback claim.
  }
  return lease;
}
