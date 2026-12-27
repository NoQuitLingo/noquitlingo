import { useI18n } from "@noquitlingo/i18n/react";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AccessibilityInfo,
  I18nManager,
  Platform,
  type LayoutChangeEvent,
  Pressable,
  ScrollView,
  StyleSheet,
  Dimensions,
  View,
  type ViewStyle,
} from "react-native";
import { ChromeFontScale, ChromeText as Text } from "./ChromeText";
import {
  Gesture,
  GestureDetector,
  type NativeGesture,
  type PanGesture,
} from "react-native-gesture-handler";
import Animated, {
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { LucideIcon } from "lucide-react-native";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { useMobileTopTabMotion } from "./useMobileTopTabMotion";

export type MobileTopTab = {
  key: string;
  label: string;
  Icon?: LucideIcon;
  testID?: string;
  accessibilityHint?: string;
  busy?: boolean;
};
type Tab = MobileTopTab;
export type MobileTopTabLayout = {
  tabBar: ReactNode;
  viewport: ReactNode;
  scrollGesture: NativeGesture;
};

// Tab measurements/scroll geometry must not rebuild the page's list tree.
const PageBody = memo(function PageBody({
  tab,
  renderPage,
  minimumHeight,
  swipeGesture,
}: {
  tab: string;
  renderPage: (
    tab: string,
    minimumHeight?: number,
    swipeGesture?: PanGesture,
  ) => ReactNode;
  minimumHeight?: number;
  swipeGesture: PanGesture;
}) {
  return <>{renderPage(tab, minimumHeight, swipeGesture)}</>;
});

// Keep text/SVG colors static and animate their primary-color overlays together.
// Native-driven Text color can remain at its mount value on iOS; view opacity
// follows UI-thread motion without per-frame JS updates or delayed React state.
const TabLabel = memo(function TabLabel({
  tab: { key, label, Icon },
  index,
  position,
  testIDPrefix,
}: {
  tab: Tab;
  index: number;
  position?: SharedValue<number>;
  testIDPrefix: string;
}) {
  const { colors } = useMobileTheme();
  const labelScale = Icon && Platform.OS === "ios" ? 2.5 : undefined;
  const highlightStyle = useAnimatedStyle(() => ({
    opacity: position ? Math.max(0, 1 - Math.abs(position.value - index)) : 0,
  }));
  return (
    <>
      {Icon ? (
        <View
          style={styles.icon}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Icon size={14} color={colors.text.muted} />
          <Animated.View
            testID={`${testIDPrefix}-tab-${key}-highlight`}
            style={[StyleSheet.absoluteFill, highlightStyle]}
          >
            <Icon size={14} color={colors.text.primary} />
          </Animated.View>
        </View>
      ) : null}
      <View>
        <Text
          testID={`${testIDPrefix}-tab-${key}-label`}
          maxFontSizeMultiplier={labelScale}
          style={[styles.label, { color: colors.text.muted }]}
        >
          {label}
        </Text>
        <Animated.View
          testID={`${testIDPrefix}-tab-${key}-label-highlight`}
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[StyleSheet.absoluteFill, highlightStyle]}
        >
          <Text
            maxFontSizeMultiplier={labelScale}
            style={[styles.label, { color: colors.text.primary }]}
          >
            {label}
          </Text>
        </Animated.View>
      </View>
    </>
  );
});

// Trade padding for label space before making an enlarged tab strip
// scroll. Keep full-size type and minimum hit areas in every locale.
function useCompactTabSpacing() {
  const scale = useContext(ChromeFontScale);
  return Platform.OS === "ios" && scale > 1.6;
}

export function MobileTopTabButton({
  tab,
  index,
  position,
  selected,
  rtl,
  onPress,
  onLayout,
  testIDPrefix,
}: {
  tab: MobileTopTab;
  index: number;
  position?: SharedValue<number>;
  selected: boolean;
  rtl: boolean;
  onPress: () => void;
  onLayout?: (event: LayoutChangeEvent) => void;
  testIDPrefix: string;
}) {
  const compact = useCompactTabSpacing();
  return (
    <Pressable
      accessible
      accessibilityRole="tab"
      accessibilityState={{ selected, busy: tab.busy }}
      accessibilityLabel={tab.label}
      accessibilityHint={tab.accessibilityHint}
      testID={tab.testID ?? `${testIDPrefix}-tab-${tab.key}`}
      onLayout={onLayout}
      onPress={onPress}
      style={[
        styles.tab,
        compact && styles.compactTab,
        { flexDirection: rtl ? "row-reverse" : "row" },
      ]}
    >
      <TabLabel
        tab={tab}
        index={index}
        position={position}
        testIDPrefix={testIDPrefix}
      />
    </Pressable>
  );
}

