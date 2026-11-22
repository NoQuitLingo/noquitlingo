import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronUp } from "lucide-react-native";
import { BackHandler, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { AiConsentFeature } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import type { ExplanationLocale } from "@lumoralingo/shared";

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
} from "../settings/ExpoSettingsControls";
import { ConsentLibraryDemo, ConsentPhraseDemo } from "./ConsentStepThreeDemos";
import { ConsentPodcastClipDemo } from "./ConsentPodcastClipDemo";
import { ConsentDictationDemo } from "./ConsentDictationDemo";

export type ConsentOption = {
  id: AiConsentFeature;
  title: string;
  summary: string;
  disclosure: string;
  version: string;
  enabled: boolean;
};

type Props = {
  options: ConsentOption[];
  onChange: (option: ConsentOption, enabled: boolean) => void;
  navigation:
    { finish: () => void; madeChoice: boolean } | { back: () => void };
  pending?: boolean;
  status?: ReactNode;
  sampleExplanationLocale?: ExplanationLocale | null;
};

type ReviewedDisclosure = { version: string; expanded: boolean };

const enterExample = FadeIn.duration(160).reduceMotion(ReduceMotion.System);
const ignoreSwitchChange = () => {};

export function AiConsentOptions({
  options,
  onChange,
  navigation,
  pending = false,
  status,
  sampleExplanationLocale = null,
}: Props) {
  const { t, formatter } = useI18n();
  const [example, setExample] = useState<ConsentOption | null>(null);
  const [reviewed, setReviewed] = useState<
    Partial<Record<AiConsentFeature, ReviewedDisclosure>>
  >({});
  const insets = useSafeAreaInsets();
  const style = useThemedStyles(styles);

  const revealDisclosure = useCallback(({ id, version }: ConsentOption) => {
    setReviewed((current) => ({
      ...current,
      [id]: { version, expanded: true },
    }));
  }, []);

  const closeExample = useCallback(() => {
    if (example) revealDisclosure(example);
    setExample(null);
  }, [example, revealDisclosure]);

  function toggleDisclosure({ id, version }: ConsentOption) {
    setReviewed((current) => {
      const review = current[id];
      if (review?.version !== version) return current;
      return { ...current, [id]: { version, expanded: !review.expanded } };
    });
  }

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
  const finish = "finish" in navigation ? navigation.finish : undefined;
  const madeChoice = "madeChoice" in navigation && navigation.madeChoice;

  return (
    <View
      style={[style.page, pageInsets]}
      testID={finish ? "ai-consent-onboarding" : "ai-consent-settings"}
    >
      <View
        accessibilityElementsHidden={example !== null}
        importantForAccessibility={example ? "no-hide-descendants" : "auto"}
        pointerEvents={example ? "none" : "auto"}
        style={style.scroll}
      >
        <ScrollView
          style={style.scroll}
          contentContainerStyle={[style.rail, !finish && footerInset]}
        >
          {"back" in navigation ? (
            <HeaderBackButton
              accessibilityLabel={t("common:actions.back")}
              onPress={navigation.back}
            />
          ) : (
            <View style={style.progress}>
              <Text style={style.eyebrow}>
                {t("settings:aiConsent.step", {
                  current: formatter.formatNumber(3),
                  total: formatter.formatNumber(3),
                })}
              </Text>
              <View accessible={false} style={style.progressTrack}>
                <View style={style.progressBar} />
                <View style={style.progressBar} />
                <View style={[style.progressBar, style.progressCurrent]} />
              </View>
            </View>
          )}
          <Text accessibilityRole="header" style={style.heading}>
            {t(
              finish
                ? "settings:aiConsent.welcome"
                : "settings:aiConsent.title",
            )}
          </Text>
          {options.length > 0 ? (
            <>
              <Text style={style.intro}>{t("settings:aiConsent.intro")}</Text>
              <View style={style.featureList}>
                {options.map((option) => {
                  const review = reviewed[option.id];
                  const viewed = review?.version === option.version;
                  const expanded = viewed && review.expanded;
                  return (
                    <FeatureRow
                      key={option.id}
                      option={option}
                      viewed={viewed}
                      expanded={expanded}
                      pending={pending}
                      onPreview={() => setExample(option)}
                      onToggleDisclosure={() => toggleDisclosure(option)}
                      onTogglePermission={() => {
                        if (pending) return;
                        if (option.enabled) onChange(option, false);
                        else if (!viewed) setExample(option);
                        else if (!expanded) revealDisclosure(option);
                        else onChange(option, true);
                      }}
                    />
                  );
                })}
              </View>
            </>
          ) : (
            status
          )}
        </ScrollView>
        {finish && (
          <View style={[style.footer, footerInset]}>
            <View style={style.actions}>
              <Text style={style.footerText}>
                {t("settings:aiConsent.footer")}
              </Text>
              {madeChoice && (
                <SettingsActionButton
                  label={t("common:actions.continue")}
                  variant="primary"
                  disabled={pending}
                  onPress={finish}
                />
              )}
              <SettingsActionButton
                label={t("settings:aiConsent.skip")}
                variant={madeChoice ? "ghost" : "secondary"}
                disabled={pending}
                onPress={finish}
              />
            </View>
          </View>
        )}
      </View>

      {/* The list stays mounted so returning from an example keeps the scroll offset. */}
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
            example.id === "dictation" && style.framedExample,
          ]}
        >
          {example.id === "clip" ? (
            <ConsentPodcastClipDemo>
              <ExampleHeader title={example.title} onBack={closeExample} />
            </ConsentPodcastClipDemo>
          ) : example.id === "dictation" ? (
            <ConsentDictationDemo>
              <ExampleHeader title={example.title} onBack={closeExample} />
            </ConsentDictationDemo>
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
  const { t } = useI18n();
  const style = useThemedStyles(styles);
  return (
    <View style={style.exampleHeader}>
      <HeaderBackButton
        accessibilityLabel={t("settings:aiConsent.backToFeatures")}
        onPress={onBack}
      />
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
  option,
  viewed,
  expanded,
  pending,
  onPreview,
  onToggleDisclosure,
  onTogglePermission,
}: {
  option: ConsentOption;
  viewed: boolean;
  expanded: boolean;
  pending: boolean;
  onPreview: () => void;
  onToggleDisclosure: () => void;
  onTogglePermission: () => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const style = useThemedStyles(styles);
  const { id, title, summary, disclosure, enabled } = option;
  const sharingLabel = t("settings:aiConsent.sharing");
  return (
    <View style={style.feature} testID={`ai-consent-${id}`}>
      <View style={style.featureLine}>
        <StyledPressable
          accessibilityRole="button"
          accessibilityLabel={t(
            viewed
              ? "settings:aiConsent.openViewed"
              : "settings:aiConsent.open",
            { title },
          )}
          accessibilityHint={summary}
          onPress={onPreview}
          style={({ pressed }) => [style.openPreview, pressed && style.pressed]}
        >
          <View style={style.featureCopy}>
            <Text style={style.featureTitle}>{title}</Text>
            {viewed ? (
              <View style={style.viewed}>
                <Check size={13} color={colors.text.secondary} />
                <Text style={style.viewedText}>
                  {t("settings:aiConsent.viewed")}
                </Text>
              </View>
            ) : (
              <Text style={style.summary}>{summary}</Text>
            )}
          </View>
        </StyledPressable>
        {viewed && (
          <StyledPressable
            accessibilityLabel={t("settings:aiConsent.sharingFor", { title })}
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            onPress={onToggleDisclosure}
            style={({ pressed }) => [
              style.disclosureButton,
              pressed && style.pressed,
            ]}
          >
            {expanded ? (
              <ChevronUp size={16} color={colors.text.muted} />
            ) : (
              <ChevronDown size={16} color={colors.text.muted} />
            )}
          </StyledPressable>
        )}
        {/* Keep the native indicator mounted and painted from the saved value.
            The press target handles review and save gating without dimming it. */}
        <StyledPressable
          accessibilityLabel={
            expanded && !enabled
              ? `${title}. ${sharingLabel} ${disclosure}`
              : title
          }
          accessibilityHint={
            !viewed && !enabled
              ? t("settings:aiConsent.previewFirst")
              : undefined
          }
          accessibilityRole="switch"
          accessibilityState={{ checked: enabled, disabled: pending }}
          disabled={pending}
          testID={`ai-consent-toggle-${id}`}
          onPress={onTogglePermission}
          style={style.switchSlot}
        >
          <View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <ExpoSettingsSwitch
              value={enabled}
              onValueChange={ignoreSwitchChange}
            />
          </View>
        </StyledPressable>
      </View>
      {expanded && (
        <View style={style.disclosure}>
          <Text
            style={style.disclosureText}
            testID={`ai-consent-sharing-${id}`}
          >
            <Text style={style.disclosureLabel}>{sharingLabel} </Text>
            {disclosure}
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
    disclosureButton: {
      width: 48,
      height: 48,
      borderRadius: 12,
      alignItems: "center",
      justifyContent: "center",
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
    framedExample: { backgroundColor: colors.surface.subtle },
    exampleHeader: {
      alignSelf: "center",
      width: "100%",
      maxWidth: 512,
      paddingHorizontal: 24,
      paddingTop: 6,
    },
    exampleHeading: { fontSize: 25, lineHeight: 34, marginTop: 4 },
  };
});
