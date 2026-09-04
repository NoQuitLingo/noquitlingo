export interface MobileExplanationStore {
  append(text: string): void;
  getSnapshot(): string;
  reset(): void;
  subscribe(listener: () => void): () => void;
}

/**
 * Keeps high-frequency explanation chunks outside large screen components.
 * Only the lookup explanation leaf subscribes to this store while streaming.
 */
export function createMobileExplanationStore(): MobileExplanationStore {
  let snapshot = "";
  const listeners = new Set<() => void>();

  const publish = (nextSnapshot: string) => {
    if (nextSnapshot === snapshot) return;
    snapshot = nextSnapshot;
    listeners.forEach((listener) => listener());
  };

  return {
    append(text) {
      if (text) publish(snapshot + text);
    },
    getSnapshot() {
      return snapshot;
    },
    reset() {
      publish("");
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
