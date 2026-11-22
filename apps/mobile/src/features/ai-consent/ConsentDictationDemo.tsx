import { useEffect, useState } from "react";
import {
  I18nManager,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type ViewStyle,
} from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { DictionaryConversationComposerView } from "../../components/DictionaryConversationSection";
import {
  DictionaryExplanationSection,
  DictionaryLookupDragHandle,
  DictionaryLookupSheet,
  DictionaryModalHeader,
} from "../../components/DictionaryModal";
import { useModalSheetMotion } from "../../components/ui/useModalSheetMotion";
import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";
import { ConsentDemoPhone, useConsentDemoViewport } from "./ConsentDemoPhone";
import {
  ConsentPhrasePassage,
  consentSamplePhrase,
} from "./ConsentPhrasePassage";
import { getConsentPhraseExplanation } from "./consentPhraseExplanations";
import { useConsentSampleAutoplay } from "./useConsentSampleAutoplay";

const sampleExplanation = getConsentPhraseExplanation("default", "en-US");
const sampleQuestion =
  "Can you give me another example I can use with friends?";
const ignore = () => {};

type DemoTurn = {
  phase: "wide" | "press" | "listen" | "complete";
  draft: string;
};

const COMPOSER_FOCUS_SCALE = 1.11;
const WIDE_HOLD_MS = 1050;
const PUSH_IN_MS = 720;
const FOCUS_HOLD_MS = 170;
const PRESS_MS = 420;
const LISTEN_MS = 4000;
const pushInEase = Easing.bezier(0.35, 0.25, 0.35, 1);

const voiceSteps: ReadonlyArray<DemoTurn & { at: number }> = [
  { at: 0, phase: "press", draft: "" },
  { at: PRESS_MS, phase: "listen", draft: "" },
  { at: PRESS_MS + 480, phase: "listen", draft: "Can you" },
  { at: PRESS_MS + 1060, phase: "listen", draft: "Can you give me" },
  {
    at: PRESS_MS + 1760,
    phase: "listen",
    draft: "Can you give me another example",
  },
  {
    at: PRESS_MS + 2580,
    phase: "listen",
    draft: "Can you give me another example I can use",
  },
  {
    at: PRESS_MS + 3440,
    phase: "listen",
    draft: "Can you give me another example I can use with friends",
  },
  { at: PRESS_MS + LISTEN_MS, phase: "complete", draft: sampleQuestion },
];

