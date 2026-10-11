import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AccessibilityInfo,
  Animated,
  I18nManager,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import {
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useScrollOffset,
  useSharedValue,
} from "react-native-reanimated";
import type { LucideIcon } from "lucide-react-native";
import { useMobileTheme } from "../../theme/mobileThemeContext";

export type MobileTopTab = {
  key: string;
  label: string;
  Icon: LucideIcon;
};
type Tab = MobileTopTab;
type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;
type Motion =
  | { kind: "idle" }
  | { kind: "dragging" | "settling"; startedAt: number }
  | { kind: "command"; target: number };

// Tab measurements/scroll geometry must not rebuild the page's list tree.
const PageBody = memo(function PageBody({
  tab,
  renderPage,
}: {
  tab: string;
  renderPage: (tab: string) => ReactNode;
}) {
  return <>{renderPage(tab)}</>;
});

// Paint follows native scroll position, not the later settled React selection.
// Keep text/SVG colors static and animate their primary-color overlays together.
// Native-driven Text color can remain at its mount value on iOS; view opacity
// follows the native scroll without per-frame JS updates or delayed React state.
const TabLabel = memo(function TabLabel({
  tab: { key, label, Icon },
  index,
  pageWidth,
  scrollX,
  testIDPrefix,
}: {
  tab: Tab;
  index: number;
  pageWidth: number;
  scrollX: Animated.Value;
  testIDPrefix: string;
}) {
  const { colors } = useMobileTheme();
  const weight = useMemo(
    () =>
      scrollX.interpolate({
        inputRange: [
          (index - 1) * pageWidth,
          index * pageWidth,
          (index + 1) * pageWidth,
        ],
        outputRange: [0, 1, 0],
        extrapolate: "clamp",
      }),
    [index, pageWidth, scrollX],
  );
  return (
    <>
      <View
        style={styles.icon}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Icon size={14} color={colors.text.muted} />
        <Animated.View
          testID={`${testIDPrefix}-tab-${key}-highlight`}
          style={[StyleSheet.absoluteFill, { opacity: weight }]}
        >
          <Icon size={14} color={colors.text.primary} />
        </Animated.View>
      </View>
      <View>
        <Text
          testID={`${testIDPrefix}-tab-${key}-label`}
          style={[styles.label, { color: colors.text.muted }]}
        >
          {label}
        </Text>
        <Animated.View
          testID={`${testIDPrefix}-tab-${key}-label-highlight`}
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[StyleSheet.absoluteFill, { opacity: weight }]}
        >
          <Text style={[styles.label, { color: colors.text.primary }]}>
            {label}
          </Text>
        </Animated.View>
      </View>
    </>
  );
});

