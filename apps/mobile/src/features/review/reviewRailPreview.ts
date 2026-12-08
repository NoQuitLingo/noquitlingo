// The native strip paints the held letter immediately. React subscribers read
// only the semantics they need (a selected glyph, visible pane, or eligibility),
// rather than rebuilding the interactive list as the finger crosses each slot.
export function createReviewRailPreview() {
  let letter: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => letter,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next: string | null) {
      if (next === letter) return;
      letter = next;
      for (const notify of listeners) notify();
    },
  };
}
export type ReviewRailPreviewState = ReturnType<typeof createReviewRailPreview>;
