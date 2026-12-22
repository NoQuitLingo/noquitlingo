import { useI18n } from "@noquitlingo/i18n/react";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { ChromeText as Text } from "../../../components/ui/ChromeText";
import { Gesture } from "react-native-gesture-handler";
import {
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import { playMobileHaptic } from "../../../lib/mobileHaptics";
import { useReadingFinale } from "./ReadingFinalePull";

import { PullProgressAffordance } from "../../../components/PullProgressAffordance";
import {
  getPullProgress,
  PULL_ACTIVATION_DISTANCE,
  PULL_COMMIT_DURATION,
  PULL_RESET_DURATION,
} from "../../../components/pullProgressMotion";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

export type ReadingContinuationLink = {
  sourceId: string;
  title: string;
};

type ContinuationStatus = "idle" | "loading" | "error";

type UseReadingContinuationOptions = {
  contentKey: string;
  nextSection?: ReadingContinuationLink | null;
  onNavigateToSection?: (sourceId: string) => void | Promise<void>;
  allowFinale?: boolean;
};

const BOTTOM_TOLERANCE = 4;
const androidPullAdmission = Platform.OS === "android";

export const useReadingContinuation = ({
  contentKey,
  nextSection,
  onNavigateToSection,
  allowFinale = true,
}: UseReadingContinuationOptions) => {
  const finaleContext = useReadingFinale();
  const finale = !nextSection && allowFinale ? finaleContext : null;
  const requestedNextSectionRef = useRef<string | null>(null);
  const continuationStatusRef = useRef<ContinuationStatus>("idle");
  // Native scroll, layout and content-size events already arrive on JS. The
  // pull gesture needs their edge classification, not every offset on the UI
  // thread. Unknown geometry leaves the pan eligible, but cannot arm a pull.
  type PullEdge = "far" | "near" | "bottom";
  const geometryRef = useRef({
    offsetY: 0,
    viewportHeight: 0,
    contentHeight: 0,
    edge: "near" as PullEdge,
  });
  const pullEdge = useSharedValue<PullEdge>("near");
  const updateScrollGeometry = useCallback(
    (next: {
      offsetY?: number;
      viewportHeight?: number;
      contentHeight?: number;
    }) => {
      const g = geometryRef.current;
      if (typeof next.offsetY === "number")
        g.offsetY = Math.max(0, next.offsetY);
      if (
        typeof next.viewportHeight === "number" &&
        Number.isFinite(next.viewportHeight)
      )
        g.viewportHeight = next.viewportHeight;
      if (
        typeof next.contentHeight === "number" &&
        Number.isFinite(next.contentHeight)
      )
        g.contentHeight = next.contentHeight;
      let edge: PullEdge = "near";
      if (g.viewportHeight > 0 && g.contentHeight > 0) {
        const remaining = g.contentHeight - g.offsetY - g.viewportHeight;
        if (remaining <= BOTTOM_TOLERANCE) edge = "bottom";
        else if (androidPullAdmission && remaining > 2 * g.viewportHeight)
          edge = "far";
      }
      if (edge !== g.edge) {
        g.edge = edge;
        pullEdge.value = edge;
      }
    },
    [pullEdge],
  );
  const pullStartTranslationY = useSharedValue(Number.NaN);
  const localPullProgress = useSharedValue(0);
  const pullProgress = finale?.pullProgress ?? localPullProgress;
  const pullReady = useSharedValue(false);
  const pullAcknowledged = useSharedValue(false);
  const pullCommitted = useSharedValue(false);
  const [status, setStatus] = useState<ContinuationStatus>("idle");
  const nextSectionSourceId = nextSection?.sourceId;

  const updateStatus = useCallback((nextStatus: ContinuationStatus) => {
    continuationStatusRef.current = nextStatus;
    setStatus(nextStatus);
  }, []);

  useEffect(() => {
    requestedNextSectionRef.current = null;
    updateStatus("idle");
    pullStartTranslationY.value = Number.NaN;
    pullReady.value = false;
    pullCommitted.value = false;
    pullProgress.value = withTiming(0, { duration: PULL_RESET_DURATION });
  }, [
    nextSectionSourceId,
    pullCommitted,
    pullProgress,
    pullReady,
    pullStartTranslationY,
    updateStatus,
  ]);

  useEffect(() => {
    updateScrollGeometry({ contentHeight: 0 });
  }, [contentKey, updateScrollGeometry]);

  const requestNextSection = useCallback(async () => {
    // Start the terminal celebration, never a synthetic next chapter.
    if (finale) {
      scheduleOnUI(finale.finish);
      return;
    }
    const requestedSourceId = nextSectionSourceId;
    if (
      !requestedSourceId ||
      !onNavigateToSection ||
      requestedNextSectionRef.current === requestedSourceId ||
      continuationStatusRef.current === "loading"
    ) {
      return;
    }

    requestedNextSectionRef.current = requestedSourceId;
    updateStatus("loading");
    pullProgress.value = withTiming(1, { duration: 120 });

    try {
      await onNavigateToSection(requestedSourceId);
    } catch {
      if (requestedNextSectionRef.current === requestedSourceId) {
        requestedNextSectionRef.current = null;
        updateStatus("error");
        pullProgress.value = withTiming(0, { duration: PULL_RESET_DURATION });
      }
    }
  }, [
    finale,
    nextSectionSourceId,
    onNavigateToSection,
    pullProgress,
    updateStatus,
  ]);

  const { gesture, finalePan } = useMemo(() => {
    const canContinue = Boolean(
      (finale && !finale.active) ||
      (nextSectionSourceId && onNavigateToSection && status !== "loading"),
    );
    const panGesture = Gesture.Pan()
      .enabled(canContinue)
      .activeOffsetY([-6, 6])
      .failOffsetX([-32, 32])
      .onBegin(() => {
        const atBottom = pullEdge.value === "bottom";

        pullCommitted.value = false;
        pullReady.value = false;
        pullAcknowledged.value = false;
        pullStartTranslationY.value = atBottom ? 0 : Number.NaN;
        if (!atBottom) {
          pullProgress.value = 0;
        }
      })
      .onUpdate((event) => {
        if (pullEdge.value !== "bottom") {
          pullStartTranslationY.value = Number.NaN;
          pullProgress.value = 0;
          pullReady.value = false;
          return;
        }
        if (Number.isNaN(pullStartTranslationY.value)) {
          pullStartTranslationY.value = event.translationY;
          return;
        }

        const verticalPull = pullStartTranslationY.value - event.translationY;
        if (
          verticalPull <= PULL_ACTIVATION_DISTANCE ||
          Math.abs(event.translationX) > verticalPull
        ) {
          pullProgress.value = 0;
          pullReady.value = false;
          return;
        }

        // Final-book completion uses the same full-circle readiness affordance.
        const nextProgress = getPullProgress(verticalPull);
        pullProgress.value = nextProgress;
        pullReady.value = nextProgress >= 1;
        if (pullReady.value && !pullAcknowledged.value) {
          pullAcknowledged.value = true;
          scheduleOnRN(playMobileHaptic, "gesture");
        }
      })
      .onEnd((_event, success) => {
        if (success && pullReady.value) {
          pullCommitted.value = true;
          if (finale) {
            // Start the animation only after releasing a full progress circle.
            finale.finish();
          } else {
            pullProgress.value = withTiming(1, {
              duration: PULL_COMMIT_DURATION,
            });
            scheduleOnRN(requestNextSection);
          }
          return;
        }
        pullProgress.value = withTiming(0, { duration: PULL_RESET_DURATION });
      })
      // JS responder cancellation can occur while this native pan is still active.
      // Only the pan's own lifecycle should clear a held pull.
      .onFinalize(() => {
        pullStartTranslationY.value = Number.NaN;
        pullReady.value = false;
        if (
          !pullCommitted.value &&
          (!androidPullAdmission || pullProgress.value !== 0)
        ) {
          pullProgress.value = withTiming(0, {
            duration: PULL_RESET_DURATION,
          });
        }
        pullCommitted.value = false;
      });

    // Registering onTouchesDown itself opts into native pointer data. Keep
    // iOS on its existing gesture path. A finger several screens from the
    // footer cannot pull it before release; leave two viewports of slack for
    // a drag that reaches the edge or catches a decelerating list.
    if (androidPullAdmission) {
      panGesture.onTouchesDown((event, manager) => {
        "worklet";
        if (event.numberOfTouches === 1 && pullEdge.value === "far") {
          manager.fail();
        }
      });
    }

    const nativeGesture = Gesture.Native();
    if (finale) {
      // Keep the pan on the screen's stationary host. Shrinking the native
      // scroll host underneath a bottom-edge touch can cancel that touch.
      panGesture.simultaneousWithExternalGesture(nativeGesture);
      return { gesture: nativeGesture, finalePan: panGesture };
    }
    return {
      gesture: Gesture.Simultaneous(nativeGesture, panGesture),
      finalePan: null,
    };
  }, [
    pullEdge,
    finale,
    nextSectionSourceId,
    onNavigateToSection,
    pullAcknowledged,
    pullCommitted,
    pullProgress,
    pullReady,
    pullStartTranslationY,
    requestNextSection,
    status,
  ]);

  const registerFinalePan = finale?.registerPanGesture;
  useEffect(() => {
    registerFinalePan?.(finalePan);
    return () => registerFinalePan?.(null);
  }, [finalePan, registerFinalePan]);

  const setContentHeight = useCallback(
    (contentHeight: number) => updateScrollGeometry({ contentHeight }),
    [updateScrollGeometry],
  );
  const setViewportHeight = useCallback(
    (viewportHeight: number) => updateScrollGeometry({ viewportHeight }),
    [updateScrollGeometry],
  );

  return {
    gesture,
    isFinale: Boolean(finale),
    pullProgress,
    requestNextSection,
    setContentHeight,
    setViewportHeight,
    status,
    updateScrollGeometry,
  };
};

export function ReadingContinuationFooter({
  containerStyle,
  nextSection,
  pullProgress,
  requestNextSection,
  status,
  testIDPrefix = "reading",
}: {
  containerStyle?: StyleProp<ViewStyle>;
  nextSection: ReadingContinuationLink;
  pullProgress: SharedValue<number>;
  requestNextSection: () => Promise<void>;
  status: ContinuationStatus;
  testIDPrefix?: string;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const isLoading = status === "loading";
  const didFail = status === "error";
  const accessibilityLabel = isLoading
    ? t("reading:continuation.openingA11y", { title: nextSection.title })
    : didFail
      ? t("reading:continuation.errorA11y", { title: nextSection.title })
      : t("reading:continuation.continueA11y", { title: nextSection.title });

  return (
    <View
      style={[themedStyles.container, containerStyle]}
      testID={`${testIDPrefix}-continuation`}
    >
      <Pressable
        accessibilityHint={t("reading:continuation.hint")}
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="button"
        accessibilityState={{ busy: isLoading, disabled: isLoading }}
        disabled={isLoading}
        onPress={() => void requestNextSection()}
        style={themedStyles.pressable}
        testID={`${testIDPrefix}-next-section-trigger`}
      >
        <View
          style={themedStyles.trigger}
          testID={`${testIDPrefix}-next-section-card`}
        >
          <PullProgressAffordance
            direction="up"
            idleVisible
            progressRingTestID={`${testIDPrefix}-next-section-pull-progress-ring`}
            pullValue={pullProgress}
            testID={`${testIDPrefix}-next-section-pull-affordance`}
            tone={didFail ? "error" : "primary"}
            translateDistance={12}
          >
            {isLoading ? (
              <ActivityIndicator color={colors.text.inverse} size="small" />
            ) : didFail ? (
              <Text maxFontSizeMultiplier={1.2} style={themedStyles.errorIcon}>
                !
              </Text>
            ) : (
              <Text
                maxFontSizeMultiplier={1.2}
                style={themedStyles.pullIconText}
              >
                ↑
              </Text>
            )}
          </PullProgressAffordance>
          <View style={themedStyles.sectionCopy}>
            <Text style={themedStyles.sectionLabel}>
              {t("reading:continuation.nextSection")}
            </Text>
            <Text style={themedStyles.title}>{nextSection.title}</Text>
            {isLoading || didFail ? (
              <Text
                accessibilityLiveRegion="polite"
                style={[
                  themedStyles.eyebrow,
                  didFail
                    ? themedStyles.eyebrowError
                    : themedStyles.eyebrowPrimary,
                ]}
              >
                {t(
                  isLoading
                    ? "reading:continuation.opening"
                    : "reading:continuation.failed",
                )}
              </Text>
            ) : null}
          </View>
        </View>
      </Pressable>
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  container: {
    paddingHorizontal: 18,
    paddingTop: 4,
  },
  pressable: {
    borderCurve: "continuous",
    borderRadius: 20,
  },
  trigger: {
    alignItems: "center",
    flexDirection: "column",
    gap: 4,
    justifyContent: "center",
    minHeight: 56,
    paddingHorizontal: 18,
    paddingVertical: 6,
  },
  eyebrow: {
    color: colors.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.4,
    textAlign: "center",
    textTransform: "uppercase",
  },
  eyebrowPrimary: { color: colors.action.primaryBg },
  eyebrowError: { color: colors.status.error },
  errorIcon: {
    color: colors.text.inverse,
    fontSize: 18,
    fontWeight: "800",
    lineHeight: 22,
    textAlign: "center",
    width: 22,
  },
  pullIconText: {
    color: colors.text.inverse,
    fontSize: 20,
    fontWeight: "800",
    lineHeight: 22,
  },
  sectionLabel: {
    color: colors.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.4,
    textTransform: "uppercase",
  },
  sectionCopy: {
    alignItems: "center",
    gap: 2,
  },
  title: {
    color: colors.text.primary,
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 21,
    textAlign: "center",
  },
}));
