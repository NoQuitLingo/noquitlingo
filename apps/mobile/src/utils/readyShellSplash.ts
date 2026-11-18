import { markStartupPhase } from "../features/diagnostics/startupTimeline";

/** Install only on the ready application shell's native onLayout, never its
 * bootstrap spinner. Layout, not metadata/artwork/persistence, owns handoff. */
export function createReadyShellSplashHandoff(
  hide: () => Promise<void>,
  onFailure: (error: unknown) => void,
): () => void {
  let requested = false;
  return () => {
    if (requested) return;
    requested = true;
    markStartupPhase("shell-layout");
    markStartupPhase("splash-hide-request");
    try {
      void hide().then(
        () => markStartupPhase("splash-hide-resolved"),
        onFailure,
      );
    } catch (error) {
      onFailure(error);
    }
  };
}
