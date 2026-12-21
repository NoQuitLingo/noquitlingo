import { createContext, useCallback, useContext, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { Dimensions, Platform } from "react-native";

function subscribe(listener: () => void) {
  const subscription = Dimensions.addEventListener("change", listener);
  return () => subscription.remove();
}

export const ReserveStackedHints = createContext(false);

const readFontScale = () => Dimensions.get("window").fontScale;

// A width change rewraps text in Yoga. Don't rebuild every paragraph's
// token tree just because the window changed under its committed width.
export function useProseFontScale() {
  return useSyncExternalStore(subscribe, readFontScale, readFontScale);
}

// Fabric 0.86 does not refresh useEffectEvent on forwardRef fibers. A
// lifetime subscription must not retain the opening preparingResume guard.
export function useReadingEvent<Args extends unknown[]>(handler: (...args: Args) => void) {
  const current = useRef(handler);
  useLayoutEffect(() => {
    current.current = handler;
  }, [handler]);
  return useCallback((...args: Args) => current.current(...args), []);
}

// Capture the last moving viewport before the new font's onLayout events.
// A later momentum-end event can already describe an entirely different row.
export function useProseTypeChange(onChange: () => void) {
  const capture = useReadingEvent(onChange);
  useLayoutEffect(() => {
    if (Platform.OS !== "ios") return;
    let scale = readFontScale();
    return subscribe(() => {
      const next = readFontScale();
      if (next === scale) return;
      scale = next;
      capture();
    });
  }, [capture]);
}

// Limit each native prose scroller itself, not just the text. The wide
// window can lay out once before its lateral status strip attaches.
export const nativeProseColumn = {
  width: "100%",
  maxWidth: 736,
  alignSelf: "center",
} as const;

// With native reflow, each decoration measures its actual row on layout.
// Publishing every intermediate viewport width here would invalidate the
// same work again. Fixed-width renderers still publish a committed width.
export const ProseWidthContext = createContext<number | "layout" | undefined>(undefined);

export function useProseMetrics() {
  const proseWidth = useContext(ProseWidthContext);
  // One update per committed width. The OS dimensions event can arrive
  // first; it should not wake every decoration to measure the old rows.
  const snapshot = () => {
    const { width, fontScale, scale } = Dimensions.get("window");
    return `${proseWidth ?? width}:${fontScale}:${scale}`;
  };
  const metrics = useSyncExternalStore(subscribe, snapshot, snapshot);
  const { fontScale, scale } = Dimensions.get("window");
  return { fontScale, scale, metrics };
}
