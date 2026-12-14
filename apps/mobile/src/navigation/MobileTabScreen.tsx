import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { useIsFocused } from "expo-router";
import { TabContentView } from "../../modules/mini-player-edge";
import { Platform, StyleSheet, View } from "react-native";
import {
  SafeAreaListener,
  SafeAreaView,
  type Metrics,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import {
  getSafeSidePadding,
  ReportTabInsets,
  useBoundedViewport,
  useTabOverlayHeight,
  useTabPlayerClearance,
  useMobileWindowInsets,
} from "../lib/mobileWindowInsets";
import { useMobileTheme } from "../theme/mobileThemeContext";

const MobileTabTopInsetContext = createContext<number | null>(null);

export function MobileTabTopInsetProvider({
  children,
}: {
  children: ReactNode;
}) {
  // Capture the navigator's inset before Expo scopes it per tab. An unvisited
  // iOS tab can report zero until its native view attaches.
  const { top } = useSafeAreaInsets();
  return (
    <MobileTabTopInsetContext.Provider value={top}>
      {children}
    </MobileTabTopInsetContext.Provider>
  );
}

// Inactive tabs can keep stale geometry or report zero when detached. Keep the
// last focused measurement for the mini-player's prepared return position.
function FocusedTabInsets() {
  const focused = useIsFocused();
  const report = useContext(ReportTabInsets);
  // Expo's nested provider initially inherits both values from the window.
  // Equal insets are valid for side tabs, but only after native measurement.
  const latest = useRef<Metrics | null>(null);
  useLayoutEffect(() => {
    // Focus or root geometry can catch up after the native event. The listener
    // won't re-emit unchanged geometry, so replay it without rendering each tab.
    const metrics = latest.current;
    if (focused && metrics) report?.(metrics.insets, metrics.frame);
  }, [focused, report]);
  return (
    <SafeAreaListener
      pointerEvents="none"
      style={StyleSheet.absoluteFill}
      onChange={(metrics) => {
        latest.current = metrics;
        if (focused) report?.(metrics.insets, metrics.frame);
      }}
    />
  );
}

// The viewport may already stop above the native tabs or a docked player.
// Reserve ordinary list spacing, not a second navigation-sized tail.
const TabClipsBottom = createContext(false);

export function useTabScrollPadding(undocked: number) {
  const clearance = useTabPlayerClearance();
  return useContext(TabClipsBottom) ? 16 : Math.max(undocked, clearance + 16);
}

type MobileTabScreenProps = {
  children: ReactNode;
  preferNavigatorTopInset?: boolean;
  avoidBottomTabs?: boolean;
  testID?: string;
};

export function MobileTabScreen({
  children,
  preferNavigatorTopInset,
  avoidBottomTabs = false,
  testID,
}: MobileTabScreenProps) {
  const { top, right, left } = useSafeAreaInsets();
  const navigatorTop = useContext(MobileTabTopInsetContext);
  const { surfaces } = useMobileTheme();
  const report = useContext(ReportTabInsets);
  const paddingTop = preferNavigatorTopInset
    ? Math.max(navigatorTop ?? 0, top)
    : top;

  // Let UIKit's own tab provider inset the viewport in the same native
  // transaction as its rail. JS measurements are for out-of-tree overlays.
  const bounded = useBoundedViewport();
  // Keep the original glass underlay on tall phones. Their scrollers
  // reserve the player's clearance at the tail, not across the viewport.
  const overlayHeight = useTabOverlayHeight(navigatorTop === null);
  const dockHeight = bounded ? overlayHeight : 0;
  const clipsBottom = bounded && (dockHeight > 0 || avoidBottomTabs);
  const windowInsets = useMobileWindowInsets();
  const ios = Platform.OS === "ios" && report !== null;
  if (ios && navigatorTop !== null) {
    return (
      <SafeAreaView
        testID={testID}
        edges={clipsBottom ? undefined : ["top", "left", "right"]}
        style={[styles.root, surfaces.page, { paddingBottom: dockHeight }]}
      >
        <TabClipsBottom.Provider value={clipsBottom}>
          <TabContentView style={[styles.root, dockHeight > 0 && styles.clipToDock]}>
            {children}
          </TabContentView>
        </TabClipsBottom.Provider>
        <FocusedTabInsets />
      </SafeAreaView>
    );
  }
  const pane = ios ? windowInsets : { left, right, top: paddingTop, bottom: 0 };
  return (
    <View
      testID={testID}
      style={[
        styles.root,
        surfaces.page,
        getSafeSidePadding(pane),
        {
          paddingTop: pane.top,
          paddingBottom: dockHeight + (ios && clipsBottom ? pane.bottom : 0),
        },
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  clipToDock: { overflow: "hidden" },
  root: {
    flex: 1,
    paddingBottom: 0,
  },
});
