import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Gesture } from "react-native-gesture-handler";
import Reanimated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { colorTokens, rgbaToken } from "../../../styles";

export type ReadingContinuationLink = {
  sourceId: string;
  title: string;
};

type ContinuationStatus = "idle" | "loading" | "error";

type UseReadingContinuationOptions = {
  contentKey: string;
  nextSection?: ReadingContinuationLink | null;
  onNavigateToSection?: (sourceId: string) => void | Promise<void>;
};

const PULL_ACTIVATION_DISTANCE = 10;
const PULL_TRIGGER_DISTANCE = 76;
const PULL_RESET_DURATION = 160;
const BOTTOM_TOLERANCE = 4;

export const useReadingContinuation = ({
  contentKey,
  nextSection,
  onNavigateToSection,
}: UseReadingContinuationOptions) => {
  const requestedNextSectionRef = useRef<string | null>(null);
  const continuationStatusRef = useRef<ContinuationStatus>("idle");
  const scrollOffsetValue = useSharedValue(0);
  const viewportHeightValue = useSharedValue(0);
  const contentHeightValue = useSharedValue(0);
  const pullStartTranslationY = useSharedValue(Number.NaN);
  const pullProgress = useSharedValue(0);
  const pullReady = useSharedValue(false);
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
    contentHeightValue.value = 0;
  }, [contentHeightValue, contentKey]);

  const requestNextSection = useCallback(async () => {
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
  }, [nextSectionSourceId, onNavigateToSection, pullProgress, updateStatus]);

  const resetPullProgress = useCallback(() => {
    pullStartTranslationY.value = Number.NaN;
    pullReady.value = false;
    pullCommitted.value = false;
    if (continuationStatusRef.current !== "loading") {
      pullProgress.value = withTiming(0, { duration: PULL_RESET_DURATION });
    }
  }, [pullCommitted, pullProgress, pullReady, pullStartTranslationY]);

  const gesture = useMemo(() => {
    const canContinue = Boolean(
      nextSectionSourceId && onNavigateToSection && status !== "loading",
    );
    const panGesture = Gesture.Pan()
      .enabled(canContinue)
      .activeOffsetY([-6, 6])
      .failOffsetX([-32, 32])
      .onBegin(() => {
        const viewportHeight = viewportHeightValue.value;
        const contentHeight = contentHeightValue.value;
        const scrollOffset = Math.max(scrollOffsetValue.value, 0);
        const hasGeometry = viewportHeight > 0 && contentHeight > 0;
        const atBottom =
          hasGeometry &&
          (contentHeight <= viewportHeight + BOTTOM_TOLERANCE ||
            scrollOffset + viewportHeight >= contentHeight - BOTTOM_TOLERANCE);

        pullCommitted.value = false;
        pullReady.value = false;
        pullStartTranslationY.value = atBottom ? 0 : Number.NaN;
        if (!atBottom) {
          pullProgress.value = 0;
        }
      })
      .onUpdate((event) => {
        const viewportHeight = viewportHeightValue.value;
        const contentHeight = contentHeightValue.value;
        const scrollOffset = Math.max(scrollOffsetValue.value, 0);
        const hasGeometry = viewportHeight > 0 && contentHeight > 0;
        const atBottom =
          hasGeometry &&
          (contentHeight <= viewportHeight + BOTTOM_TOLERANCE ||
            scrollOffset + viewportHeight >= contentHeight - BOTTOM_TOLERANCE);

        if (!atBottom) {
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

        const nextProgress = Math.min(
          1,
          (verticalPull - PULL_ACTIVATION_DISTANCE) / PULL_TRIGGER_DISTANCE,
        );
        pullProgress.value = nextProgress;
        pullReady.value = nextProgress >= 1;
      })
      .onEnd((_event, success) => {
        if (success && pullReady.value) {
          pullCommitted.value = true;
          pullProgress.value = withTiming(1, { duration: 100 });
          scheduleOnRN(requestNextSection);
          return;
        }
        pullProgress.value = withTiming(0, { duration: PULL_RESET_DURATION });
      })
      .onFinalize(() => {
        pullStartTranslationY.value = Number.NaN;
        pullReady.value = false;
        if (!pullCommitted.value) {
          pullProgress.value = withTiming(0, {
            duration: PULL_RESET_DURATION,
          });
        }
        pullCommitted.value = false;
      });

    return Gesture.Simultaneous(Gesture.Native(), panGesture);
  }, [
    contentHeightValue,
    nextSectionSourceId,
    onNavigateToSection,
    pullCommitted,
    pullProgress,
    pullReady,
    pullStartTranslationY,
    requestNextSection,
    scrollOffsetValue,
    status,
    viewportHeightValue,
  ]);

  const updateScrollGeometry = useCallback(
    ({
      contentHeight,
      offsetY,
      viewportHeight,
    }: {
      contentHeight?: number;
      offsetY: number;
      viewportHeight?: number;
    }) => {
      scrollOffsetValue.value = offsetY;
      if (
        typeof viewportHeight === "number" &&
        Number.isFinite(viewportHeight)
      ) {
        viewportHeightValue.value = viewportHeight;
      }
      if (typeof contentHeight === "number" && Number.isFinite(contentHeight)) {
        contentHeightValue.value = contentHeight;
      }
    },
    [contentHeightValue, scrollOffsetValue, viewportHeightValue],
  );

  const setContentHeight = useCallback(
    (height: number) => {
      if (Number.isFinite(height)) {
        contentHeightValue.value = height;
      }
    },
    [contentHeightValue],
  );

  const setViewportHeight = useCallback(
    (height: number) => {
      if (Number.isFinite(height)) {
        viewportHeightValue.value = height;
      }
    },
    [viewportHeightValue],
  );

  return {
    gesture,
    pullProgress,
    requestNextSection,
    resetPullProgress,
    setContentHeight,
    setViewportHeight,
    status,
    updateScrollGeometry,
  };
};

