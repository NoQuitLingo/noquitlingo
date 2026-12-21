import { useState } from "react";
import { Image } from "expo-image";
import { useI18n } from "@lumoralingo/i18n/react";
import { I18nManager, StyleSheet, Text, View } from "react-native";
import Animated, {
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import Svg, { Circle, Ellipse, G, Path } from "react-native-svg";
import { isLocalDictionaryAvailable } from "../../../../modules/local-dictionaries";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import { rgbaToken } from "../../../styles/tokens";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";

// The website's tour pairs, bundled for offline first use.
export const HOME_TOUR = [
  {
    titleKey: "navigation:dashboard.tour.library",
    shots: [
      {
        labelKey: "navigation:dashboard.tour.books",
        source: () => require("../../../../assets/home-orbit/books.webp"),
      },
      {
        labelKey: "navigation:dashboard.tour.podcasts",
        source: () => require("../../../../assets/home-orbit/podcasts.webp"),
      },
    ],
  },
  {
    titleKey: "navigation:dashboard.tour.reading",
    shots: [
      {
        labelKey: "navigation:dashboard.tour.reader",
        source: () => require("../../../../assets/home-orbit/reader.webp"),
      },
      {
        labelKey: "navigation:dashboard.tour.lookup",
        source: () => require("../../../../assets/home-orbit/lookup.webp"),
      },
    ],
  },
  {
    titleKey: "navigation:dashboard.tour.listening",
    shots: [
      {
        labelKey: "navigation:dashboard.tour.listen",
        source: () =>
          require("../../../../assets/home-orbit/podcast-listen.webp"),
      },
      {
        labelKey: "navigation:dashboard.tour.intensive",
        source: () => require("../../../../assets/home-orbit/listening.webp"),
      },
    ],
  },
  {
    titleKey: "navigation:dashboard.tour.progress",
    shots: [
      {
        labelKey: "navigation:dashboard.tour.studyTime",
        source: () => require("../../../../assets/home-orbit/stats.webp"),
      },
      {
        labelKey: "navigation:dashboard.tour.ranking",
        source: () =>
          require("../../../../assets/home-orbit/podcast-ranking.webp"),
      },
    ],
  },
  {
    titleKey: "navigation:tabs.dictionary",
    localDictionaryTitleKey: "navigation:dashboard.tour.localDictionaries",
    shots: [
      {
        labelKey: "navigation:dashboard.tour.dictionaryInApp",
        source: () => require("../../../../assets/home-orbit/dictionary.webp"),
        motionSource: () =>
          require("../../../../assets/home-orbit/home-pull-word-lookup.webp"),
      },
      {
        labelKey: "navigation:dashboard.tour.dictionaryInSafari",
        source: () =>
          require("../../../../assets/home-orbit/share-lookup.webp"),
        motionSource: () =>
          require("../../../../assets/home-orbit/safari-share-lookup.webp"),
      },
    ],
  },
] as const;

type OrbitState = {
  chapter: number;
  position: SharedValue<number>;
  swapped: boolean;
  swapTurn: SharedValue<number>;
  playMotion: boolean;
  onSwap: () => void;
  onIntroShotDisplay: (slot: 0 | 1) => void;
};

type Shot = (typeof HOME_TOUR)[number]["shots"][number];
const PHOTO_RATIO = 880 / 1912;
const CARD_WIDTH_FRACTION = 0.76;
const VERTICAL_TRAVEL = 0.12;
const TITLE_GAP = 8;

const styles = createThemedStyles(({ colors }) => ({
  title: {
    textAlign: "center",
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "600",
    color: colors.text.primary,
  },
  stage: {
    flexGrow: 1,
    minHeight: 220,
    alignItems: "center",
    justifyContent: "center",
  },
  tapCue: {
    position: "absolute",
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 2,
    borderColor: colors.action.primaryBg,
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.22),
    alignItems: "center",
    justifyContent: "center",
  },
  tapDot: {
    width: 11,
    height: 11,
    borderRadius: 6,
    backgroundColor: colors.action.primaryBg,
    borderWidth: 1,
    borderColor: colors.action.primaryFg,
  },
  card: { position: "absolute", borderRadius: 13 },
  frame: {
    flex: 1,
    overflow: "hidden",
    borderRadius: 13,
    backgroundColor: colors.surface.card,
    borderColor: colors.border.strong,
    borderWidth: StyleSheet.hairlineWidth,
  },
}));

