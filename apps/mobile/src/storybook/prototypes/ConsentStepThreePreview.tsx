import { useCallback, useEffect, useState } from "react";
import { Check } from "lucide-react-native";
import { BackHandler, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ExplanationLocale } from "@lumoralingo/shared";

import { ForwardChevronIcon } from "../../components/ui/DirectionalIcons";
import { HeaderBackButton } from "../../components/ui/HeaderBackButton";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import {
  ExpoSettingsSwitch,
  SettingsActionButton,
} from "../../features/settings/ExpoSettingsControls";
import { ConsentLibraryDemo, ConsentPhraseDemo } from "./ConsentStepThreeDemos";
import { ConsentPodcastClipDemo } from "./ConsentPodcastClipDemo";

// Demo copy and data are for layout review, not release disclosures. The demo
// never uses a provider or microphone and does not write settings or consent.
const features = [
  {
    id: "phrase",
    title: "Explain a phrase",
    summary: "Make sense of an unfamiliar expression.",
    disclosure:
      "We send the selected text, nearby text, and your questions to Alibaba Cloud Model Studio (DeepSeek, with Qwen as backup) to explain the phrase.",
  },
  {
    id: "library",
    title: "Organize your library",
    summary: "Get ideas for grouping your books.",
    disclosure:
      "We send your instructions, book titles, and authors to Alibaba Cloud Model Studio (DeepSeek, with Qwen as backup) to suggest shelves. We don’t send book files.",
  },
  {
    id: "clip",
    title: "Podcast Clips",
    summary: "Read the last 15 seconds of an episode.",
    disclosure:
      "We send a short piece of the podcast’s audio to Alibaba Cloud Fun-ASR to make the transcript. We don’t use your microphone.",
  },
] as const;

type Feature = (typeof features)[number];
type Choices = Partial<Record<Feature["id"], boolean>>;
type FeatureSurface = "welcome" | "settings";

const enterExample = FadeIn.duration(160).reduceMotion(ReduceMotion.System);

