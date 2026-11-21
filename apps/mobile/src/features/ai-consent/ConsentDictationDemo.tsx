import { useEffect, useState } from "react";
import { I18nManager, View } from "react-native";
import {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { DictionaryConversationComposerView } from "../../components/DictionaryConversationSection";
import {
  DictionaryExplanationSection,
  DictionaryLookupDragHandle,
  DictionaryLookupSheet,
  DictionaryModalHeader,
} from "../../components/DictionaryModal";
import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

const sampleTerm = "spill the beans";
const sampleMeaning = "To reveal a secret, often by accident.";
const sampleQuestion = "Can you give me another example?";
const ignore = () => {};

type DemoStage = "wide" | "press" | "listen" | "complete";

/** Use the real dictionary surface with a scripted, inert composer. */
export function ConsentDictationDemo() {
  const style = useThemedStyles(styles);
  const reduceMotion = useReducedMotion();
  const [stage, setStage] = useState<DemoStage>("wide");
  const zoom = useSharedValue(0.87);
  const zoomStyle = useAnimatedStyle(() => ({
    transform: [{ scale: zoom.value }],
  }));

  useEffect(() => {
    if (reduceMotion) {
      zoom.value = 1;
      return;
    }
    const intro = 550;
    const zoomDuration = 1550;
    const press = intro + zoomDuration;
    const timers = [
      setTimeout(() => {
        zoom.value = withTiming(1.05, {
          duration: zoomDuration,
          easing: Easing.inOut(Easing.cubic),
          reduceMotion: ReduceMotion.System,
        });
      }, intro),
      setTimeout(() => setStage("press"), press),
      setTimeout(() => setStage("listen"), press + 230),
      setTimeout(() => setStage("complete"), press + 1160),
    ];
    return () => {
      timers.forEach(clearTimeout);
      cancelAnimation(zoom);
    };
  }, [reduceMotion, zoom]);

  const listening = !reduceMotion && stage === "listen";
  const question = reduceMotion || stage === "complete" ? sampleQuestion : "";
  return (
    <View style={style.stage} testID="consent-dictation-demo">
      <DictionaryLookupSheet
        testID="consent-dictation-lookup"
        accessible
        accessibilityLabel={
          question ? `${sampleTerm}. ${question}` : sampleTerm
        }
        pointerEvents="none"
        style={[
          {
            transformOrigin: I18nManager.isRTL ? "22% 93%" : "78% 93%",
          },
          zoomStyle,
        ]}
      >
        <DictionaryLookupDragHandle />
        <DictionaryModalHeader
          selectedWord={sampleTerm}
          allowPronunciation={false}
          isPlaying={false}
          onPlayAudio={ignore}
        />
        <View style={style.body}>
          <DictionaryExplanationSection
            selectedWord={sampleTerm}
            contextExplanation={sampleMeaning}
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
        <DictionaryConversationComposerView
          question={question}
          onChange={ignore}
          onSubmit={ignore}
          canSend={Boolean(question)}
          dictation={{
            phase: listening ? "listening" : "idle",
            isActive: listening,
            canStart: !listening,
            pressed: !reduceMotion && stage === "press",
            onPress: ignore,
          }}
        />
        <View style={style.footer} />
      </DictionaryLookupSheet>
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  stage: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 512,
    flex: 1,
    justifyContent: "flex-end",
    paddingHorizontal: 12,
    paddingBottom: 10,
    marginTop: 12,
    overflow: "hidden",
    backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.12),
  },
  body: { flex: 1 },
  footer: { height: 12 },
}));
