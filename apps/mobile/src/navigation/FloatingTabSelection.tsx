import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { AccessibilityInfo, AppState, StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

import { motionTokens, rgbaToken } from "../styles/tokens";
import { createThemedStyles } from "../theme/mobileTheme";
import { useThemedStyles } from "../theme/mobileThemeContext";
import { markTabNavigationTrace } from "./tabNavigationTrace";

type Selection = {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
};
type SelectionController = {
  setHost: (node: View | null) => void;
  setButton: (id: string, node: View | null) => void;
  select: (id: string) => void;
  measure: () => void;
  geometry: SharedValue<Selection | null>;
  offsetX: SharedValue<number>;
};

const ControllerContext = createContext<SelectionController | null>(null);
const selectionMotion = {
  duration: motionTokens.duration.standard,
  easing: Easing.out(Easing.cubic),
  // The live native preference below owns suppression, including setting changes.
  reduceMotion: ReduceMotion.Never,
};

/** Cache layout separately from selection so page rendering cannot delay a measurement callback. */
export function FloatingTabSelectionProvider({
  children,
}: {
  children: ReactNode;
}) {
  const host = useRef<View | null>(null);
  const buttons = useRef(new Map<string, View>());
  const layouts = useRef(new Map<string, Selection>());
  const selected = useRef<string | null>(null);
  const published = useRef<Selection | null>(null);
  const frame = useRef<number | null>(null);
  const revision = useRef(0);
  const active = useRef(true);
  const initiallyReduced = useReducedMotion();
  const reduced = useRef(initiallyReduced);
  const geometry = useSharedValue<Selection | null>(null);
  const offsetX = useSharedValue(0);

  const publish = useCallback(
    (next: Selection | null, animate: boolean) => {
      const previous = published.current;
      if (
        previous?.id === next?.id &&
        previous?.left === next?.left &&
        previous?.top === next?.top &&
        previous?.width === next?.width &&
        previous?.height === next?.height
      ) {
        markTabNavigationTrace("selection-unchanged");
        return;
      }
      markTabNavigationTrace("selection-publish", animate ? 1 : 0);
      published.current = next;
      geometry.set(next);
      if (!next) {
        cancelAnimation(offsetX);
        return;
      }
      // Replacing an in-flight timing animation starts at its presented position.
      // Initial placement and layout changes snap instead of flying in from zero.
      offsetX.set(
        animate && previous && !reduced.current
          ? withTiming(next.left, selectionMotion)
          : next.left,
      );
    },
    [geometry, offsetX],
  );

  const measure = useCallback(() => {
    if (!active.current) return;
    markTabNavigationTrace("measure-request");
    revision.current += 1;
    layouts.current.clear();
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      markTabNavigationTrace("measure-start");
      const version = revision.current;
      const container = host.current;
      if (!container) return;
      const targets = [...buttons.current];
      const isCurrent = () =>
        active.current &&
        version === revision.current &&
        host.current === container;

      // Navigator wrappers make button onLayout coordinates local to each item.
      // Cache ALL buttons in a common space, not just the currently selected one.
      container.measureInWindow((barX, barY, barWidth, barHeight) => {
        markTabNavigationTrace("measure-host");
        if (!isCurrent()) {
          markTabNavigationTrace("measure-stale");
          return;
        }
        for (const [id, button] of targets) {
          button.measureInWindow((x, y, width, height) => {
            markTabNavigationTrace("measure-button");
            if (!isCurrent() || buttons.current.get(id) !== button) {
              markTabNavigationTrace("measure-stale");
              return;
            }
            const left = x - barX;
            const top = y - barY;
            if (
              ![left, top, width, height, barWidth, barHeight].every(
                Number.isFinite,
              ) ||
              width <= 0 ||
              height <= 0 ||
              barWidth <= 0 ||
              barHeight <= 0 ||
              left < 0 ||
              top < 0 ||
              left + width > barWidth + 1 ||
              top + height > barHeight + 1
            ) {
              if (selected.current === id) publish(null, false);
              return;
            }
            const next = { id, left, top, width, height };
            layouts.current.set(id, next);
            if (selected.current === id) publish(next, false);
          });
        }
      });
    });
  }, [publish]);

  const controller = useMemo<SelectionController>(
    () => ({
      geometry,
      offsetX,
      setHost(node) {
        markTabNavigationTrace("host-ref", node ? 1 : 0);
        host.current = node;
        if (!node) publish(null, false);
        measure();
      },
      setButton(id, node) {
        markTabNavigationTrace("button-ref", node ? 1 : 0);
        if (node) buttons.current.set(id, node);
        else buttons.current.delete(id);
        if (!node && selected.current === id) publish(null, false);
        measure();
      },
      select(id) {
        if (!active.current) return;
        selected.current = id;
        const layout = layouts.current.get(id);
        if (layout) {
          markTabNavigationTrace("selection-hit", layouts.current.size);
          publish(layout, true);
        } else {
          markTabNavigationTrace("selection-miss", layouts.current.size);
          measure();
        }
      },
      measure,
    }),
    [geometry, offsetX, measure, publish],
  );

  useLayoutEffect(() => {
    active.current = true;
    // Effect reconnects (including Fast Refresh) must not leave a canceled glide halfway.
    if (published.current) offsetX.set(published.current.left);
    measure();
    return () => {
      active.current = false;
      revision.current += 1;
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      cancelAnimation(offsetX);
    };
  }, [measure, offsetX]);

  useEffect(() => {
    let mounted = true;
    let receivedMotionEvent = false;
    const settle = () => {
      if (published.current) offsetX.set(published.current.left);
    };
    const updateReducedMotion = (enabled: boolean) => {
      reduced.current = enabled;
      if (enabled) settle();
    };
    const motion = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      (enabled) => {
        receivedMotionEvent = true;
        updateReducedMotion(enabled);
      },
    );
    const appState = AppState.addEventListener("change", (state) => {
      if (state !== "active") settle();
    });
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (enabled) => {
        if (mounted && !receivedMotionEvent) updateReducedMotion(enabled);
      },
      () => {
        // Retain Reanimated's startup preference if the native read fails.
      },
    );
    return () => {
      mounted = false;
      motion.remove();
      appState.remove();
    };
  }, [offsetX]);

  return (
    <ControllerContext.Provider value={controller}>
      {children}
    </ControllerContext.Provider>
  );
}

