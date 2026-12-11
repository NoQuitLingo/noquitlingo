import { useCallback, useEffect, useMemo, useState } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  AccessibilityInfo,
  I18nManager,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { useThemedStyles } from "../../../theme/mobileThemeContext";
import { useFirstPairTapDemo } from "../useFirstPairTapDemo";
import { HOME_TOUR, HomeEmptyOrbit } from "./HomeEmptyOrbit";

const LAST = HOME_TOUR.length - 1;
const TURN = {
  duration: 320,
  easing: Easing.out(Easing.cubic),
  reduceMotion: ReduceMotion.System,
};

const styles = createThemedStyles(({ colors }) => ({
  root: { flexGrow: 1, alignSelf: "center", width: "100%", maxWidth: 600 },
  artwork: { flexGrow: 1 },
  controls: {
    minHeight: 52,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    columnGap: 12,
  },
  dots: { flexDirection: "row" },
  dotTarget: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  finish: {
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: 8,
    maxWidth: "100%",
  },
  finishText: {
    fontSize: 15,
    fontWeight: "600",
    color: colors.text.primary,
    textAlign: "center",
  },
  pressed: { opacity: 0.65 },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.border.strong,
  },
  current: { width: 20, backgroundColor: colors.text.primary },
}));

function useTourReducedMotion() {
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    let pending = true;
    const subscription = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      (value) => {
        pending = false;
        setReduced(value);
      },
    );
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (value) => {
        if (pending) setReduced(value);
      },
      () => undefined,
    );
    return () => {
      pending = false;
      subscription?.remove();
    };
  }, []);
  return reduced;
}

export function HomeFeatureTour({
  focused = true,
  onStartSetup,
  onExit,
}: {
  focused?: boolean;
  onStartSetup?: () => void;
  onExit?: () => void;
}) {
  const { t } = useI18n();
  const style = useThemedStyles(styles);
  const { width } = useWindowDimensions();
  const [chapter, setChapter] = useState(0);
  const [swapped, setSwapped] = useState(false);
  const position = useSharedValue(0);
  const dragStart = useSharedValue(0);
  const swapTurn = useSharedValue(0);
  const reduced = useTourReducedMotion();
  const direction = I18nManager.isRTL ? -1 : 1;
  const dragDistance = Math.max(1, Math.min(width * 0.72, 320));

  useEffect(() => {
    if (reduced) {
      position.set(chapter);
      swapTurn.set(Number(swapped));
    }
  }, [chapter, position, reduced, swapTurn, swapped]);

  const showPair = useCallback(
    (back: boolean, animate = true) => {
      setSwapped(back);
      const end = Number(back);
      swapTurn.set(reduced || !animate ? end : withTiming(end, TURN));
    },
    [reduced, swapTurn],
  );
  const { onIntroShotDisplay, takeOver, tapPulse } = useFirstPairTapDemo(
    focused && chapter === 0 && !reduced,
    showPair,
  );
  const move = useCallback(
    (delta: number) => {
      takeOver();
      const next = chapter + delta;
      if (next < 0 && onExit) {
        onExit();
        return;
      }
      if (next > LAST && onStartSetup) {
        onStartSetup();
        return;
      }
      const index = Math.max(0, Math.min(LAST, next));
      // Only neighboring pairs are mounted. A dot can jump over an unmounted chapter.
      position.set(
        reduced || Math.abs(index - chapter) > 1
          ? index
          : withTiming(index, TURN),
      );
      setChapter(index);
    },
    [chapter, onExit, onStartSetup, position, reduced, takeOver],
  );
  const swap = () => {
    takeOver();
    showPair(!swapped);
  };
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-12, 12])
        .failOffsetY([-16, 16])
        .maxPointers(1)
        .onStart(() => {
          cancelAnimation(position);
          dragStart.set(position.get());
        })
        .onUpdate(({ translationX }) => {
          if (reduced) return;
          position.set(
            Math.max(
              0,
              chapter - 1,
              Math.min(
                LAST,
                chapter + 1,
                dragStart.get() - (direction * translationX) / dragDistance,
              ),
            ),
          );
        })
        .onEnd(({ translationX, velocityX }, success) => {
          if (!success) return;
          const travel = -direction * translationX;
          const fling = -direction * velocityX;
          const delta =
            Math.abs(travel) >= dragDistance * 0.24 ||
            (Math.abs(travel) > 12 && Math.sign(travel) * fling > 550)
              ? Math.sign(travel)
              : 0;
          scheduleOnRN(move, delta);
        })
        .onFinalize((_event, success) => {
          if (!success)
            position.set(reduced ? chapter : withTiming(chapter, TURN));
        }),
    [chapter, direction, dragDistance, dragStart, move, position, reduced],
  );

  return (
    <View
      style={style.root}
      testID="mobile-home-feature-tour"
      onTouchStart={takeOver}
      onAccessibilityEscape={onExit}
    >
      <GestureDetector gesture={pan} touchAction="pan-y">
        <View
          collapsable={false}
          style={style.artwork}
          testID="mobile-home-tour-artwork"
        >
          <HomeEmptyOrbit
            chapter={chapter}
            position={position}
            swapped={swapped}
            swapTurn={swapTurn}
            playMotion={focused && !reduced}
            onSwap={swap}
            onIntroShotDisplay={onIntroShotDisplay}
            tapPulse={tapPulse}
          />
        </View>
      </GestureDetector>
      <View style={style.controls}>
        <View accessibilityRole="tablist" style={style.dots}>
          {HOME_TOUR.map(({ titleKey }, index) => (
            <StyledPressable
              key={titleKey}
              accessibilityRole="tab"
              accessibilityLabel={t(titleKey)}
              accessibilityState={{ selected: index === chapter }}
              onPress={() => move(index - chapter)}
              style={style.dotTarget}
            >
              <View style={[style.dot, index === chapter && style.current]} />
            </StyledPressable>
          ))}
        </View>
        {chapter === LAST && onStartSetup && (
          <StyledPressable
            accessibilityRole="button"
            onPress={onStartSetup}
            style={({ pressed }) => [style.finish, pressed && style.pressed]}
          >
            <Text style={style.finishText}>{t("common:actions.continue")}</Text>
          </StyledPressable>
        )}
      </View>
    </View>
  );
}
