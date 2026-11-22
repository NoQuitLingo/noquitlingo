import type { useNativeDictation } from "../contextualLookup/useNativeDictation";

const noop = async () => undefined;
const unavailable: ReturnType<typeof useNativeDictation> = {
  available: false,
  canStart: false,
  error: null,
  isActive: false,
  phase: "idle",
  start: noop,
  stop: noop,
};

// Standalone search has voice input only on iOS. In particular, Android must
// not initialize the backend caption adapter merely by opening this screen.
export function useStandaloneLookupDictation(
  _options: Omit<
    Parameters<typeof useNativeDictation>[0],
    "speechLocale" | "permission"
  >,
): ReturnType<typeof useNativeDictation> {
  return unavailable;
}
