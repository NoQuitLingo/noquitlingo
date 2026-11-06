import { UsageActivityBridge } from "@lumoralingo/shared/telemetry/activity";
import type {
  ActiveUseClock,
  LearningAnalytics,
} from "@lumoralingo/shared/telemetry";

// This entry imports only the timer-free bridge, never the optional runtime/SDK.
export const mobileUsageActivity = new UsageActivityBridge();
export type MobileActiveAudio = ReturnType<UsageActivityBridge["observeAudio"]>;

export function bindMobileActiveUse(
  next: ActiveUseClock,
  learning: LearningAnalytics | null = null,
): () => void {
  return mobileUsageActivity.bind(next, learning);
}

/** Reuses the root's existing AppState listener. */
export function setMobileActiveUseVisible(next: boolean): void {
  mobileUsageActivity.setVisible(next);
}

export function observeMobileActualAudio(
  read: () => unknown,
  isCurrent: () => boolean,
  feature?: "podcast" | "audiobook",
): MobileActiveAudio {
  return mobileUsageActivity.observeAudio(read, isCurrent, feature);
}