export default function ConsentStepThreePreview({
  sampleExplanationLocale,
}: {
  sampleExplanationLocale: ExplanationLocale | null;
}) {
  const [screen, setScreen] = useState<FeatureSurface | "finished">("welcome");
  const [example, setExample] = useState<Feature | null>(null);
  const [choices, setChoices] = useState<Choices>({});
  const [viewed, setViewed] = useState<Record<FeatureSurface, Choices>>({
    welcome: {},
    settings: {},
  });
  const insets = useSafeAreaInsets();
  const style = useThemedStyles(styles);

  const closeExample = useCallback(() => {
    if (example && screen !== "finished") {
      setViewed((current) => ({
        ...current,
        [screen]: { ...current[screen], [example.id]: true },
      }));
    }
    setExample(null);
  }, [example, screen]);

  useEffect(() => {
    if (!example) return;
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        closeExample();
        return true;
      },
    );
    return () => subscription.remove();
  }, [example, closeExample]);

  const pageInsets = {
    paddingTop: insets.top,
    paddingLeft: insets.left,
    paddingRight: insets.right,
  };
  const footerInset = { paddingBottom: Math.max(insets.bottom, 16) };
  const finish = () => setScreen("finished");
  const hasMadeChoice = Object.keys(choices).length > 0;

  return (
    <View style={[style.page, pageInsets]}>
      {screen === "finished" ? (
        <ScrollView contentContainerStyle={[style.rail, footerInset]}>
          <Text accessibilityRole="header" style={style.heading}>
            You’re ready to learn
          </Text>
          <Text style={style.intro}>You can review your choices anytime.</Text>
          <SettingsActionButton
            label="AI & audio settings"
            variant="primary"
            onPress={() => setScreen("settings")}
          />
        </ScrollView>
      ) : (
        <View
          accessibilityElementsHidden={example !== null}
          importantForAccessibility={example ? "no-hide-descendants" : "auto"}
          pointerEvents={example ? "none" : "auto"}
          style={style.scroll}
        >
          <ScrollView
            style={style.scroll}
            contentContainerStyle={[
              style.rail,
              screen === "settings" && footerInset,
            ]}
          >
            {screen === "welcome" ? (
              <View style={style.progress}>
                <Text style={style.eyebrow}>Step 3 of 3</Text>
                <View accessible={false} style={style.progressTrack}>
                  <View style={style.progressBar} />
                  <View style={style.progressBar} />
                  <View style={[style.progressBar, style.progressCurrent]} />
                </View>
              </View>
            ) : (
              <HeaderBackButton accessibilityLabel="Back" onPress={finish} />
            )}
            <Text accessibilityRole="header" style={style.heading}>
              {screen === "welcome" ? "More ways to learn" : "AI & audio"}
            </Text>
            <Text style={style.intro}>
              Try a sample, then turn on only what you want.
            </Text>
            <View style={style.featureList}>
              {features.map((feature) => (
                <FeatureRow
                  key={feature.id}
                  feature={feature}
                  enabled={choices[feature.id] === true}
                  viewed={viewed[screen][feature.id] === true}
                  onPreview={() => setExample(feature)}
                  onChange={(enabled) => {
                    if (enabled && !viewed[screen][feature.id]) return;
                    setChoices((current) => ({
                      ...current,
                      [feature.id]: enabled,
                    }));
                  }}
                />
              ))}
            </View>
          </ScrollView>
          {screen === "welcome" && (
            <View style={[style.footer, footerInset]}>
              <View style={style.actions}>
                <Text style={style.footerText}>
                  Turn them on or off anytime in Settings.
                </Text>
                {hasMadeChoice && (
                  <SettingsActionButton
                    label="Continue"
                    variant="primary"
                    onPress={finish}
                  />
                )}
                <SettingsActionButton
                  label="Skip for now"
                  variant={hasMadeChoice ? "ghost" : "secondary"}
                  onPress={finish}
                />
              </View>
            </View>
          )}
        </View>
      )}

      {/* Keep the list mounted to preserve its scroll position. The sample's
          bottom sheet, not the example page, owns native modal presentation. */}
      {example && (
        <Animated.View
          accessibilityViewIsModal
          entering={enterExample}
          style={[
            style.page,
            style.examplePage,
            example.id === "clip"
              ? { paddingLeft: insets.left, paddingRight: insets.right }
              : [pageInsets, footerInset],
          ]}
        >
          {example.id === "clip" ? (
            <ConsentPodcastClipDemo>
              <ExampleHeader title={example.title} onBack={closeExample} />
            </ConsentPodcastClipDemo>
          ) : (
            <>
              <ExampleHeader title={example.title} onBack={closeExample} />
              {example.id === "phrase" ? (
                <ConsentPhraseDemo
                  sampleExplanationLocale={sampleExplanationLocale}
                />
              ) : (
                <ConsentLibraryDemo />
              )}
            </>
          )}
        </Animated.View>
      )}
    </View>
  );
}

function ExampleHeader({
  title,
  onBack,
}: {
  title: string;
  onBack: () => void;
}) {
  const style = useThemedStyles(styles);
  return (
    <View style={style.exampleHeader}>
      <View style={style.exampleNav}>
        <HeaderBackButton
          accessibilityLabel="Back to features"
          onPress={onBack}
        />
        <Text style={style.eyebrow}>Try a sample</Text>
      </View>
      <Text
        accessibilityRole="header"
        style={[style.heading, style.exampleHeading]}
      >
        {title}
      </Text>
    </View>
  );
}

