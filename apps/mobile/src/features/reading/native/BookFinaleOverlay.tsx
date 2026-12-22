import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  AppState,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type ViewStyle,
} from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";
import Animated, {
  cancelAnimation,
  Easing,
  Extrapolation,
  interpolate,
  ReduceMotion,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import {
  CannonConfetti,
  type CannonConfettiMethods,
} from "react-native-fast-confetti";
import type { SourceShelfItem } from "@noquitlingo/api";
import { BOOK_FINALE_HOLD_MS, bookCloseDuration } from "@noquitlingo/shared";
import { useI18n } from "@noquitlingo/i18n/react";
import { AnimatedBook } from "../../sources/components/AnimatedBook";
import {
  getBookCoverIdentity,
  getBookModeLayout,
} from "../../sources/components/bookModeLayout";
import { modalSupportedOrientations } from "../../../components/ui/modalLayout";
import { playMobileHaptic } from "../../../lib/mobileHaptics";
import { useMobileTheme } from "../../../theme/mobileThemeContext";
import { rgbaToken } from "../../../styles/tokens";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";

const FinaleBurst = React.memo(function FinaleBurst({
  width,
  height,
  burstRef,
}: {
  width: number;
  height: number;
  burstRef: React.RefObject<CannonConfettiMethods | null>;
}) {
  const { colors } = useMobileTheme();
  const palette = useMemo(
    () => [
      colors.status.success,
      colors.status.warning,
      colors.status.info,
      colors.action.primaryBg,
    ],
    [colors],
  );
  return (
    <CannonConfetti
      ref={burstRef}
      autoplay={false}
      autoStartDelay={0}
      sprayDuration={0}
      initialScale={0}
      fadeOutOnEnd
      gravity={1.5}
      drag={0.8}
      colors={palette}
      containerStyle={{ width, height }}
      reduceMotion={{ mode: "system", factor: 1 }}
    >
      <CannonConfetti.Origin position="bottom-left" count={30}>
        <CannonConfetti.Flake width={8} height={14} />
      </CannonConfetti.Origin>
      <CannonConfetti.Origin position="bottom-right" count={30}>
        <CannonConfetti.Flake width={8} height={14} />
      </CannonConfetti.Origin>
    </CannonConfetti>
  );
});

export function BookFinaleOverlay({
  item,
  imageAuthToken,
  onReady,
  onDismiss,
  isCurrent,
}: {
  item: SourceShelfItem;
  imageAuthToken: string | null;
  onReady: () => void | Promise<void>;
  onDismiss: () => void;
  isCurrent: () => boolean;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const dimensions = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const [size, setSize] = useState({
    width: dimensions.width,
    height: dimensions.height,
  });
  const [celebrating, setCelebrating] = useState(false);
  const startupReduced = useReducedMotion();
  const [reduced, setReduced] = useState(startupReduced);
  const cannon = useRef<CannonConfettiMethods>(null);
  const alive = useRef(true);
  const started = useRef(false);
  const readyToDismiss = useRef(false);
  const dismissalRequested = useRef(false);
  const dismiss = useCallback(() => {
    if (!readyToDismiss.current) {
      dismissalRequested.current = true;
      return;
    }
    onDismiss();
  }, [onDismiss]);
  const fold = useSharedValue(0);
  const reveal = useSharedValue(0);
  const depth = useDerivedValue(() =>
    interpolate(fold.value, [0.65, 1], [0, 1], Extrapolation.CLAMP),
  );
  const width = Math.max(1, size.width),
    height = Math.max(1, size.height);
  const coverWidth = getBookModeLayout({
    width,
    height,
    fontScale: dimensions.fontScale,
  }).bookWidth;
  const coverHeight = coverWidth * 1.5;
  const titleGap = 16;
  // Leave room for all three scaled title lines above the bottom safe area.
  const titleBudget = titleGap + 3 * 24 * dimensions.fontScale + bottom + 12;
  const centerY = Math.min(
    height * 0.73,
    height - coverHeight / 2 - titleBudget,
  );
  const bookTravel = centerY - height / 2;
  const waveHeight = Math.min(width * 0.12, 48);
  useEffect(() => {
    let current = true,
      eventReceived = false;
    const listener = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      (value) => {
        eventReceived = true;
        if (current) setReduced(value);
      },
    );
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (current && !eventReceived) setReduced(value);
    });
    return () => {
      current = false;
      listener.remove();
    };
  }, []);
  useEffect(() => {
    if (reduced) cannon.current?.reset();
  }, [reduced]);
  const didClose = useCallback(() => {
    if (!alive.current || !isCurrent()) return;
    setCelebrating(true);
    if (!reduced) cannon.current?.restart();
    playMobileHaptic("celebrate", () => alive.current && isCurrent());
    AccessibilityInfo.announceForAccessibility(item.title);
  }, [isCurrent, item.title, reduced]);
  const begin = useCallback(() => {
    if (started.current) return;
    started.current = true;
    // A root-owned native Modal is visible before the nested Reading stack is
    // popped. Its transparent window then reveals the actual destination.
    void Promise.resolve()
      .then(() => {
        if (isCurrent()) return onReady();
      })
      .then(() => {
        if (!alive.current || !isCurrent()) return;
        readyToDismiss.current = true;
        if (dismissalRequested.current) {
          onDismiss();
          return;
        }
        fold.value = withTiming(
          1,
          {
            duration: reduced ? 120 : bookCloseDuration(0),
            easing: Easing.out(Easing.cubic),
            reduceMotion: ReduceMotion.Never,
          },
          (finished) => {
            if (!finished) return;
            reveal.value = withTiming(1, { duration: reduced ? 0 : 180 });
            scheduleOnRN(didClose);
          },
        );
      })
      .catch((error: unknown) => {
        if (!alive.current || !isCurrent()) return;
        reportMobileActionFailure(error, {
          operation: "reading.finale.exit",
          severity: "warning",
        });
        onDismiss();
      });
  }, [didClose, fold, isCurrent, onDismiss, onReady, reduced, reveal]);
  useEffect(() => {
    if (!celebrating) return;
    const timer = setTimeout(onDismiss, BOOK_FINALE_HOLD_MS);
    return () => clearTimeout(timer);
  }, [celebrating, onDismiss]);
  useEffect(() => {
    const app = AppState.addEventListener("change", (state) => {
      if (state !== "active") dismiss();
    });
    return () => app.remove();
  }, [dismiss]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      cancelAnimation(fold);
      cancelAnimation(reveal);
    };
  }, [fold, reveal]);
  const bookMotion = useAnimatedStyle((): ViewStyle => ({
    transform: reduced
      ? [{ translateY: bookTravel }]
      : [
          { translateY: bookTravel * fold.value },
          { scale: interpolate(fold.value, [0, 1], [height / coverHeight, 1]) },
        ],
  }));
  const backdropMotion = useAnimatedStyle(() => ({ opacity: fold.value }));
  const sheetMotion = useAnimatedStyle(() => {
    const progress = interpolate(
      fold.value,
      [0.5, 1],
      [0, 1],
      Extrapolation.CLAMP,
    );
    return {
      opacity: reduced ? fold.value : progress,
      transform: reduced
        ? []
        : [{ translateY: (height - centerY) * (1 - progress) }],
    };
  });
  const coverMotion = useAnimatedStyle((): ViewStyle => ({
    opacity: reduced
      ? fold.value
      : interpolate(fold.value, [0, 0.12, 0.38, 1], [0, 0, 1, 1]),
    transform: reduced
      ? []
      : [
          { perspective: 1400 },
          {
            rotateY: `${interpolate(fold.value, [0, 0.15, 1], [-90, -90, 0], Extrapolation.CLAMP)}deg`,
          },
        ],
  }));
  const titleMotion = useAnimatedStyle(() => ({ opacity: reveal.value }));
  const artworkReady = useCallback(() => {}, []);
  return (
    <Modal
      supportedOrientations={modalSupportedOrientations}
      transparent
      animationType="none"
      presentationStyle="overFullScreen"
      statusBarTranslucent
      navigationBarTranslucent
      hardwareAccelerated
      visible
      onShow={begin}
      onRequestClose={dismiss}
      testID="book-finale-overlay"
    >
      <GestureHandlerRootView style={styles.stage}>
        <View
          collapsable={false}
          accessibilityViewIsModal
          onAccessibilityEscape={dismiss}
          style={styles.stage}
          onLayout={({ nativeEvent: { layout } }) =>
            setSize((old) =>
              old.width === layout.width && old.height === layout.height
                ? old
                : { width: layout.width, height: layout.height },
            )
          }
        >
          <Animated.View
            testID="reading-finale-backdrop"
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.48) },
              backdropMotion,
            ]}
          />
          <Animated.View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            testID="reading-finale-sheet"
            style={[styles.sheet, { top: centerY }, sheetMotion]}
          >
            <Svg
              width="100%"
              height={waveHeight}
              viewBox="0 0 100 32"
              preserveAspectRatio="none"
            >
              <Path
                d="M 0 0 Q 50 24 100 0 L 100 32 L 0 32 Z"
                fill={colors.surface.card}
              />
            </Svg>
            <View
              style={[
                StyleSheet.absoluteFill,
                {
                  top: waveHeight - StyleSheet.hairlineWidth,
                  backgroundColor: colors.surface.card,
                },
              ]}
            />
          </Animated.View>
          <Pressable
            testID="reading-finale-dismiss"
            accessibilityRole="button"
            accessibilityLabel={t("reading:finale.dismiss")}
            onPress={dismiss}
            style={StyleSheet.absoluteFill}
          />
          <Animated.View
            pointerEvents="box-none"
            style={[
              styles.book,
              {
                width: coverWidth,
                height: coverHeight,
                left: (width - coverWidth) / 2,
                top: (height - coverHeight) / 2,
              },
              bookMotion,
            ]}
          >
            <Animated.View
              pointerEvents="box-none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[
                StyleSheet.absoluteFill,
                styles.coverFace,
                styles.hinge,
                coverMotion,
              ]}
            >
              <View
                onStartShouldSetResponder={() => true}
                style={{ width: coverWidth, height: coverHeight }}
              >
                <AnimatedBook
                  key={getBookCoverIdentity(item, "reading")}
                  item={item}
                  activeSourceType="reading"
                  imageAuthToken={imageAuthToken}
                  width={coverWidth}
                  depth={depth}
                  reducedMotion={reduced}
                  interactionEnabled={false}
                  onArtworkReady={artworkReady}
                />
              </View>
            </Animated.View>
          </Animated.View>
          <View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={StyleSheet.absoluteFill}
          >
            <FinaleBurst burstRef={cannon} width={width} height={height} />
          </View>
          <Animated.View
            pointerEvents="none"
            accessibilityElementsHidden={!celebrating}
            importantForAccessibility={
              celebrating ? "auto" : "no-hide-descendants"
            }
            style={[
              styles.title,
              { top: centerY + coverHeight / 2 + titleGap },
              titleMotion,
            ]}
          >
            <Text
              testID="reading-finale-title"
              accessibilityRole="header"
              numberOfLines={3}
              style={[styles.titleText, { color: colors.text.primary }]}
            >
              {item.title}
            </Text>
          </Animated.View>
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}
const styles = StyleSheet.create({
  stage: { flex: 1 },
  hinge: { transformOrigin: "left center" },
  coverFace: { alignItems: "center", justifyContent: "center" },
  book: { position: "absolute" },
  sheet: { position: "absolute", left: 0, right: 0, bottom: 0 },
  title: { position: "absolute", left: 24, right: 24, alignItems: "center" },
  titleText: {
    fontSize: 20,
    lineHeight: 24,
    fontWeight: "700",
    textAlign: "center",
  },
});
