import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ScrollView,
  Text,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import {
  Gesture,
  GestureDetector,
  type NativeGesture,
} from "react-native-gesture-handler";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
} from "react-native-reanimated";
import { message, UI_LOCALE_NAME_MESSAGE_KEYS } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { useSettingsStore } from "@noquitlingo/store";
import {
  getActionFailureFeedback,
  type StandaloneLookupState,
} from "@noquitlingo/shared";
import { SimpleMarkdown } from "../../components/SimpleMarkdown";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { useMobileTopTabMotion } from "../../components/ui/useMobileTopTabMotion";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

type Props = {
  state: StandaloneLookupState;
  onRequestDetail: () => void;
  onRetry: () => void;
  style?: StyleProp<ViewStyle>;
  queryLabel?: string;
  availableHeight: number;
  parentScrollGesture?: NativeGesture;
};

type Stage = "brief" | "detail";
const DOTS_HEIGHT = 44;
const isAtEnd = (event: NativeScrollEvent) =>
  event.contentSize.height -
    event.layoutMeasurement.height -
    event.contentOffset.y <=
  8;

/** Two retained pages: committing the second starts its one owned request while
 * UI-thread motion settles. Reading either page never replays a completed call. */
export function StandaloneExplanationPager({
  state,
  onRequestDetail,
  onRetry,
  style,
  queryLabel,
  availableHeight,
  parentScrollGesture,
}: Props) {
  const { t } = useI18n();
  const styles = useThemedStyles(themedStyles);
  const locale = useSettingsStore(
    (settings) => settings.explanationLocale ?? "en-US",
  );
  const reducedMotion = useReducedMotion();
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(0);
  const [briefLayout, setBriefLayout] = useState({
    text: "",
    width: 0,
    height: 0,
  });
  const [queryHeight, setQueryHeight] = useState(0);
  const { height: windowHeight } = useWindowDimensions();
  const usableHeight = availableHeight > 0 ? availableHeight : windowHeight;
  const chromeHeight = DOTS_HEIGHT + (queryLabel ? queryHeight : 0);
  // Detail never sizes itself from streaming content. Only the brief uses its
  // intrinsic inner-view height, avoiding a viewport/content-size feedback loop.
  const expandedHeight = Math.min(
    usableHeight,
    Math.max(usableHeight * 0.5, chromeHeight + 48),
  );
  const briefMeasured =
    briefLayout.text === (state.brief ?? "") && briefLayout.width === width;
  const briefHeight = briefMeasured ? briefLayout.height : 0;
  const hideUnmeasuredBrief = state.briefComplete && !briefMeasured;
  const collapsedHeight = Math.min(
    (briefHeight || 16) + chromeHeight,
    expandedHeight,
  );
  const scrollViews = useRef<Record<Stage, ScrollView | null>>({
    brief: null,
    detail: null,
  });
  const following = useRef({ brief: true, detail: true });
  const interacting = useRef({ brief: false, detail: false });
  const metrics = useRef({
    brief: { content: 0, viewport: 0 },
    detail: { content: 0, viewport: 0 },
  });
  const followFrames = useRef<Record<Stage, number | null>>({
    brief: null,
    detail: null,
  });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      for (const stage of ["brief", "detail"] as const) {
        const frame = followFrames.current[stage];
        if (frame !== null) cancelAnimationFrame(frame);
        followFrames.current[stage] = null;
      }
    };
  }, []);
  const followLatest = useCallback((stage: Stage) => {
    if (
      !alive.current ||
      !following.current[stage] ||
      interacting.current[stage] ||
      followFrames.current[stage] !== null
    )
      return;
    // Coalesce requests without continually postponing them. Wait until the
    // text layout and native scroll extent have both committed.
    followFrames.current[stage] = requestAnimationFrame(() => {
      followFrames.current[stage] = requestAnimationFrame(() => {
        followFrames.current[stage] = null;
        if (
          !alive.current ||
          !following.current[stage] ||
          interacting.current[stage]
        )
          return;
        const { content, viewport } = metrics.current[stage];
        scrollViews.current[stage]?.scrollTo({
          y: Math.max(0, content - viewport),
          animated: false,
        });
      });
    });
  }, []);
  const trackScroll = useCallback((stage: Stage, event: NativeScrollEvent) => {
    const atEnd = isAtEnd(event);
    if (interacting.current[stage]) following.current[stage] = atEnd;
    else if (atEnd) following.current[stage] = true;
  }, []);
  const finishScroll = useCallback(
    (stage: Stage, event: NativeScrollEvent) => {
      interacting.current[stage] = false;
      following.current[stage] = isAtEnd(event);
      followLatest(stage);
    },
    [followLatest],
  );
  const detailRequested = useRef(
    state.detail !== null || state.pendingStage === "detail",
  );
  const onCommitted = useCallback(
    (index: number) => {
      setPage(index);
      if (
        index === 1 &&
        !detailRequested.current &&
        state.briefComplete &&
        state.access === "online"
      ) {
        detailRequested.current = true;
        onRequestDetail();
      }
    },
    [onRequestDetail, state.briefComplete, state.access],
  );
  const { position, gesture, requestPage, animatedStyle } =
    useMobileTopTabMotion({
      initialIndex: 0,
      width,
      pageCount: state.briefComplete ? 2 : 1,
      reducedMotion,
      onSettled: setPage,
      onCommitted,
      gestureTestID: "standalone-explanation-swipe",
      parentScrollGesture,
    });
  const scrollGestures = useMemo(() => {
    const createScrollGesture = () => {
      const scroll = Gesture.Native().requireExternalGestureToFail(gesture);
      // Reading the explanation owns the complete vertical gesture, including
      // at its boundaries. Only dictionary-started drags fold the outer page.
      if (parentScrollGesture)
        scroll.blocksExternalGesture(parentScrollGesture);
      return scroll;
    };
    return { brief: createScrollGesture(), detail: createScrollGesture() };
  }, [gesture, parentScrollGesture]);
  // The footer follows the same page motion, never the streamed text height.
  const frameStyle = useAnimatedStyle(() => {
    const progress = Math.max(0, Math.min(1, position.value));
    return {
      height: collapsedHeight + (expandedHeight - collapsedHeight) * progress,
    };
  });
  const error = useMemo(
    () =>
      state.explanationError
        ? getActionFailureFeedback(state.explanationError, {
            messageDescriptor: message(
              "learning:sentenceStudy.errors.explanationUnavailableMessage",
            ),
          })
        : null,
    [state.explanationError],
  );
  const noticedFailure = useRef<unknown>(null);
  useEffect(() => {
    if (!error) {
      noticedFailure.current = null;
      return;
    }
    if (noticedFailure.current === state.explanationError) return;
    noticedFailure.current = state.explanationError;
    if (error.category === "cancelled") return;
    showNativeNotice({
      message: error.messageDescriptor,
      tone: "warning",
      dedupeKey: `standalone:explanation:${state.epoch}:${state.explanationErrorStage}`,
    });
  }, [error, state.epoch, state.explanationError, state.explanationErrorStage]);
  const accessNotice =
    page === 1 &&
    !state.detail &&
    !state.pendingStage &&
    !error &&
    state.access !== "online"
      ? state.access
      : null;
  const noticedAccess = useRef(new Set<string>());
  useEffect(() => {
    if (!accessNotice || noticedAccess.current.has(accessNotice)) return;
    noticedAccess.current.add(accessNotice);
    showNativeNotice({
      message: message(
        accessNotice === "offline"
          ? "errors:connection.message"
          : "dictionary:lookup.signInForExplanationNotice",
      ),
      tone: "warning",
      dedupeKey: `standalone:explanation-access:${state.epoch}:${accessNotice}`,
    });
  }, [accessNotice, state.epoch]);
  const labels = [
    t(UI_LOCALE_NAME_MESSAGE_KEYS["en-US"]),
    locale === "en-US"
      ? t("dictionary:lookup.moreDetail")
      : t("dictionary:lookup.explainIn", {
          language: t(UI_LOCALE_NAME_MESSAGE_KEYS[locale]),
        }),
  ];

  // Keep one footer outside both scrolling pages. Inward-aligned dots form a
  // compact pair without shrinking or overlapping their 44-point tap targets.
  const dots = (
    <View style={styles.dots} accessibilityRole="tablist">
      {labels.map((label, index) => {
        const disabled = index === 1 && !state.briefComplete;
        return (
          <StyledPressable
            key={index}
            accessibilityRole="tab"
            accessibilityLabel={label}
            accessibilityState={{ selected: page === index, disabled }}
            disabled={disabled}
            onPress={() => {
              if (index !== page) requestPage(index, true);
            }}
            style={[
              styles.dotButton,
              index === 0 ? styles.firstDotButton : styles.secondDotButton,
            ]}
            testID={`standalone-explanation-dot-${index}`}
          >
            <View
              style={[
                styles.dot,
                page === index && styles.selectedDot,
                disabled && styles.disabledDot,
              ]}
            />
          </StyledPressable>
        );
      })}
    </View>
  );

  return (
    <Animated.View style={[styles.root, style, frameStyle]}>
      {queryLabel && (
        <Text
          className="font-sans"
          style={styles.query}
          selectable
          onLayout={(event) =>
            setQueryHeight(Math.ceil(event.nativeEvent.layout.height))
          }
        >
          {queryLabel}
        </Text>
      )}
      <View
        style={styles.viewport}
        onLayout={(event) => {
          const next = event.nativeEvent.layout.width;
          if (next > 0) setWidth(next);
        }}
      >
        <GestureDetector gesture={gesture}>
          <Animated.View
            style={[styles.pages, { width: width * 2 }, animatedStyle]}
          >
            {(["brief", "detail"] as const).map((stage, index) => {
              const text = state[stage];
              const failure =
                state.explanationErrorStage === stage ? error : null;
              return (
                <View
                  key={stage}
                  style={[styles.page, { width }]}
                  pointerEvents={page === index ? "auto" : "none"}
                  accessibilityElementsHidden={page !== index}
                  importantForAccessibility={
                    page === index ? "auto" : "no-hide-descendants"
                  }
                  testID={`standalone-explanation-page-${stage}`}
                >
                  <GestureDetector gesture={scrollGestures[stage]}>
                    <ScrollView
                      ref={(node) => {
                        scrollViews.current[stage] = node;
                      }}
                      style={styles.fill}
                      onContentSizeChange={(_width, height) => {
                        metrics.current[stage].content = height;
                        followLatest(stage);
                      }}
                      onLayout={(event) => {
                        metrics.current[stage].viewport =
                          event.nativeEvent.layout.height;
                        followLatest(stage);
                      }}
                      scrollEventThrottle={16}
                      onScroll={({ nativeEvent }) =>
                        trackScroll(stage, nativeEvent)
                      }
                      onScrollBeginDrag={() => {
                        interacting.current[stage] = true;
                        following.current[stage] = false;
                      }}
                      onScrollEndDrag={({ nativeEvent }) =>
                        finishScroll(stage, nativeEvent)
                      }
                      onMomentumScrollBegin={() => {
                        interacting.current[stage] = true;
                        following.current[stage] = false;
                      }}
                      onMomentumScrollEnd={({ nativeEvent }) =>
                        finishScroll(stage, nativeEvent)
                      }
                      keyboardShouldPersistTaps="handled"
                      showsVerticalScrollIndicator={false}
                    >
                      <View
                        style={styles.content}
                        onLayout={(event) => {
                          metrics.current[stage].content =
                            event.nativeEvent.layout.height;
                          followLatest(stage);
                          if (stage !== "brief" || width <= 0) return;
                          const next = {
                            text: text ?? "",
                            width,
                            height:
                              text || failure
                                ? Math.ceil(event.nativeEvent.layout.height)
                                : 0,
                          };
                          setBriefLayout((previous) =>
                            previous.text === next.text &&
                            previous.width === next.width &&
                            previous.height === next.height
                              ? previous
                              : next,
                          );
                        }}
                      >
                        {Boolean(text) && (
                          <View
                            testID={`standalone-${stage}`}
                            style={
                              stage === "brief" && hideUnmeasuredBrief
                                ? styles.measuring
                                : undefined
                            }
                          >
                            <SimpleMarkdown
                              style={
                                stage === "detail" && locale === "ar-SA"
                                  ? styles.arabic
                                  : styles.english
                              }
                            >
                              {text!}
                            </SimpleMarkdown>
                          </View>
                        )}
                        {failure && (
                          <View
                            style={styles.failure}
                            accessibilityLiveRegion="polite"
                          >
                            {state.access === "online" &&
                              ![
                                "authentication",
                                "authorization",
                                "rate_limited",
                              ].includes(failure.category) && (
                                <StyledPressable
                                  accessibilityRole="button"
                                  onPress={onRetry}
                                  style={styles.retry}
                                >
                                  <Text
                                    className="font-sans"
                                    style={styles.action}
                                  >
                                    {t("common:actions.retry")}
                                  </Text>
                                </StyledPressable>
                              )}
                          </View>
                        )}
                      </View>
                    </ScrollView>
                  </GestureDetector>
                </View>
              );
            })}
          </Animated.View>
        </GestureDetector>
      </View>
      {dots}
    </Animated.View>
  );
}