function FeatureRow({
  feature,
  enabled,
  viewed,
  onPreview,
  onChange,
}: {
  feature: Feature;
  enabled: boolean;
  viewed: boolean;
  onPreview: () => void;
  onChange: (enabled: boolean) => void;
}) {
  const { colors } = useMobileTheme();
  const style = useThemedStyles(styles);
  const canToggle = viewed || enabled;
  return (
    <View style={style.feature}>
      <View style={style.featureLine}>
        <StyledPressable
          accessibilityRole="button"
          accessibilityLabel={`${feature.title}. ${viewed ? "Viewed. " : ""}Open example`}
          accessibilityHint={feature.summary}
          onPress={onPreview}
          style={({ pressed }) => [style.openPreview, pressed && style.pressed]}
        >
          <View style={style.featureCopy}>
            <Text style={style.featureTitle}>{feature.title}</Text>
            {viewed ? (
              <View style={style.viewed}>
                <Check size={13} color={colors.text.secondary} />
                <Text style={style.viewedText}>Viewed</Text>
              </View>
            ) : (
              <Text style={style.summary}>{feature.summary}</Text>
            )}
          </View>
          <ForwardChevronIcon size={16} color={colors.text.muted} />
        </StyledPressable>
        {canToggle ? (
          <View style={style.switchSlot}>
            <ExpoSettingsSwitch
              label={
                viewed && !enabled
                  ? `${feature.title}. What’s shared: ${feature.disclosure}`
                  : feature.title
              }
              value={enabled}
              onValueChange={onChange}
            />
          </View>
        ) : (
          <StyledPressable
            accessibilityLabel={feature.title}
            accessibilityHint="Opens an example before you can turn this on"
            accessibilityRole="switch"
            accessibilityState={{ checked: false }}
            onPress={onPreview}
            style={style.switchSlot}
          >
            <View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <ExpoSettingsSwitch value={false} onValueChange={onPreview} />
            </View>
          </StyledPressable>
        )}
      </View>
      {viewed && (
        <View style={style.disclosure}>
          <Text style={style.disclosureText}>
            <Text style={style.disclosureLabel}>What’s shared: </Text>
            {feature.disclosure}
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => {
  const line = StyleSheet.hairlineWidth;
  return {
    page: { flex: 1, backgroundColor: colors.surface.canvas },
    scroll: { flex: 1 },
    rail: {
      alignSelf: "center",
      width: "100%",
      maxWidth: 512,
      paddingHorizontal: 24,
      paddingTop: 22,
      paddingBottom: 24,
    },
    progress: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 12,
      marginBottom: 18,
    },
    progressTrack: { flexDirection: "row", gap: 5 },
    progressBar: {
      height: 4,
      width: 18,
      borderRadius: 2,
      backgroundColor: colors.border.default,
    },
    progressCurrent: { backgroundColor: colors.action.primaryBg },
    eyebrow: {
      color: colors.text.secondary,
      fontSize: 12,
      lineHeight: 18,
      fontWeight: "700",
      letterSpacing: 1,
      textTransform: "uppercase",
    },
    heading: {
      color: colors.text.primary,
      fontFamily: "Merriweather-Bold",
      fontSize: 32,
      lineHeight: 41,
      marginTop: 8,
    },
    intro: {
      color: colors.text.secondary,
      fontSize: 16,
      lineHeight: 24,
      marginTop: 10,
      marginBottom: 26,
    },
    featureList: { gap: 10 },
    feature: {
      borderRadius: 17,
      borderCurve: "continuous",
      borderWidth: line,
      borderColor: colors.border.default,
      backgroundColor: colors.surface.card,
    },
    featureLine: {
      flexDirection: "row",
      alignItems: "center",
      gap: 2,
      paddingEnd: 10,
    },
    openPreview: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      gap: 11,
      paddingVertical: 14,
      paddingStart: 13,
      paddingEnd: 6,
      borderRadius: 17,
      minHeight: 74,
    },
    pressed: { backgroundColor: colors.action.ghostBgHover },
    featureCopy: { flex: 1, gap: 3 },
    featureTitle: {
      color: colors.text.primary,
      fontSize: 16,
      fontWeight: "700",
    },
    summary: { color: colors.text.secondary, fontSize: 13, lineHeight: 17 },
    switchSlot: { minWidth: 53, minHeight: 48, justifyContent: "center" },
    viewed: { flexDirection: "row", alignItems: "center", gap: 4 },
    viewedText: {
      color: colors.text.secondary,
      fontSize: 13,
      fontWeight: "500",
    },
    disclosure: {
      borderStartWidth: 2,
      borderColor: colors.border.default,
      marginStart: 16,
      marginEnd: 16,
      marginTop: 1,
      marginBottom: 15,
      paddingStart: 12,
    },
    disclosureText: {
      color: colors.text.secondary,
      fontSize: 15,
      lineHeight: 22,
    },
    disclosureLabel: { color: colors.text.primary, fontWeight: "600" },
    footer: {
      paddingTop: 12,
      paddingHorizontal: 24,
      borderTopColor: colors.border.subtle,
      borderTopWidth: line,
    },
    actions: { width: "100%", maxWidth: 464, alignSelf: "center", gap: 8 },
    footerText: {
      color: colors.text.secondary,
      fontSize: 14,
      lineHeight: 20,
      textAlign: "center",
      marginBottom: 3,
    },
    examplePage: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
    exampleHeader: {
      alignSelf: "center",
      width: "100%",
      maxWidth: 512,
      paddingHorizontal: 24,
      paddingTop: 6,
    },
    exampleNav: { flexDirection: "row", alignItems: "center", gap: 12 },
    exampleHeading: { fontSize: 25, lineHeight: 34, marginTop: 4 },
  };
});
