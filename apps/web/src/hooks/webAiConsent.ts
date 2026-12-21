import { createUsageIdempotencyKey } from "@lumoralingo/api";
import { createAiConsentStore } from "@lumoralingo/shared";

const listeners = new Set<(key: string) => void>();
const changed = (key: string) => listeners.forEach((listener) => listener(key));
const receive = (event: StorageEvent) => {
  if (event.key) changed(event.key);
};
export const webConsent = createAiConsentStore({
  getItem: (key) => localStorage.getItem(key),
  setItem(key, value) {
    localStorage.setItem(key, value);
    changed(key);
  },
  removeItem(key) {
    localStorage.removeItem(key);
    changed(key);
  },
  randomUUID: () => createUsageIdempotencyKey(),
  subscribe(listener) {
    if (!listeners.size) window.addEventListener("storage", receive);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) window.removeEventListener("storage", receive);
    };
  },
});
