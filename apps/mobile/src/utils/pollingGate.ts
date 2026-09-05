// Keep this gate for the lifetime of its polling owner, not each effect run.
// Timer ticks and effect restarts must not overlap a slow request/refresh cycle.
// Skipped ticks are not queued; the next normal tick reads the latest state.
export function createPollingGate() {
  let running = false;
  return async (poll: () => Promise<void>): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await poll();
    } finally {
      running = false;
    }
  };
}
