import type {
  CacheDiagnosticFamily,
  CachePersistenceObservation,
  CachePersistencePhase,
  CacheStoragePhase,
} from "./types";

const families: CacheDiagnosticFamily[] = [
  "continue",
  "home-summary",
  "library-directory",
  "library-state",
  "library-page",
  "json-storage",
  "other",
];
const storagePhases: CacheStoragePhase[] = [
  "queued",
  "started",
  "not-started",
  "deadline",
  "completed",
  "failed",
  "late-completed",
  "late-failed",
];
const phases: CachePersistencePhase[] = [
  ...storagePhases.map((phase): CachePersistencePhase => `native-${phase}`),
  ...storagePhases.map((phase): CachePersistencePhase => `restore-${phase}`),
  ...storagePhases.map((phase): CachePersistencePhase => `commit-${phase}`),
  "candidate",
  "generation-unavailable",
  "capacity",
  "cancelled",
  "stored",
  "rejected",
  "obsolete",
  "repair-start",
  "repair-complete",
  "repair-failed",
  "clear-start",
  "clear-complete",
  "clear-failed",
];
const MAX_EVENTS = 256;

/** Opt-in, memory-only attribution. No I/O, timers, payloads or arbitrary labels. */
export function createPersistenceDiagnostics() {
  let enabled = false;
  let dropped = 0;
  const events: CachePersistenceObservation[] = [];
  const counts: Partial<
    Record<
      CacheDiagnosticFamily,
      Partial<Record<CachePersistencePhase, number>>
    >
  > = {};
  return {
    enablePersistenceTrace(value = true) {
      enabled = value;
      events.length = 0;
      dropped = 0;
      for (const family of families) delete counts[family];
    },
    persistence(value: CachePersistenceObservation) {
      if (
        !enabled ||
        !families.includes(value.family) ||
        !phases.includes(value.phase) ||
        !Number.isSafeInteger(value.operation) ||
        value.operation < 1 ||
        !Number.isFinite(value.elapsedMs) ||
        value.elapsedMs < 0
      )
        return;
      const counters = (counts[value.family] ??= {});
      counters[value.phase] = Math.min(
        Number.MAX_SAFE_INTEGER,
        (counters[value.phase] ?? 0) + 1,
      );
      // Project explicitly: even an untyped caller cannot smuggle extra fields.
      events.push({
        operation: value.operation,
        family: value.family,
        phase: value.phase,
        elapsedMs: Math.min(value.elapsedMs, 86_400_000),
      });
      if (events.length > MAX_EVENTS) {
        events.shift();
        dropped = Math.min(Number.MAX_SAFE_INTEGER, dropped + 1);
      }
    },
    persistenceSnapshot() {
      return {
        enabled,
        dropped,
        events: events.map((event) => ({ ...event })),
        counts: Object.fromEntries(
          Object.entries(counts).map(([family, counters]) => [
            family,
            { ...counters },
          ]),
        ),
      };
    },
  };
}
