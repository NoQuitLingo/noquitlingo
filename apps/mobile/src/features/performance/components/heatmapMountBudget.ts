type Mount = { index: number; grant: () => void };

/** VirtualizedList's batch limit excludes its visible window. Bound the expensive
 * cell bodies separately, with one native-layout acknowledgement in flight.
 * Leases also cancel queued/uncommitted work when a week or account unmounts. */
export function createHeatmapMountBudget(
  isVisible: (index: number) => boolean,
) {
  const pending = new Set<Mount>();
  let active: Mount | null = null;
  let frame: number | null = null;
  let finishing = false;
  let warm = false;

  const schedule = () => {
    if (active) return;
    if (pending.size === 0) {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      if (finishing) warm = true;
      return;
    }
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      const next =
        [...pending].find(({ index }) => isVisible(index)) ??
        pending.values().next().value;
      if (!next) return;
      pending.delete(next);
      active = next;
      next.grant();
    });
  };

  return {
    request(index: number, grant: () => void): () => void {
      // Once the initial viewport and its queued work are committed, preserve
      // normal immediate cell rendering for later user-owned history scrolling.
      if (warm) {
        grant();
        return () => {};
      }
      const mount = { index, grant };
      pending.add(mount);
      schedule();
      return () => {
        const wasPending = pending.delete(mount);
        if (active === mount) {
          active = null;
          schedule();
        } else if (wasPending) {
          schedule();
        }
      };
    },
    finishWarmup() {
      finishing = true;
      schedule();
    },
  };
}

export type HeatmapMountBudget = ReturnType<typeof createHeatmapMountBudget>;
