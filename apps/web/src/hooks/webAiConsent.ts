import { createAiConsentStore } from "@noquitlingo/shared";

const listeners = new Set<(key: string) => void>();
const changed = (key: string) => listeners.forEach((listener) => listener(key));
const receive = (event: StorageEvent) => {
  if (event.key) changed(event.key);
};
export const webConsent = createAiConsentStore({
  getItem(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key, value) {
    localStorage.setItem(key, value);
    changed(key);
  },
  removeItem(key) {
    localStorage.removeItem(key);
    changed(key);
  },
  randomUUID: () => crypto.randomUUID(),
  subscribe(listener) {
    if (!listeners.size) window.addEventListener("storage", receive);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) window.removeEventListener("storage", receive);
    };
  },
});