function ShotLayer({
  shot,
  index,
  position,
  playMotion,
  onDisplay,
}: {
  shot: Shot;
  index: number;
  position: SharedValue<number>;
  playMotion: boolean;
  onDisplay?: () => void;
}) {
  const motionSource =
    playMotion && "motionSource" in shot ? shot.motionSource : undefined;
  // Adjacent photos are decoded before they are needed. Change the photo on
  // each physical card near the crossover, rather than remounting the deck.
  const fade = useAnimatedStyle(() => ({
    opacity: Math.min(
      1,
      Math.max(0, (0.68 - Math.abs(position.get() - index)) / 0.36),
    ),
  }));
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, fade]}>
      <Image
        accessible={false}
        source={(motionSource ?? shot.source)()}
        useAppleWebpCodec={!motionSource}
        onDisplay={onDisplay}
        contentFit="contain"
        style={StyleSheet.absoluteFill}
      />
    </Animated.View>
  );
}

function OrbitCard({
  slot,
  width,
  spread,
  chapter,
  position,
  swapped,
  swapTurn,
  playMotion,
  onSwap,
  onIntroShotDisplay,
}: OrbitState & {
  slot: 0 | 1;
  width: number;
  spread: number;
}) {
  const { t } = useI18n();
  const { colors, colorScheme } = useMobileTheme();
  const style = useThemedStyles(styles);
  const direction = I18nManager.isRTL ? -1 : 1;
  const motion = useAnimatedStyle(() => {
    const angle = (position.get() + swapTurn.get() + slot) * Math.PI;
    const depth = (1 + Math.cos(angle)) / 2;
    const arc = Math.sin(angle);
    return {
      transform: [
        {
          translateX: direction * spread * ((0.5 - depth) * 0.24 - arc * 0.06),
        },
        {
          translateY: spread * ((depth - 0.5) * VERTICAL_TRAVEL - arc * 0.035),
        },
        { scale: 0.76 + 0.24 * depth },
        { rotate: `${direction * (6 * (1 - depth) - 3 * arc)}deg` },
      ] as const,
    };
  });
  const shotIndex = (chapter + slot) % 2;
  const selected = shotIndex === Number(swapped);
  return (
    <Animated.View
      style={[
        style.card,
        {
          width,
          height: width / PHOTO_RATIO,
          boxShadow: [
            {
              offsetX: 0,
              offsetY: 2,
              blurRadius: 10,
              color: rgbaToken(
                colors.overlay.scrimRgb,
                colorScheme === "dark" ? 0.28 : 0.1,
              ),
            },
          ],
        },
        motion,
      ]}
    >
      <StyledPressable
        accessibilityRole="button"
        accessibilityLabel={t(HOME_TOUR[chapter].shots[shotIndex].labelKey)}
        accessibilityState={{ selected }}
        onPress={onSwap}
        style={style.frame}
      >
        {HOME_TOUR.map(
          ({ shots }, index) =>
            Math.abs(index - chapter) <= 1 && (
              <ShotLayer
                key={index}
                shot={shots[(index + slot) % 2]}
                index={index}
                position={position}
                playMotion={playMotion && index === chapter}
                onDisplay={
                  index === 0 ? () => onIntroShotDisplay(slot) : undefined
                }
              />
            ),
        )}
      </StyledPressable>
    </Animated.View>
  );
}

