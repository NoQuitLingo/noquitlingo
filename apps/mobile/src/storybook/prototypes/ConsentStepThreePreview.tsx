import { useState } from "react";
import { Platform, ScrollView, Text } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ExplanationLocale } from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  AiConsentOptions,
  type ConsentOption,
} from "../../features/ai-consent/AiConsentOptions";
import { SettingsActionButton } from "../../features/settings/ExpoSettingsControls";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

// Prototype copy is for layout review only. This route never saves consent.
const features: Omit<ConsentOption, "version" | "enabled">[] = [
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
];

export default function ConsentStepThreePreview({
  sampleExplanationLocale,
}: {
  sampleExplanationLocale: ExplanationLocale | null;
}) {
  const [screen, setScreen] = useState<"welcome" | "settings" | "finished">(
    "welcome",
  );
  const [choices, setChoices] = useState<
    Partial<Record<ConsentOption["id"], boolean>>
  >({});
  const insets = useSafeAreaInsets();
  const style = useThemedStyles(styles);
  const { t } = useI18n();
  const options: Omit<ConsentOption, "version" | "enabled">[] = [
    ...features,
    {
      id: "dictation",
      title: t("settings:aiConsent.dictation.title"),
      summary: t("settings:aiConsent.dictation.summary"),
      disclosure: t("settings:aiConsent.dictation.disclosure", {
        recipients: Platform.OS === "ios" ? "Apple" : "Alibaba Cloud",
      }),
    },
    {
      id: "live_cc",
      title: t("settings:aiConsent.live_cc.title"),
      summary: t("settings:aiConsent.live_cc.summary"),
      disclosure: t("settings:aiConsent.live_cc.disclosure", {
        recipients: "Alibaba Cloud",
      }),
    },
  ];
  const finish = () => setScreen("finished");
  if (screen === "finished") {
    return (
      <ScrollView
        style={style.page}
        contentContainerStyle={[style.rail, { paddingTop: insets.top + 24 }]}
      >
        <Text accessibilityRole="header" style={style.heading}>
          You’re ready to learn
        </Text>
        <Text style={style.intro}>You can review your choices anytime.</Text>
        <SettingsActionButton
          label="AI permissions"
          variant="primary"
          onPress={() => setScreen("settings")}
        />
      </ScrollView>
    );
  }
  return (
    <AiConsentOptions
      key={screen}
      options={options.map((option) => ({
        ...option,
        enabled: choices[option.id] === true,
        version: "preview",
      }))}
      navigation={
        screen === "welcome"
          ? { finish, madeChoice: Object.keys(choices).length > 0 }
          : { back: finish }
      }
      onChange={({ id }, enabled) =>
        setChoices((current) => ({ ...current, [id]: enabled }))
      }
      sampleExplanationLocale={sampleExplanationLocale}
    />
  );
}

const styles = createThemedStyles(({ colors }) => ({
  page: { flex: 1, backgroundColor: colors.surface.canvas },
  rail: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 512,
    paddingHorizontal: 24,
    gap: 16,
  },
  heading: {
    color: colors.text.primary,
    fontFamily: "Merriweather-Bold",
    fontSize: 32,
    lineHeight: 41,
  },
  intro: { color: colors.text.secondary, fontSize: 16, lineHeight: 24 },
}));