/** Native scroll owns gestures; only taps/external navigation issue scroll commands. */
export function MobileTopTabPager({
  tabs,
  activeTab,
  mountAllPages = false,
  navigationRequest,
  onTabChange,
  renderPage,
  testIDPrefix,
}: {
  tabs: readonly Tab[];
  activeTab: string;
  mountAllPages?: boolean;
  navigationRequest?: { tab: string };
  onTabChange: (tab: string) => void;
  renderPage: (tab: string) => ReactNode;
  testIDPrefix: string;
}) {
  const { colors } = useMobileTheme();
  const [reducedMotion, setReducedMotion] = useState(false);
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (active) setReducedMotion(value);
    });
    const subscription = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReducedMotion,
    );
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);
  const rtl = I18nManager.isRTL;
  const physicalTabs = useMemo(
    () => (rtl ? [...tabs].reverse() : tabs),
    [rtl, tabs],
  );
  const selectedIndex = Math.max(
    0,
    physicalTabs.findIndex((tab) => tab.key === activeTab),
  );
  const { width: windowWidth } = useWindowDimensions();
  const [width, setWidth] = useState(windowWidth);
  const [tabViewportWidth, setTabViewportWidth] = useState(0);
  const [tabContentWidth, setTabContentWidth] = useState(0);
  const [tabLayouts, setTabLayouts] = useState<
    Record<string, { x: number; width: number }>
  >({});
  const mountedTabs = useRef(new Set<string>());
  physicalTabs.forEach((tab, index) => {
    if (mountAllPages || Math.abs(index - selectedIndex) <= 1) {
      mountedTabs.current.add(tab.key);
    }
  });
  const pager = useAnimatedRef<ScrollView>();
  const tabBar = useAnimatedRef<ScrollView>();
  const nativeOffset = useSharedValue(selectedIndex * width);
  useScrollOffset(pager, nativeOffset);
  const scrollX = useRef(new Animated.Value(selectedIndex * width)).current;
  const initialOffset = useRef({ x: selectedIndex * width, y: 0 }).current;
  const requestedIndex = useRef(selectedIndex);
  const motion = useRef<Motion>({ kind: "idle" });
  const previousWidth = useRef(width);
  const lastNavigationRequest = useRef(navigationRequest);
  const latest = useRef({ activeTab, onTabChange, physicalTabs });
  useLayoutEffect(() => {
    latest.current = { activeTab, onTabChange, physicalTabs };
  }, [activeTab, onTabChange, physicalTabs]);

  const requestPage = useCallback(
    (index: number, animate: boolean) => {
      requestedIndex.current = index;
      const animated = animate && !reducedMotion;
      // Set ownership BEFORE dispatch: late settle events cannot publish another tab.
      motion.current = animated
        ? { kind: "command", target: index }
        : { kind: "idle" };
      pager.current?.scrollTo({ x: index * width, animated });
      if (!animated) scrollX.setValue(index * width);
    },
    [width, reducedMotion, scrollX, pager],
  );

  const tabKeys = physicalTabs.map((tab) => tab.key).join("|");
  const previousTabKeys = useRef(tabKeys);
  useLayoutEffect(() => {
    if (previousTabKeys.current === tabKeys) return;
    previousTabKeys.current = tabKeys;
    // Adding/removing a feature can change physical indices, especially in RTL.
    // Keep retained pages mounted, but retire any motion in the old geometry.
    requestPage(selectedIndex, false);
  }, [tabKeys, selectedIndex, requestPage]);

  useEffect(() => {
    const resized = previousWidth.current !== width;
    previousWidth.current = width;
    // Selected props acknowledge native motion; they are NEVER scroll commands.
    // A delayed React commit must not pull a newer gesture back to an older page.
    if (resized) requestPage(requestedIndex.current, false);
  }, [width, requestPage]);

  useEffect(() => {
    if (lastNavigationRequest.current === navigationRequest) return;
    lastNavigationRequest.current = navigationRequest;
    if (!navigationRequest) return;
    const index = physicalTabs.findIndex(
      (tab) => tab.key === navigationRequest.tab,
    );
    if (index >= 0) requestPage(index, true);
  }, [navigationRequest, physicalTabs, requestPage]);

  const settle = useCallback(
    (event: ScrollEvent) => {
      const owner = motion.current;
      if (owner.kind === "idle" || owner.kind === "dragging") return;
      const offset = event.nativeEvent.contentOffset.x;
      const index = Math.max(
        0,
        Math.min(
          latest.current.physicalTabs.length - 1,
          Math.round(offset / width),
        ),
      );
      // Do not round an interrupted, mid-page scroll into a new selection.
      if (Math.abs(offset - index * width) > 2) return;
      if (owner.kind === "command") {
        if (owner.target === index) motion.current = { kind: "idle" };
        return;
      }
      if (event.timeStamp && event.timeStamp < owner.startedAt) return;
      motion.current = { kind: "idle" };
      const previousIndex = requestedIndex.current;
      requestedIndex.current = index;
      const tab = latest.current.physicalTabs[index]?.key;
      // React can still show A while native has already settled A→B→A.
      // Comparing against that stale prop would drop the return-to-A update.
      if (tab && index !== previousIndex) latest.current.onTabChange(tab);
    },
    [width],
  );

  const layouts = physicalTabs.map((tab) => tabLayouts[tab.key]);
  const indicatorReady = width > 0 && layouts.every(Boolean);
  const inputRange = physicalTabs.map((_, index) => index * width);
  const tabCenters = useMemo(
    () =>
      physicalTabs.map((tab) => {
        const layout = tabLayouts[tab.key];
        return layout ? layout.x + layout.width / 2 : null;
      }),
    [physicalTabs, tabLayouts],
  );
  // Center from the native offset, not a JS momentum callback or React effect.
  // Cold page mounting must not leave the moving highlight outside the strip.
  useAnimatedReaction(
    () => {
      if (
        !width ||
        !tabViewportWidth ||
        !tabContentWidth ||
        tabCenters.some((center) => center === null)
      )
        return null;
      const position = Math.max(
        0,
        Math.min(tabCenters.length - 1, nativeOffset.value / width),
      );
      const left = Math.floor(position);
      const right = Math.min(left + 1, tabCenters.length - 1);
      const center =
        tabCenters[left]! +
        (tabCenters[right]! - tabCenters[left]!) * (position - left);
      return Math.max(
        0,
        Math.min(
          tabContentWidth - tabViewportWidth,
          center - tabViewportWidth / 2,
        ),
      );
    },
    (offset, previous) => {
      if (offset !== null && offset !== previous)
        scrollTo(tabBar, offset, 0, false);
    },
  );
  const scrollEvent = useMemo(
    () =>
      Animated.event([{ nativeEvent: { contentOffset: { x: scrollX } } }], {
        useNativeDriver: true,
      }),
    [scrollX],
  );

  return (
    <View style={styles.root}>
      <ScrollView
        ref={tabBar}
        horizontal
        style={styles.tabBar}
        contentContainerStyle={styles.tabContent}
        showsHorizontalScrollIndicator={false}
        onLayout={(event) =>
          setTabViewportWidth(event.nativeEvent.layout.width)
        }
        onContentSizeChange={(contentWidth) => setTabContentWidth(contentWidth)}
        testID={`${testIDPrefix}-tab-strip`}
      >
        {physicalTabs.map((tab, index) => {
          const { key, label } = tab;
          const selected = key === activeTab;
          return (
            <Pressable
              key={key}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              accessibilityLabel={label}
              testID={`${testIDPrefix}-tab-${key}`}
              onLayout={({ nativeEvent: { layout } }) =>
                setTabLayouts((previous) => {
                  const old = previous[key];
                  return old?.x === layout.x && old.width === layout.width
                    ? previous
                    : {
                        ...previous,
                        [key]: { x: layout.x, width: layout.width },
                      };
                })
              }
              onPress={() => {
                requestPage(index, true);
                // Even a tap on the committed tab must cancel an uncommitted
                // selection from an earlier swipe/tap.
                onTabChange(key);
              }}
              style={[
                styles.tab,
                { flexDirection: rtl ? "row-reverse" : "row" },
              ]}
            >
              <TabLabel
                tab={tab}
                index={index}
                pageWidth={width}
                scrollX={scrollX}
                testIDPrefix={testIDPrefix}
              />
            </Pressable>
          );
        })}
        {indicatorReady ? (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.indicator,
              {
                backgroundColor: colors.action.primaryBg,
                transform: [
                  {
                    translateX: scrollX.interpolate({
                      inputRange,
                      outputRange: layouts.map((layout) => layout.x),
                      extrapolate: "clamp",
                    }),
                  },
                  {
                    scaleX: scrollX.interpolate({
                      inputRange,
                      outputRange: layouts.map((layout) => layout.width),
                      extrapolate: "clamp",
                    }),
                  },
                ],
              },
            ]}
          />
        ) : null}
      </ScrollView>
      <View
        testID={`${testIDPrefix}-tab-viewport`}
        style={styles.viewport}
        onLayout={(event) => {
          if (event.nativeEvent.layout.width > 0)
            setWidth(event.nativeEvent.layout.width);
        }}
      >
        <Animated.ScrollView
          ref={pager}
          testID={`${testIDPrefix}-tab-pager`}
          horizontal
          pagingEnabled
          // Keep native distance/velocity qualification, with inertia between
          // "fast" and "normal" so deliberate short swipes need less force.
          decelerationRate={Platform.OS === "ios" ? 0.996 : 0.975}
          nestedScrollEnabled
          directionalLockEnabled
          bounces={false}
          showsHorizontalScrollIndicator={false}
          removeClippedSubviews={false}
          keyboardShouldPersistTaps="handled"
          contentOffset={initialOffset}
          style={styles.pager}
          contentContainerStyle={styles.pages}
          scrollEventThrottle={16}
          onScroll={scrollEvent}
          onScrollBeginDrag={(event) => {
            motion.current = {
              kind: "dragging",
              startedAt: event.timeStamp ?? 0,
            };
          }}
          onScrollEndDrag={(event) => {
            const owner = motion.current;
            if (owner.kind !== "dragging") return;
            motion.current = { kind: "settling", startedAt: owner.startedAt };
            // A stationary release exactly on a page may have no momentum callback.
            if (event.nativeEvent.velocity?.x === 0) settle(event);
          }}
          onMomentumScrollEnd={settle}
        >
          {physicalTabs.map((tab) => (
            <View
              key={tab.key}
              testID={`${testIDPrefix}-tab-page-${tab.key}`}
              collapsable={false}
              style={[styles.page, { width, direction: rtl ? "rtl" : "ltr" }]}
              accessibilityElementsHidden={tab.key !== activeTab}
              importantForAccessibility={
                tab.key === activeTab ? "auto" : "no-hide-descendants"
              }
              pointerEvents={tab.key === activeTab ? "auto" : "none"}
            >
              {mountedTabs.current.has(tab.key) ? (
                <PageBody tab={tab.key} renderPage={renderPage} />
              ) : null}
            </View>
          ))}
        </Animated.ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  tabBar: { flexGrow: 0, direction: "ltr", marginHorizontal: 16 },
  tabContent: { flexDirection: "row", direction: "ltr" },
  tab: {
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    minHeight: 44,
    flexShrink: 0,
  },
  icon: { width: 14, height: 14 },
  label: { fontSize: 12, fontWeight: "700" },
  indicator: {
    position: "absolute",
    left: 0,
    bottom: 0,
    width: 1,
    height: 2,
    transformOrigin: "left center",
  },
  viewport: { flex: 1, overflow: "hidden" },
  pager: { flex: 1, direction: "ltr" },
  pages: { flexDirection: "row", direction: "ltr" },
  page: { height: "100%", flexShrink: 0 },
});