export function HomeEmptyOrbit({
  tapPulse,
  ...props
}: OrbitState & { tapPulse: SharedValue<number> }) {
  const { position, swapTurn } = props;
  const [firstInFront, setFirstInFront] = useState(
    (props.chapter + Number(props.swapped)) % 2 === 0,
  );
  // Android can apply transforms immediately but defer animated zIndex. Change the
  // native sibling order only at a depth crossover; keep both keyed cards mounted.
  useAnimatedReaction(
    () => Math.round(position.get() + swapTurn.get()) % 2 === 0,
    (front, previous) => {
      if (front !== previous) scheduleOnRN(setFirstInFront, front);
    },
  );
  const slots = firstInFront ? ([1, 0] as const) : ([0, 1] as const);
  const chapter = HOME_TOUR[props.chapter];
  const headingKey =
    "localDictionaryTitleKey" in chapter && isLocalDictionaryAvailable()
      ? chapter.localDictionaryTitleKey
      : chapter.titleKey;
  const { t } = useI18n();
  const style = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  const cardWidth = Math.min(
    width * CARD_WIDTH_FRACTION,
    height * 0.92 * PHOTO_RATIO,
    400,
  );
  const spread = cardWidth / CARD_WIDTH_FRACTION;
  // Center the tap on the visible strip between the two cards’ outer edges.
  const tapX = (I18nManager.isRTL ? -1 : 1) * cardWidth * 0.44;
  const tapCue = useAnimatedStyle(() => {
    const p = tapPulse.get();
    return {
      opacity: 1 - p,
      transform: [
        { translateX: tapX },
        { translateY: -spread * 0.06 },
        { scale: 0.55 + 0.7 * p },
      ] as const,
    };
  });
  // The stage grows to fill the screen; anchor to the resting photo, not its empty margin.
  const photoTop =
    (height - cardWidth / PHOTO_RATIO) / 2 + (spread * VERTICAL_TRAVEL) / 2;
  return (
    <>
      <Text
        accessibilityRole="header"
        accessibilityLiveRegion="polite"
        numberOfLines={1}
        adjustsFontSizeToFit
        style={[style.title, { top: Math.max(0, photoTop - TITLE_GAP) }]}
      >
        {t(headingKey)}
      </Text>
      <View
        pointerEvents="box-none"
        style={style.stage}
        onLayout={({ nativeEvent: { layout } }) => {
          setSize((old) =>
            old.width === layout.width && old.height === layout.height
              ? old
              : { width: layout.width, height: layout.height },
          );
        }}
      >
        <Svg
          width={spread}
          height={spread * 0.94}
          viewBox="0 0 360 340"
          style={{ position: "absolute" }}
          pointerEvents="none"
          aria-hidden
        >
          <G
            transform="rotate(-19 180 170)"
            fill="none"
            stroke={colors.border.strong}
          >
            <Ellipse cx={180} cy={170} rx={170} ry={142} opacity={0.48} />
            <Ellipse cx={180} cy={170} rx={161} ry={117} />
            <Ellipse cx={180} cy={170} rx={146} ry={97} />
          </G>
          <G fill={colors.text.muted}>
            <Circle cx={54} cy={55} r={2} />
            <Circle cx={76} cy={284} r={2} />
            <Path d="m310 57 1.6 4.4L316 63l-4.4 1.6L310 69l-1.6-4.4L304 63l4.4-1.6Z" />
          </G>
        </Svg>
        {slots.map((slot) => (
          <OrbitCard
            key={slot}
            {...props}
            slot={slot}
            width={cardWidth}
            spread={spread}
          />
        ))}
        {props.chapter === 0 && (
          <Animated.View
            pointerEvents="none"
            aria-hidden
            style={[style.tapCue, tapCue]}
          >
            <View style={style.tapDot} />
          </Animated.View>
        )}
      </View>
    </>
  );
}