const themedStyles = createThemedStyles(({ colors }) => ({
  root: { flexShrink: 1, minHeight: 0, maxHeight: "100%" },
  fill: { flex: 1, minHeight: 0 },
  viewport: { flex: 1, minHeight: 0, overflow: "hidden" as const },
  pages: { flex: 1, flexDirection: "row" as const, direction: "ltr" as const },
  page: { flexShrink: 0 },
  query: {
    paddingHorizontal: 20,
    paddingTop: 8,
    color: colors.text.muted,
    fontSize: 14,
  },
  content: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 4, gap: 4 },
  measuring: { opacity: 0 },
  english: {
    color: colors.text.primary,
    fontSize: 16,
    lineHeight: 26,
    writingDirection: "ltr" as const,
    textAlign: "left" as const,
  },
  arabic: {
    color: colors.text.primary,
    fontSize: 16,
    lineHeight: 26,
    writingDirection: "rtl" as const,
    textAlign: "right" as const,
  },
  failure: { gap: 4 },
  retry: {
    minHeight: 44,
    justifyContent: "center" as const,
    alignSelf: "flex-start" as const,
  },
  action: {
    color: colors.text.primary,
    fontSize: 14,
    fontWeight: "500" as const,
  },
  dots: {
    height: DOTS_HEIGHT,
    flexShrink: 0,
    flexDirection: "row" as const,
    justifyContent: "center" as const,
    alignItems: "center" as const,
    direction: "ltr" as const,
  },
  dotButton: {
    width: 44,
    height: DOTS_HEIGHT,
    paddingHorizontal: 5,
    paddingTop: 8,
    justifyContent: "flex-start" as const,
  },
  firstDotButton: { alignItems: "flex-end" as const },
  secondDotButton: { alignItems: "flex-start" as const },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.border.default,
  },
  selectedDot: { backgroundColor: colors.text.primary },
  disabledDot: { opacity: 0.4 },
}));