export function MobileTopTabIndicator({
  layouts,
  position,
  scrollOffset,
  color,
  testID,
}: {
  layouts: { x: number; width: number }[];
  position: SharedValue<number>;
  scrollOffset: SharedValue<number>;
  color: string;
  testID: string;
}) {
  const animatedStyle = useAnimatedStyle<ViewStyle>(() => {
    const page = Math.max(0, Math.min(layouts.length - 1, position.value));
    const left = Math.floor(page);
    const right = Math.min(left + 1, layouts.length - 1);
    const fraction = page - left;
    const leftCenter = layouts[left].x + layouts[left].width / 2;
    const rightCenter = layouts[right].x + layouts[right].width / 2;
    const width =
      layouts[left].width +
      (layouts[right].width - layouts[left].width) * fraction;
    return {
      transform: [
        {
          translateX:
            leftCenter +
            (rightCenter - leftCenter) * fraction -
            scrollOffset.value -
            0.5,
        },
        {
          // Width and position must share the same progress, including when a
          // new swipe interrupts settling. A second animation would lag behind.
          scaleX: width,
        },
      ] as const,
    };
  });
  return (
    <Animated.View
      testID={testID}
      pointerEvents="none"
      style={[styles.indicator, { backgroundColor: color }, animatedStyle]}
    />
  );
}