export function ReadingContinuationFooter({
  nextSection,
  pullProgress,
  requestNextSection,
  status,
}: {
  nextSection: ReadingContinuationLink;
  pullProgress: SharedValue<number>;
  requestNextSection: () => Promise<void>;
  status: ContinuationStatus;
}) {
  const isLoading = status === "loading";
  const didFail = status === "error";
  const cardAnimatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: pullProgress.value * -12 },
      { scale: 1 + pullProgress.value * 0.012 },
    ] as const,
  }));
  const fillAnimatedStyle = useAnimatedStyle(() => ({
    opacity: pullProgress.value > 0 ? 1 : 0,
    transform: [{ scaleX: Math.max(pullProgress.value, 0.001) }] as const,
  }));
  const idlePromptAnimatedStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, 1 - pullProgress.value * 4),
  }));
  const readyPromptAnimatedStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, Math.min(1, pullProgress.value * 4 - 3)),
  }));
  const iconAnimatedStyle = useAnimatedStyle(() => ({
    opacity: 0.72 + pullProgress.value * 0.28,
    transform: [
      { translateY: pullProgress.value * -4 },
      { scale: 0.92 + pullProgress.value * 0.12 },
    ] as const,
  }));
  const accessibilityLabel = isLoading
    ? `Opening next section: ${nextSection.title}`
    : didFail
      ? `Could not open next section: ${nextSection.title}. Swipe up or double tap to retry.`
      : `Continue to next section: ${nextSection.title}. Swipe up at the end or double tap.`;

  return (
    <View style={styles.container} testID="reading-continuation">
      <Pressable
        accessibilityHint="Swipe up once more at the end of the page, or double tap, to open the next section."
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="button"
        accessibilityState={{ busy: isLoading, disabled: isLoading }}
        disabled={isLoading}
        onPress={() => void requestNextSection()}
        testID="reading-next-section-trigger"
      >
        <Reanimated.View
          style={[styles.trigger, cardAnimatedStyle]}
          testID="reading-next-section-card"
        >
          {isLoading ? (
            <View style={styles.statusRow}>
              <ActivityIndicator
                color={colorTokens.status.warning}
                size="small"
              />
              <Text
                accessibilityLiveRegion="polite"
                style={[styles.eyebrow, styles.eyebrowPrimary]}
              >
                Opening next section…
              </Text>
            </View>
          ) : didFail ? (
            <View style={styles.statusRow}>
              <Text style={styles.errorIcon}>!</Text>
              <Text
                accessibilityLiveRegion="polite"
                style={[styles.eyebrow, styles.eyebrowError]}
              >
                Couldn’t open next section
              </Text>
            </View>
          ) : (
            <View style={styles.statusRow}>
              <Reanimated.View style={[styles.pullIcon, iconAnimatedStyle]}>
                <Text style={styles.pullIconText}>↑</Text>
              </Reanimated.View>
              <View style={styles.promptSlot}>
                <Reanimated.Text
                  style={[
                    styles.eyebrow,
                    styles.eyebrowPrimary,
                    idlePromptAnimatedStyle,
                  ]}
                >
                  Keep scrolling to continue
                </Reanimated.Text>
                <Reanimated.Text
                  style={[
                    styles.eyebrow,
                    styles.eyebrowPrimary,
                    styles.readyPrompt,
                    readyPromptAnimatedStyle,
                  ]}
                >
                  Release to continue
                </Reanimated.Text>
              </View>
            </View>
          )}
          <Text style={styles.title}>{nextSection.title}</Text>
          <View style={styles.track}>
            <Reanimated.View style={[styles.fill, fillAnimatedStyle]} />
          </View>
        </Reanimated.View>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 18,
    paddingTop: 10,
  },
  trigger: {
    alignItems: "center",
    backgroundColor: rgbaToken(colorTokens.status.warningRgb, 0.1),
    borderColor: rgbaToken(colorTokens.status.warningRgb, 0.35),
    borderCurve: "continuous",
    borderRadius: 20,
    borderStyle: "dashed",
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 112,
    paddingHorizontal: 18,
    paddingVertical: 16,
  },
  eyebrow: {
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.4,
    textTransform: "uppercase",
  },
  eyebrowPrimary: { color: colorTokens.status.warning },
  eyebrowError: { color: colorTokens.status.error },
  errorIcon: {
    color: colorTokens.status.error,
    fontSize: 16,
    fontWeight: "800",
    lineHeight: 20,
    textAlign: "center",
    width: 24,
  },
  statusRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    minHeight: 28,
  },
  pullIcon: {
    alignItems: "center",
    backgroundColor: rgbaToken(colorTokens.status.warningRgb, 0.14),
    borderColor: rgbaToken(colorTokens.status.warningRgb, 0.28),
    borderCurve: "continuous",
    borderRadius: 12,
    borderWidth: 1,
    height: 24,
    justifyContent: "center",
    width: 24,
  },
  pullIconText: {
    color: colorTokens.status.warning,
    fontSize: 15,
    fontWeight: "800",
    lineHeight: 18,
  },
  promptSlot: {
    height: 16,
    justifyContent: "center",
    minWidth: 208,
    position: "relative",
  },
  readyPrompt: {
    left: 0,
    position: "absolute",
    right: 0,
    textAlign: "center",
  },
  title: {
    color: colorTokens.text.primary,
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 21,
    marginTop: 2,
  },
  track: {
    alignSelf: "stretch",
    backgroundColor: rgbaToken(colorTokens.surface.raisedRgb, 0.88),
    borderCurve: "continuous",
    borderRadius: 999,
    height: 4,
    marginTop: 12,
    overflow: "hidden",
  },
  fill: {
    alignSelf: "stretch",
    backgroundColor: colorTokens.status.warning,
    borderCurve: "continuous",
    borderRadius: 999,
    height: "100%",
    transformOrigin: "left center",
    width: "100%",
  },
});