export function useFloatingTabSelectionTarget(isSelected: boolean) {
  const controller = useContext(ControllerContext);
  const id = useId();
  const ref = useCallback(
    (node: View | null) => {
      controller?.setButton(id, node);
    },
    [controller, id],
  );
  const select = useCallback(() => controller?.select(id), [controller, id]);
  useLayoutEffect(() => {
    // Also covers deep links, back navigation and other non-press selection.
    if (isSelected) {
      markTabNavigationTrace("selection-effect");
      select();
    }
  }, [isSelected, select]);
  return { ref, select, onLayout: controller?.measure };
}

export function FloatingTabSelection() {
  const controller = useContext(ControllerContext);
  if (!controller) return null;

  return (
    <View
      ref={controller.setHost}
      onLayout={controller.measure}
      collapsable={false}
      testID="mobile-tab-selection-host"
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.host}
    >
      <SelectionIndicator
        geometry={controller.geometry}
        offsetX={controller.offsetX}
      />
    </View>
  );
}

function SelectionIndicator({
  geometry,
  offsetX,
}: Pick<SelectionController, "geometry" | "offsetX">) {
  const themedStyles = useThemedStyles(stylesByTheme);
  // Layout is updated only when the cached target changes. The per-frame mapper
  // contains only a transform, so moving the pill does not re-layout the bar.
  const layoutStyle = useAnimatedStyle(() => {
    const selection = geometry.get();
    const width = selection?.width ?? 0;
    const height = selection?.height ?? 0;
    return {
      top: selection?.top ?? 0,
      width,
      height,
      borderRadius: Math.min(width, height) / 2,
      opacity: selection ? 1 : 0,
    };
  });
  const positionStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: offsetX.get() }],
  }));

  return (
    <Animated.View
      testID="mobile-tab-selection"
      style={[themedStyles.indicator, layoutStyle, positionStyle]}
    />
  );
}

const styles = StyleSheet.create({
  // Measurements are physical window coordinates, including in RTL layouts.
  host: { ...StyleSheet.absoluteFill, direction: "ltr" },
});

const stylesByTheme = createThemedStyles(({ colors }) => ({
  indicator: {
    position: "absolute",
    left: 0,
    borderCurve: "circular",
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.08),
  },
}));
