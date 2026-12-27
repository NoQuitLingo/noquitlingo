import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, AppState } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import type { NavigationIconId } from "@noquitlingo/shared/navigation-icon-motion";

const ICON_BY_ROUTE: Record<string, NavigationIconId | undefined> = {
  nav: "home",
  library: "library",
  podcast: "podcast",
  index: "review",
  stats: "stats",
  settings: "settings",
};

export function useTabIconMotion() {
  const initiallyReduced = useReducedMotion();
  const reduced = useRef(initiallyReduced);
  const lastFocusedRoute = useRef<string | null>(null);
  const sequence = useRef(0);
  const [selection, setSelection] = useState<{
    icon: NavigationIconId;
    sequence: number;
  } | null>(null);

  useEffect(() => {
    let mounted = true;
    let receivedMotionEvent = false;
    const motion = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      (value) => {
        receivedMotionEvent = true;
        reduced.current = value;
        // Cancel in flight, and never replay an old selection on re-enabling.
        setSelection(null);
      },
    );
    const appState = AppState.addEventListener("change", (state) => {
      if (state !== "active") setSelection(null);
    });

    // useReducedMotion is the startup snapshot; read the current setting when
    // this navigator mounts again, without overwriting a newer native event.
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (value) => {
        if (!mounted || receivedMotionEvent) return;
        reduced.current = value;
        if (value) setSelection(null);
      },
      () => {
        // Keep Reanimated's startup preference if the native read is unavailable.
      },
    );
    return () => {
      mounted = false;
      motion.remove();
      appState.remove();
    };
  }, []);

  const onTabFocus = useCallback((routeName: string) => {
    const icon = ICON_BY_ROUTE[routeName];
    if (!icon) return;
    const previous = lastFocusedRoute.current;
    lastFocusedRoute.current = routeName;
    if (previous === null || previous === routeName) return;
    if (reduced.current || AppState.currentState !== "active") {
      setSelection(null);
      return;
    }
    setSelection({ icon, sequence: ++sequence.current });
  }, []);

  return {
    onTabFocus,
    animationKey: (icon: NavigationIconId) =>
      selection?.icon === icon ? selection.sequence : 0,
  };
}