export function ConsentDictationDemo() {
  const style = useThemedStyles(styles);
  const reduceMotion = useReducedMotion();
  const { fontScale } = useWindowDimensions();
  const { viewport, onScreenLayout } = useConsentDemoViewport();
  const textScaleWidth = viewport.width / fontScale;
  // Reserve enough lines inside the narrower preview before any words appear.
  const draftLines = textScaleWidth >= 400 ? 2 : textScaleWidth >= 340 ? 3 : 4;
  const draftHeight = Math.ceil(22 * fontScale) * draftLines + 4;
  const [lookup, setLookup] = useState(false);
  const [turn, setTurn] = useState<DemoTurn>({ phase: "wide", draft: "" });
  const [laidOut, setLaidOut] = useState(false);
  const showLookup = reduceMotion || lookup;
  const { start: openLookup } = useConsentSampleAutoplay(() => setLookup(true));
  const motion = useModalSheetMotion(showLookup, ignore, viewport.height);
  const camera = useSharedValue(0);
  const towardsMic = I18nManager.isRTL ? -5 : 5;
  const zoomStyle = useAnimatedStyle((): ViewStyle => {
    const progress = camera.get();
    return {
      transform: [
        { translateX: towardsMic * progress },
        { translateY: -3 * progress },
        { scale: 1 + (COMPOSER_FOCUS_SCALE - 1) * progress },
      ],
    };
  });

  const onSheetLayout = ({ nativeEvent: { layout } }: LayoutChangeEvent) => {
    if (layout.width > 0 && layout.height > 0) setLaidOut(true);
  };

  useEffect(() => {
    if (reduceMotion || !laidOut) return;

    let active = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const playVoiceTurn = () => {
      if (!active) return;
      // Wait for the camera to finish. Partial words are a draft, not a message.
      for (const { at, phase, draft } of voiceSteps) {
        timers.push(
          setTimeout(() => setTurn({ phase, draft }), FOCUS_HOLD_MS + at),
        );
      }
    };
    camera.set(
      withDelay(
        WIDE_HOLD_MS,
        withTiming(
          1,
          {
            duration: PUSH_IN_MS,
            easing: pushInEase,
            reduceMotion: ReduceMotion.System,
          },
          (finished) => {
            if (finished) scheduleOnRN(playVoiceTurn);
          },
        ),
        ReduceMotion.System,
      ),
    );
    return () => {
      active = false;
      timers.forEach(clearTimeout);
      cancelAnimation(camera);
    };
  }, [camera, laidOut, reduceMotion]);

  const listening = !reduceMotion && turn.phase === "listen";
  const question = reduceMotion ? sampleQuestion : turn.draft;
  return (
    <ConsentDemoPhone
      onScreenLayout={onScreenLayout}
      testID="consent-dictation-phone"
    >
      <ScrollView
        contentContainerStyle={style.passage}
        accessibilityElementsHidden={showLookup}
        importantForAccessibility={showLookup ? "no-hide-descendants" : "auto"}
      >
        <ConsentPhrasePassage onLookup={showLookup ? undefined : openLookup} />
      </ScrollView>
      {showLookup && (
        <>
          <Animated.View
            pointerEvents="none"
            style={[StyleSheet.absoluteFill, style.scrim, motion.backdropStyle]}
          />
          <Animated.View
            style={[StyleSheet.absoluteFill, style.dock, motion.sheetStyle]}
          >
            <DictionaryLookupSheet
              testID="consent-dictation-lookup"
              accessible
              accessibilityLabel={
                question
                  ? `${consentSamplePhrase}. ${question}`
                  : consentSamplePhrase
              }
              onLayout={onSheetLayout}
              style={style.sheet}
            >
              <View pointerEvents="none">
                <DictionaryLookupDragHandle />
                <DictionaryModalHeader
                  selectedWord={consentSamplePhrase}
                  allowPronunciation={false}
                  isPlaying={false}
                  onPlayAudio={ignore}
                />
              </View>
              <ScrollView style={style.result}>
                <View pointerEvents="none">
                  <DictionaryExplanationSection
                    selectedWord={consentSamplePhrase}
                    contextExplanation={sampleExplanation}
                    isExplaining={false}
                    generatedImage={null}
                    isGeneratingImage={false}
                    imagePrompt={null}
                    explainStyle="default"
                    onExplainStyle={ignore}
                    onGenerateImage={ignore}
                    onScrollToTop={ignore}
                  />
                </View>
              </ScrollView>
              <View pointerEvents="none" style={style.composerTrack}>
                <DictionaryConversationComposerView
                  question={question}
                  onChange={ignore}
                  onSubmit={ignore}
                  canSend={reduceMotion || turn.phase === "complete"}
                  controlsStyle={reduceMotion ? undefined : zoomStyle}
                  inputStyle={{ height: draftHeight, maxHeight: draftHeight }}
                  dictation={{
                    phase: listening ? "listening" : "idle",
                    isActive: listening,
                    canStart: !listening,
                    pressed: !reduceMotion && turn.phase === "press",
                    onPress: ignore,
                  }}
                />
              </View>
            </DictionaryLookupSheet>
          </Animated.View>
        </>
      )}
    </ConsentDemoPhone>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  passage: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 512,
    paddingHorizontal: 24,
    paddingTop: 20,
    paddingBottom: 24,
  },
  scrim: { backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.28) },
  dock: { justifyContent: "flex-end", alignItems: "center" },
  sheet: {
    width: "100%",
    height: "auto",
    maxHeight: "88%",
    paddingBottom: 20,
    overflow: "hidden",
  },
  result: { flexGrow: 0, flexShrink: 1 },
  composerTrack: {
    // Leave room for the controls to grow without shifting the sheet or its edge.
    paddingHorizontal: 10,
    backgroundColor: colors.surface.raised,
  },
}));
