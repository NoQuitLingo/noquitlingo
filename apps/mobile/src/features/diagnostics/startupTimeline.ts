// Local, opt-in release attribution only. No uploads, storage, content or IDs.
// Import this before the router entry to observe application JS entry, not imports
// that already ran while evaluating the root layout's dependency graph.
export const STARTUP_TIMELINE_ENABLED =
  process.env.EXPO_PUBLIC_STARTUP_TIMELINE === "true";

const phases = [
  "js-entry",
  "root-module",
  "platform-ready",
  "i18n-ready",
  "root-content-mount",
  "auth-runtime-start",
  "auth-runtime-ready",
  "auth-initialize-ready",
  "auth-admitted",
  "fonts-ready",
  "shell-layout",
  "home-route-selected",
  "books-route-selected",
  "splash-hide-request",
  "splash-hide-resolved",
  "home-route-mount",
  "home-focus",
  "home-navigation-press",
  "books-navigation-press",
  "home-metadata-admitted",
  "home-metadata-commit",
  "home-artwork-display",
  "books-route-mount",
  "books-focus",
  "books-metadata-admitted",
  "books-metadata-commit",
  "books-card-layout",
  "books-artwork-display",
] as const;
export type StartupPhase = (typeof phases)[number];
const seen = new Set<StartupPhase>();
let sequence = 0;
const started = globalThis.performance?.now?.() ?? 0;

/** Commit/layout markers are not pixel paint or Android reportFullyDrawn. The
 * native journey must independently verify visible metadata and usable actions. */
export function markStartupPhase(phase: StartupPhase, once = true): void {
  if (!STARTUP_TIMELINE_ENABLED || sequence >= 64 || !phases.includes(phase))
    return;
  if (once && seen.has(phase)) return;
  seen.add(phase);
  try {
    console.info(
      "[NoQuitLingoStartup]",
      JSON.stringify({
        phase,
        sequence: ++sequence,
        wallMs: Date.now(),
        elapsedMs: Math.max(
          0,
          (globalThis.performance?.now?.() ?? started) - started,
        ),
      }),
    );
  } catch {
    // Observation must never affect startup or feedback.
  }
}

markStartupPhase("js-entry");
