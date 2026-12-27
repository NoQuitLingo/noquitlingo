import { AppState, Platform } from "react-native";

export type MobileHaptic =
  | "selection"
  | "soft-selection"
  | "confirm"
  | "double-confirm"
  | "complete"
  | "celebrate"
  | "gesture"
  | "error";

let captureSuppressions = 0;

/** Hold feedback while speech capture is active; independent owners may overlap. */
export function suppressMobileHaptics(): () => void {
  captureSuppressions += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    captureSuppressions -= 1;
  };
}

// Loading on demand keeps older custom binaries without ExpoHaptics usable.
// Never make a learning action wait for native feedback or its availability.
let nativeHaptics: Promise<typeof import("expo-haptics")> | undefined;
let nativeSelectionHaptics:
  Promise<typeof import("../../modules/noquitlingo-haptics")> | undefined;
let lastSoftSelectionAt = -Infinity;
const softSelectionIntervalMs = 120;
const androidSelectionPulseMs = 30;

function admitSoftSelection(): boolean {
  const now = performance.now();
  if (now - lastSoftSelectionAt < softSelectionIntervalMs) return false;
  lastSoftSelectionAt = now;
  return true;
}

export function playMobileHaptic(
  cue: MobileHaptic,
  isCurrent: () => boolean = () => true,
): void {
  const canPlay = () =>
    (Platform.OS === "ios" || Platform.OS === "android") &&
    AppState.currentState === "active" &&
    captureSuppressions === 0 &&
    isCurrent();

  try {
    if (!canPlay()) return;
    if (cue === "soft-selection" && Platform.OS === "android") {
      nativeSelectionHaptics ??= import("../../modules/noquitlingo-haptics");
      void nativeSelectionHaptics
        .then(({ default: haptics }) => {
          if (!haptics || !canPlay() || !admitSoftSelection()) return;
          return haptics.pulseAsync(androidSelectionPulseMs);
        })
        .catch(() => {
          // An older client stays silent; never fall back to the stronger buzz.
        });
      return;
    }
    nativeHaptics ??= import("expo-haptics");
    void nativeHaptics
      .then((haptics) => {
        // The capture, foreground state or originating owner may have changed
        // while the module loaded. A resolved promise never guarantees output.
        if (!canPlay()) return;
        // Admit after loading so a cold import cannot bunch up selector ticks.
        // Skipped detents never queue a late pulse.
        if (cue === "soft-selection" && !admitSoftSelection()) return;
        if (
          cue === "double-confirm" ||
          (cue === "celebrate" && Platform.OS === "android")
        ) {
          // Celebration gets two distinct, system-respecting Android pulses;
          // iOS uses its native success notification below.
          // Begin spacing only once the native module is ready, otherwise a
          // slow first import can collapse both pulses into the same frame.
          playMobileHaptic("confirm", isCurrent);
          setTimeout(() => playMobileHaptic("confirm", isCurrent), 110);
          return;
        }
        if (Platform.OS === "android") {
          const api = Number(Platform.Version);
          const effect =
            cue === "error"
              ? api >= 30
                ? haptics.AndroidHaptics.Reject
                : null
              : cue === "gesture"
                ? haptics.AndroidHaptics.Long_Press
                : cue === "selection"
                  ? api >= 34
                    ? haptics.AndroidHaptics.Segment_Tick
                    : haptics.AndroidHaptics.Clock_Tick
                  : api >= 30
                    ? haptics.AndroidHaptics.Confirm
                    : haptics.AndroidHaptics.Context_Click;
          // View-based effects respect Android's touch feedback setting and do
          // not require a waveform/strong-buzz fallback on older devices.
          if (effect) return haptics.performAndroidHapticsAsync(effect);
          return;
        }
        if (cue === "complete" || cue === "celebrate" || cue === "error") {
          return haptics.notificationAsync(
            cue === "error"
              ? haptics.NotificationFeedbackType.Error
              : haptics.NotificationFeedbackType.Success,
          );
        }
        if (cue === "selection" || cue === "soft-selection") {
          return haptics.selectionAsync();
        }
        return haptics.impactAsync(haptics.ImpactFeedbackStyle.Light);
      })
      .catch(() => {
        // Missing native code, disabled hardware and haptic failures are silent.
      });
  } catch {
    // Optional feedback must not break the initiating action (including storage).
  }
}
