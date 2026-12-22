import { useCallback, useEffect, useRef, useState } from "react";
import {
  ScrollView,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
} from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import type { StandaloneLookupState } from "@noquitlingo/shared";
import type { MobileTopTabLayout } from "../../components/ui/MobileTopTabPager";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";
import {
  StandaloneDictionaryResults,
  type StandaloneDictionarySelection,
} from "./StandaloneDictionaryResults";
import { StandaloneExplanationPager } from "./StandaloneExplanationPager";

type Props = {
  state: StandaloneLookupState;
  showDictionary: boolean;
  queryLabel?: string;
  onRequestDetail: () => void;
  onRetryExplanation: () => void;
  onLookup: (word: string) => void;
  onRetryDictionary: () => void;
  onRetire: () => void;
};

/** One vertical flow: the header scrolls away before dictionary content, and
 * returns only after the entry reaches its top. Native entries retain their
 * existing parent/WebView handoff; structured entries need no nested scroller. */
export function StandaloneLookupResults({
  state,
  showDictionary,
  queryLabel,
  onRequestDetail,
  onRetryExplanation,
  onLookup,
  onRetryDictionary,
  onRetire,
}: Props) {
  const styles = useThemedStyles(themedStyles);
  const { height: windowHeight } = useWindowDimensions();
  const [measuredHeight, setMeasuredHeight] = useState(0);
  const viewportHeight = measuredHeight || windowHeight;
  const [activeSource, setActiveSource] =
    useState<StandaloneDictionarySelection>({
      id: null,
      native: false,
    });
  const outer = useRef<ScrollView>(null);
  const selected = useRef(activeSource);
  const offset = useRef(0);
  const headerHeight = useRef(0);
  const contentHeight = useRef(0);
  const viewport = useRef(viewportHeight);
  viewport.current = viewportHeight;
  const structuredOffsets = useRef(new Map<string, number>());
  const nativeOffsets = useRef(new Map<string, number>());
  const pendingOffset = useRef<number | null>(null);
  const restoreFrame = useRef<number | null>(null);

  const cancelRestore = useCallback(() => {
    pendingOffset.current = null;
    if (restoreFrame.current !== null) {
      cancelAnimationFrame(restoreFrame.current);
      restoreFrame.current = null;
    }
  }, []);
  useEffect(() => cancelRestore, [cancelRestore]);

  const restore = useCallback((next: number) => {
    pendingOffset.current = Math.max(0, next);
    if (restoreFrame.current !== null) return;
    // Wait for the selected page's intrinsic height and native scroll range.
    restoreFrame.current = requestAnimationFrame(() => {
      restoreFrame.current = requestAnimationFrame(() => {
        restoreFrame.current = null;
        const target = pendingOffset.current;
        if (target === null) return;
        const y = Math.min(
          target,
          Math.max(0, contentHeight.current - viewport.current),
        );
        // If a newly selected page has not laid out fully, retry when its
        // content extent arrives. Any new touch cancels that pending restore.
        if (y >= target - 1) pendingOffset.current = null;
        offset.current = y;
        outer.current?.scrollTo({ y, animated: false });
      });
    });
  }, []);

  const changeSource = useCallback(
    (next: StandaloneDictionarySelection) => {
      const previous = selected.current;
      if (previous.id === next.id && previous.native === next.native) return;
      if (previous.id && !previous.native) {
        structuredOffsets.current.set(
          previous.id,
          Math.max(0, offset.current - headerHeight.current),
        );
      }
      const headerOffset = Math.min(offset.current, headerHeight.current);
      const depth = next.id
        ? next.native
          ? (nativeOffsets.current.get(next.id) ?? 0)
          : (structuredOffsets.current.get(next.id) ?? 0)
        : 0;
      selected.current = next;
      setActiveSource(next);
      restore(
        depth > 0
          ? headerHeight.current + (next.native ? 0 : depth)
          : headerOffset,
      );
    },
    [restore],
  );

  const trackNative = useCallback(
    (sourceId: string, y: number) => {
      nativeOffsets.current.set(sourceId, y);
      if (
        selected.current.id === sourceId &&
        selected.current.native &&
        y > 1 &&
        offset.current < headerHeight.current - 1
      ) {
        restore(headerHeight.current);
      }
    },
    [restore],
  );

  const trackScroll = useCallback((event: NativeScrollEvent) => {
    const y = Math.max(0, event.contentOffset.y);
    offset.current = y;
    const source = selected.current;
    if (source.id && !source.native && pendingOffset.current === null) {
      structuredOffsets.current.set(
        source.id,
        Math.max(0, y - headerHeight.current),
      );
    }
  }, []);

  useEffect(() => {
    if (!showDictionary) {
      selected.current = { id: null, native: false };
      setActiveSource(selected.current);
      restore(0);
    }
  }, [restore, showDictionary]);

  const renderLayout = ({
    tabBar,
    viewport: pages,
    scrollGesture,
  }: MobileTopTabLayout) => (
    <GestureDetector gesture={scrollGesture}>
      <ScrollView
        ref={outer}
        style={styles.root}
        contentContainerStyle={styles.flow}
        nestedScrollEnabled
        removeClippedSubviews={false}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        bounces={false}
        // A native entry already splits its gesture between this parent and its
        // document. Letting the parent also intercept would consume it twice.
        scrollEnabled={!activeSource.native}
        stickyHeaderIndices={showDictionary ? [1] : undefined}
        onTouchStart={cancelRestore}
        onScrollBeginDrag={cancelRestore}
        onScroll={({ nativeEvent }) => trackScroll(nativeEvent)}
        onScrollEndDrag={({ nativeEvent }) => trackScroll(nativeEvent)}
        onMomentumScrollEnd={({ nativeEvent }) => trackScroll(nativeEvent)}
        scrollEventThrottle={16}
        onContentSizeChange={(_width, height) => {
          contentHeight.current = height;
          if (pendingOffset.current !== null) restore(pendingOffset.current);
        }}
      >
        <View
          collapsable={false}
          onLayout={({ nativeEvent }) => {
            const previous = headerHeight.current;
            const next = Math.ceil(nativeEvent.layout.height);
            if (previous === next) return;
            headerHeight.current = next;
            const source = selected.current;
            const nativeAwayFromTop = Boolean(
              source.native &&
              source.id &&
              (nativeOffsets.current.get(source.id) ?? 0) > 1,
            );
            if (
              showDictionary &&
              ((previous > 0 && offset.current >= previous - 1) ||
                nativeAwayFromTop)
            ) {
              restore(next + Math.max(0, offset.current - previous));
            }
          }}
        >
          {state.mode === "explain" && (
            <StandaloneExplanationPager
              key={`explanation:${state.epoch}`}
              state={state}
              onRequestDetail={onRequestDetail}
              onRetry={onRetryExplanation}
              availableHeight={viewportHeight}
              parentScrollGesture={scrollGesture}
              style={showDictionary ? styles.sharedExplanation : undefined}
              queryLabel={queryLabel}
            />
          )}
        </View>
        <View style={styles.sourceBar}>{tabBar}</View>
        {pages}
      </ScrollView>
    </GestureDetector>
  );

  return (
    <View
      style={styles.root}
      onLayout={({ nativeEvent }) =>
        setMeasuredHeight(nativeEvent.layout.height)
      }
    >
      <StandaloneDictionaryResults
        state={state}
        showDictionary={showDictionary}
        availableHeight={viewportHeight}
        onLookup={onLookup}
        onRetry={onRetryDictionary}
        onRetire={onRetire}
        onActiveSourceChange={changeSource}
        onNativeScroll={trackNative}
        onInteractionStart={cancelRestore}
        renderLayout={renderLayout}
      />
    </View>
  );
}

const themedStyles = createThemedStyles(({ colors }) => ({
  root: { flex: 1, minHeight: 0 },
  flow: { flexGrow: 1 },
  sourceBar: { backgroundColor: colors.surface.canvas },
  sharedExplanation: {
    borderBottomWidth: 1,
    borderBottomColor: colors.border.default,
  },
}));