/** Dragging and spring settling share one UI-thread position. */
export function MobileTopTabPager({
  tabs,
  activeTab,
  mountAllPages = false,
  mountAdjacentPages = true,
  navigationRequest,
  onTabChange,
  onTabSettled,
  onVisibleTabsChange,
  renderPage,
  testIDPrefix,
  onTouchesDown,
  tabBarAccessory,
  availableHeight,
  renderLayout,
}: {
  tabs: readonly Tab[];
  activeTab: string;
  mountAllPages?: boolean;
  /** Otherwise create bodies only when selected or actually exposed by a swipe. */
  mountAdjacentPages?: boolean;
  navigationRequest?: { tab: string };
  onTabChange: (tab: string) => void;
  /** Reports the visible page after a swipe, tap, or explicit navigation. */
  onTabSettled?: (tab: string) => void;
  /** Includes both sides of a drag or spring, independently of selection. */
  onVisibleTabsChange?: (tabs: string[]) => void;
  renderPage: (
    tab: string,
    minimumHeight?: number,
    swipeGesture?: PanGesture,
  ) => ReactNode;
  testIDPrefix: string;
  onTouchesDown?: Parameters<PanGesture["onTouchesDown"]>[0];
  tabBarAccessory?: ReactNode;
  /** Opt in when an outer vertical flow owns scrolling of natural-height pages. */
  availableHeight?: number;
  renderLayout?: (parts: MobileTopTabLayout) => ReactNode;
}) {
  const { t } = useI18n();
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
  const compact = useCompactTabSpacing();
  const physicalTabs = useMemo(
    () => (rtl ? [...tabs].reverse() : tabs),
    [rtl, tabs],
  );
  const selectedIndex = Math.max(
    0,
    physicalTabs.findIndex((tab) => tab.key === activeTab),
  );
  // After first paint the measured pane, not the raw display, owns motion.
  const [width, setWidth] = useState(() => Dimensions.get("window").width);
  const [tabBarHeight, setTabBarHeight] = useState(44);
  const [pageHeights, setPageHeights] = useState<Record<string, number>>({});
  const contentHeight = availableHeight !== undefined;
  const minimumHeight = contentHeight
    ? Math.max(0, availableHeight - tabBarHeight)
    : undefined;
  const activePageHeight = Math.max(
    minimumHeight ?? 0,
    pageHeights[activeTab] ?? 0,
  );
  const [tabViewportWidth, setTabViewportWidth] = useState(0);
  const [tabContentWidth, setTabContentWidth] = useState(0);
  const [tabLayouts, setTabLayouts] = useState<
    Record<string, { x: number; width: number }>
  >({});
  const mountedTabs = useRef(new Set<string>());
  const [, setMountVersion] = useState(0);
  const live = useRef(false);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  physicalTabs.forEach((tab, index) => {
    if (
      mountAllPages ||
      index === selectedIndex ||
      (mountAdjacentPages && Math.abs(index - selectedIndex) <= 1)
    ) {
      mountedTabs.current.add(tab.key);
    }
  });
  const mountVisiblePages = useCallback(
    (first: number, last: number) => {
      if (!live.current) return;
      let changed = false;
      for (const index of [first, last]) {
        const key = physicalTabs[index]?.key;
        if (key && !mountedTabs.current.has(key)) {
          mountedTabs.current.add(key);
          changed = true;
        }
      }
      if (changed) setMountVersion((version) => version + 1);
      onVisibleTabsChange?.(
        physicalTabs.slice(first, last + 1).map((tab) => tab.key),
      );
    },
    [onVisibleTabsChange, physicalTabs],
  );
  const tabBar = useAnimatedRef<ScrollView>();
  const lastNavigationRequest = useRef(navigationRequest);
  const reportedTab = useRef(activeTab);
  const latest = useRef({ onTabChange, onTabSettled, physicalTabs });
  useLayoutEffect(() => {
    latest.current = { onTabChange, onTabSettled, physicalTabs };
  }, [onTabChange, onTabSettled, physicalTabs]);
  const handleSettled = useCallback((index: number) => {
    const tab = latest.current.physicalTabs[index]?.key;
    if (!tab) return;
    // React may still show A after native has already completed A→B→A.
    if (tab !== reportedTab.current) {
      reportedTab.current = tab;
      latest.current.onTabChange(tab);
    }
    latest.current.onTabSettled?.(tab);
  }, []);
  const { position, requestPage, gesture, animatedStyle, resize } =
    useMobileTopTabMotion({
      initialIndex: selectedIndex,
      width,
      pageCount: physicalTabs.length,
      relativeTrack: Platform.OS === "ios",
      reducedMotion,
      onSettled: handleSettled,
      onTouchesDown,
      gestureTestID: `${testIDPrefix}-page-swipe`,
    });

  // The outer native scroller must wait for horizontal intent to fail rather
  // than cancel the pager while claiming a slightly diagonal drag.
  const scrollGesture = useMemo(
    () => Gesture.Native().requireExternalGestureToFail(gesture),
    [gesture],
  );

  const pageCount = physicalTabs.length;
  const trackExposure =
    Boolean(onVisibleTabsChange) || (!mountAllPages && !mountAdjacentPages);
  // User-driven motion may expose a page before the settled selection reaches
  // React. Mount it at that point, not on app startup or after the spring ends.
  // Notify only when the exposed page interval changes, not on every frame.
  useAnimatedReaction(
    () => {
      if (!trackExposure || pageCount === 0) return -1;
      const page = Math.max(0, Math.min(pageCount - 1, position.value));
      return Math.floor(page) * pageCount + Math.ceil(page);
    },
    (range, previous) => {
      if (range >= 0 && range !== previous) {
        scheduleOnRN(
          mountVisiblePages,
          Math.floor(range / pageCount),
          range % pageCount,
        );
      }
    },
  );

  const tabKeys = physicalTabs.map((tab) => tab.key).join("|");
  const previousTabKeys = useRef(tabKeys);
  useLayoutEffect(() => {
    if (previousTabKeys.current === tabKeys) return;
    previousTabKeys.current = tabKeys;
    // Feature changes alter physical indices, especially in RTL. Retain shelves,
    // but retire any motion in the old geometry.
    reportedTab.current = physicalTabs[selectedIndex]?.key ?? activeTab;
    requestPage(selectedIndex, false);
  }, [tabKeys, selectedIndex, requestPage, physicalTabs, activeTab]);

  const reportCommandSettlement = Boolean(onTabSettled);
  useEffect(() => {
    if (lastNavigationRequest.current === navigationRequest) return;
    lastNavigationRequest.current = navigationRequest;
    if (!navigationRequest) return;
    const index = physicalTabs.findIndex(
      (tab) => tab.key === navigationRequest.tab,
    );
    if (index >= 0) {
      reportedTab.current = navigationRequest.tab;
      requestPage(index, true, reportCommandSettlement);
    }
  }, [navigationRequest, physicalTabs, requestPage, reportCommandSettlement]);

  const layouts = physicalTabs.map((tab) => tabLayouts[tab.key]);
  const indicatorReady = physicalTabs.length > 0 && layouts.every(Boolean);
  const tabCenters = useMemo(
    () =>
      physicalTabs.map((tab) => {
        const layout = tabLayouts[tab.key];
        return layout ? layout.x + layout.width / 2 : null;
      }),
    [physicalTabs, tabLayouts],
  );
  const tabScrollOffset = useSharedValue(0);
  const manuallyScrollingTabs = useSharedValue(false);
  const handleTabScroll = useAnimatedScrollHandler({
    onBeginDrag: (event) => {
      manuallyScrollingTabs.value = true;
      tabScrollOffset.value = event.contentOffset.x;
    },
    onScroll: (event) => {
      // Native scroll events can arrive after a newer pager-driven scrollTo.
      // Only a user's strip drag/momentum may replace the coordinated offset.
      if (manuallyScrollingTabs.value)
        tabScrollOffset.value = event.contentOffset.x;
    },
  });
  // Cold page mounting must not leave the moving highlight outside the strip.
  useAnimatedReaction(
    () => {
      if (
        !tabViewportWidth ||
        !tabContentWidth ||
        !tabCenters.length ||
        tabCenters.some((center) => center === null)
      )
        return null;
      const page = Math.max(0, Math.min(tabCenters.length - 1, position.value));
      const left = Math.floor(page);
      const right = Math.min(left + 1, tabCenters.length - 1);
      const center =
        tabCenters[left]! +
        (tabCenters[right]! - tabCenters[left]!) * (page - left);
      return {
        page,
        viewport: tabViewportWidth,
        offset: Math.max(
          0,
          Math.min(
            tabContentWidth - tabViewportWidth,
            center - tabViewportWidth / 2,
          ),
        ),
      };
    },
    (next, previous) => {
      if (
        next !== null &&
        // A manual strip drag may have moved the selected tab offscreen
        // even when the new calculated destination is still zero.
        (next.page !== previous?.page ||
          next.offset !== previous?.offset ||
          next.viewport !== previous?.viewport)
      ) {
        manuallyScrollingTabs.value = false;
        tabScrollOffset.value = next.offset;
        scrollTo(tabBar, next.offset, 0, false);
      }
    },
  );

  const tabBarContent = (
    <View
      style={[
        styles.tabBar,
        compact && styles.compactBar,
        tabBarAccessory && styles.tabBarWithAccessory,
      ]}
      onLayout={
        contentHeight
          ? ({ nativeEvent }) =>
              setTabBarHeight(Math.ceil(nativeEvent.layout.height))
          : undefined
      }
    >
      <Animated.ScrollView
        ref={tabBar}
        scrollsToTop={false}
        horizontal
        style={[
          styles.tabScroll,
          tabBarAccessory && styles.tabScrollWithAccessory,
        ]}
        contentContainerStyle={[styles.tabContent, rtl && styles.rtlTabContent]}
        showsHorizontalScrollIndicator={false}
        onScroll={handleTabScroll}
        scrollEventThrottle={16}
        onLayout={(event) =>
          setTabViewportWidth(event.nativeEvent.layout.width)
        }
        onContentSizeChange={(contentWidth) => setTabContentWidth(contentWidth)}
        testID={`${testIDPrefix}-tab-strip`}
      >
        {physicalTabs.map((tab, index) => {
          const { key } = tab;
          const selected = key === activeTab;
          return (
            <MobileTopTabButton
              key={key}
              tab={tab}
              index={index}
              position={position}
              selected={selected}
              rtl={rtl}
              testIDPrefix={testIDPrefix}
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
                reportedTab.current = key;
                // A tap on the committed tab also cancels an uncommitted swipe.
                onTabChange(key);
                requestPage(index, true, reportCommandSettlement);
              }}
            />
          );
        })}
      </Animated.ScrollView>
      {tabBarAccessory}
      {/* Keep this outside native scrolling content: Fabric may paint its
            transform one frame after scrollTo, making an inside line recoil. */}
      {indicatorReady ? (
        <MobileTopTabIndicator
          layouts={layouts}
          position={position}
          scrollOffset={tabScrollOffset}
          color={colors.action.primaryBg}
          testID={`${testIDPrefix}-tab-indicator`}
        />
      ) : null}
    </View>
  );
  const viewport = (
    <View
      testID={`${testIDPrefix}-tab-viewport`}
      style={[
        styles.viewport,
        contentHeight && { flex: 0, height: activePageHeight },
      ]}
      removeClippedSubviews={false}
      onLayout={(event) => {
        const next = event.nativeEvent.layout.width;
        if (Platform.OS === "ios") resize(next);
        else if (next > 0) setWidth(next);
      }}
    >
      <GestureDetector gesture={gesture}>
        <Animated.View
          testID={`${testIDPrefix}-tab-pager`}
          removeClippedSubviews={false}
          style={[
            styles.pages,
            contentHeight && styles.contentHeightPages,
            // The viewport can grow before JS receives onLayout. Size the
            // track and each page from the same native bounds as its clip.
            {
              width:
                Platform.OS === "ios"
                  ? `${100 * physicalTabs.length}%`
                  : width * physicalTabs.length,
            },
            contentHeight && { height: activePageHeight },
            animatedStyle,
          ]}
        >
          {physicalTabs.map((tab) => (
            <View
              key={tab.key}
              testID={`${testIDPrefix}-tab-page-${tab.key}`}
              collapsable={false}
              style={[
                styles.page,
                {
                  width:
                    Platform.OS === "ios"
                      ? `${100 / physicalTabs.length}%`
                      : width,
                  direction: rtl ? "rtl" : "ltr",
                },
                contentHeight && styles.contentHeightPage,
              ]}
              onLayout={
                contentHeight
                  ? ({ nativeEvent }) => {
                      const height = Math.ceil(nativeEvent.layout.height);
                      setPageHeights((current) =>
                        current[tab.key] === height
                          ? current
                          : { ...current, [tab.key]: height },
                      );
                    }
                  : undefined
              }
              accessibilityElementsHidden={tab.key !== activeTab}
              importantForAccessibility={
                tab.key === activeTab ? "auto" : "no-hide-descendants"
              }
              pointerEvents={tab.key === activeTab ? "auto" : "none"}
            >
              {mountedTabs.current.has(tab.key) ? (
                <PageBody
                  tab={tab.key}
                  renderPage={renderPage}
                  minimumHeight={minimumHeight}
                  swipeGesture={gesture}
                />
              ) : !mountAllPages && !mountAdjacentPages ? (
                <View
                  style={styles.pendingPage}
                  testID={`${testIDPrefix}-pending-${tab.key}`}
                  accessibilityRole="progressbar"
                  accessibilityLabel={t("common:status.loading")}
                >
                  <Text style={{ color: colors.text.muted }}>
                    {t("common:status.loading")}
                  </Text>
                </View>
              ) : null}
            </View>
          ))}
        </Animated.View>
      </GestureDetector>
    </View>
  );
  return (
    <View
      style={[
        styles.root,
        contentHeight && !renderLayout && styles.contentHeightRoot,
      ]}
    >
      {renderLayout ? (
        renderLayout({ tabBar: tabBarContent, viewport, scrollGesture })
      ) : (
        <>
          {tabBarContent}
          {viewport}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  contentHeightRoot: { flex: 0, flexShrink: 0 },
  contentHeightPages: { flex: 0, alignItems: "flex-start" },
  contentHeightPage: { height: "auto" },
  pendingPage: { flex: 1, alignItems: "center", justifyContent: "center" },
  tabBar: { direction: "ltr", marginHorizontal: 16, overflow: "hidden" },
  compactBar: { marginHorizontal: 6 },
  compactTab: { paddingHorizontal: 8, minWidth: 44 },
  tabScroll: { flexGrow: 0 },
  tabBarWithAccessory: { flexDirection: "row", alignItems: "center" },
  tabScrollWithAccessory: { flexBasis: 0, flexGrow: 1, flexShrink: 1 },
  tabContent: { flexDirection: "row", direction: "ltr" },
  rtlTabContent: { flexGrow: 1, justifyContent: "flex-end" },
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
  },
  viewport: { flex: 1, overflow: "hidden", direction: "ltr" },
  pages: { flex: 1, flexDirection: "row", direction: "ltr" },
  page: { height: "100%", flexShrink: 0 },
});
