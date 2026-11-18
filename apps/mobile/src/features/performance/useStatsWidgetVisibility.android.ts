import { useCallback, useEffect, useMemo } from "react";
import {
  AppState,
  type LayoutChangeEvent,
  type ScrollView,
  type View,
} from "react-native";
import {
  measure,
  runOnUI,
  useAnimatedReaction,
  useAnimatedRef,
  useSharedValue,
  type AnimatedRef,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getFloatingTabBarInset } from "../../navigation/tabBarStyle";
import { USE_ANDROID_GLASS_TABS } from "../../navigation/androidTabTrial";
import type { StatsScrollContinuity } from "./useStatsScrollContinuity";

export interface StatsWidgetViewport {
  ready: boolean;
  active: boolean;
  viewportRef: AnimatedRef<ScrollView>;
  scrollPosition: StatsScrollContinuity["position"];
}

/** One measured visibility boundary per widget, not one per number or row. */
export function useStatsWidgetVisibility({
  ready,
  active,
  viewportRef,
  scrollPosition,
}: StatsWidgetViewport) {
  const { bottom } = useSafeAreaInsets();
  // Glass overlays the viewport; both retained native bars already shrink it.
  const bottomOcclusion = USE_ANDROID_GLASS_TABS
    ? getFloatingTabBarInset(bottom)
    : 0;
  const ref = useAnimatedRef<View>();
  const geometry = useSharedValue({ width: 0, revision: 0 });
  const visible = useSharedValue(false);
  const appearance = useSharedValue(0);
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const width = event.nativeEvent.layout.width;
      runOnUI(() => {
        "worklet";
        geometry.value = { width, revision: geometry.value.revision + 1 };
      })();
    },
    [geometry],
  );

  useAnimatedReaction(
    () => ({
      geometry: geometry.value,
      scrollY: scrollPosition.value.y,
      ready,
      active,
    }),
    (input) => {
      let next = false;
      if (
        input.ready &&
        input.active &&
        input.geometry.width > 0 &&
        ref() &&
        viewportRef()
      ) {
        const widget = measure(ref);
        const viewport = measure(viewportRef);
        next = Boolean(
          widget &&
          viewport &&
          // The scroll view extends underneath the floating tab bar. Do not
          // consume a reveal while the chart is still hidden behind it.
          widget.pageY < viewport.pageY + viewport.height - bottomOcclusion &&
          widget.pageY + widget.height > viewport.pageY &&
          widget.pageX < viewport.pageX + viewport.width &&
          widget.pageX + widget.width > viewport.pageX,
        );
      }
      if (next === visible.value) return;
      visible.value = next;
      if (next) appearance.value += 1;
    },
    [
      active,
      appearance,
      bottomOcclusion,
      geometry,
      ready,
      ref,
      scrollPosition,
      viewportRef,
      visible,
    ],
  );

  useEffect(() => {
    // Fabric retention/foregrounding may not produce another navigation focus.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      runOnUI(() => {
        "worklet";
        visible.value = false;
        geometry.value = {
          ...geometry.value,
          revision: geometry.value.revision + 1,
        };
      })();
    });
    return () => subscription.remove();
  }, [geometry, visible]);

  return useMemo(
    () => ({ ref, geometry, visible, appearance, onLayout }),
    [ref, geometry, visible, appearance, onLayout],
  );
}

export type StatsWidgetAppearance = Pick<
  ReturnType<typeof useStatsWidgetVisibility>,
  "visible" | "appearance"
>;
