import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AccessibilityInfo,
  Animated,
  I18nManager,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import type { LucideIcon } from "lucide-react-native";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import type { PodcastTopTab } from "./podcastHomeHelpers";

type Tab = { key: PodcastTopTab; label: string; Icon: LucideIcon };

/** Native paging keeps drag/settle motion off the JS thread. Pages retain their lists. */
export function PodcastTabPager({
  tabs,
  activeTab,
  onTabChange,
  renderPage,
}: {
  tabs: Tab[];
  activeTab: PodcastTopTab;
  onTabChange: (tab: PodcastTopTab) => void;
  renderPage: (tab: PodcastTopTab) => ReactNode;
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
  const [tabViewportWidth, setTabViewportWidth] = useState(windowWidth);
  const [tabLayouts, setTabLayouts] = useState<
    Record<string, { x: number; width: number }>
  >({});
  const [visited, setVisited] = useState(() => new Set([activeTab]));
  const pager = useRef<ScrollView>(null);
  const tabBar = useRef<ScrollView>(null);
  const scrollX = useRef(new Animated.Value(selectedIndex * width)).current;
  const initialOffset = useRef({ x: selectedIndex * width, y: 0 }).current;
  const pendingIndex = useRef<number | null>(null);
  const previousWidth = useRef(width);

  useEffect(() => {
    setVisited((previous) =>
      previous.has(activeTab) ? previous : new Set([...previous, activeTab]),
    );
    pendingIndex.current = selectedIndex;
    const resized = previousWidth.current !== width;
    previousWidth.current = width;
    pager.current?.scrollTo({
      x: selectedIndex * width,
      animated: !resized && !reducedMotion,
    });
    if (resized || reducedMotion) scrollX.setValue(selectedIndex * width);
  }, [activeTab, selectedIndex, width, reducedMotion, scrollX]);

  useEffect(() => {
    const layout = tabLayouts[activeTab];
    if (!layout) return;
    tabBar.current?.scrollTo({
      x: Math.max(0, layout.x + layout.width / 2 - tabViewportWidth / 2),
      animated: !reducedMotion,
    });
  }, [activeTab, tabLayouts, tabViewportWidth, reducedMotion]);

  const layouts = physicalTabs.map((tab) => tabLayouts[tab.key]);
  const indicatorReady = width > 0 && layouts.every(Boolean);
  const inputRange = physicalTabs.map((_, index) => index * width);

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
        testID="podcast-tab-strip"
      >
        {physicalTabs.map(({ key, label, Icon }) => {
          const selected = key === activeTab;
          return (
            <Pressable
              key={key}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              accessibilityLabel={label}
              testID={`podcast-tab-${key}`}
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
              onPress={() => onTabChange(key)}
              style={[
                styles.tab,
                { flexDirection: rtl ? "row-reverse" : "row" },
              ]}
            >
              <Icon
                size={14}
                color={selected ? colors.text.primary : colors.text.muted}
              />
              <Text
                style={[
                  styles.label,
                  { color: selected ? colors.text.primary : colors.text.muted },
                ]}
              >
                {label}
              </Text>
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
        testID="podcast-tab-viewport"
        style={styles.viewport}
        onLayout={(event) => {
          if (event.nativeEvent.layout.width > 0)
            setWidth(event.nativeEvent.layout.width);
        }}
      >
        <Animated.ScrollView
          ref={pager}
          testID="podcast-tab-pager"
          horizontal
          pagingEnabled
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
          onScroll={Animated.event(
            [{ nativeEvent: { contentOffset: { x: scrollX } } }],
            { useNativeDriver: true },
          )}
          onScrollBeginDrag={() => {
            pendingIndex.current = null;
          }}
          onMomentumScrollEnd={(event) => {
            const index = Math.max(
              0,
              Math.min(
                tabs.length - 1,
                Math.round(event.nativeEvent.contentOffset.x / width),
              ),
            );
            if (pendingIndex.current !== null && pendingIndex.current !== index)
              return;
            pendingIndex.current = null;
            const tab = physicalTabs[index]?.key;
            if (tab && tab !== activeTab) onTabChange(tab);
          }}
        >
          {physicalTabs.map((tab, index) => (
            <View
              key={tab.key}
              testID={`podcast-tab-page-${tab.key}`}
              collapsable={false}
              style={[styles.page, { width, direction: rtl ? "rtl" : "ltr" }]}
              accessibilityElementsHidden={tab.key !== activeTab}
              importantForAccessibility={
                tab.key === activeTab ? "auto" : "no-hide-descendants"
              }
              pointerEvents={tab.key === activeTab ? "auto" : "none"}
            >
              {visited.has(tab.key) || Math.abs(index - selectedIndex) <= 1
                ? renderPage(tab.key)
                : null}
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
  tab: { alignItems: "center", gap: 6, paddingHorizontal: 12, minHeight: 44 },
  label: { fontSize: 11, fontWeight: "700", textTransform: "uppercase" },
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
  page: { height: "100%" },
});
