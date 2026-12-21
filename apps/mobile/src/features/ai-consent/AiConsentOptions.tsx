import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { ChevronDown, ChevronUp } from "lucide-react-native";
import {
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Animated, { FadeIn, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getSafeSidePadding } from "../../lib/mobileWindowInsets";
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
import { ConsentLiveCaptionDemo } from "./ConsentLiveCaptionDemo";

type ConsentFeature = {
  id: AiConsentFeature;
  title: string;
  summary: string;
  disclosure: string;
};

export type ConsentOption = ConsentFeature & {
  version: string;
  enabled: boolean;
};

type Props = {
  options: ConsentOption[];
  onChange: (option: ConsentOption, enabled: boolean) => void;
  navigation:
    | {
        finish: () => void;
        madeChoice: boolean;
        embedded?: boolean;
        onPreviewChange?: (open: boolean) => void;
        previewOnly?: boolean;
      }
    | { back: () => void };
  pending?: boolean;
  status?: ReactNode;
  sampleExplanationLocale?: ExplanationLocale | null;
};

// A collapsed preview disclosure must not hide the live disclosure on recovery.
type FeatureVersions = Partial<Record<AiConsentFeature, string | null>>;

const onboardingOrder: Record<AiConsentFeature, number> = {
  phrase: 0,
  library: 1,
  clip: 2,
  live_cc: 3,
  dictation: 4,
};
const onboardingFeatures = Object.keys(onboardingOrder) as AiConsentFeature[];
const isOnboardingFeature = (id: AiConsentFeature) =>
  Platform.OS !== "ios" || id !== "dictation";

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
  const [example, setExample] = useState<ConsentFeature | null>(null);
  const onPreviewChange =
    "finish" in navigation ? navigation.onPreviewChange : undefined;
  const previewOpen = example !== null;
  useLayoutEffect(() => {
    onPreviewChange?.(previewOpen);
  }, [onPreviewChange, previewOpen]);
  const [collapsedVersions, setCollapsedVersions] = useState<FeatureVersions>(
    {},
  );
  const insets = useSafeAreaInsets();
  const style = useThemedStyles(styles);

  const revealDisclosure = useCallback((id: AiConsentFeature) => {
    setCollapsedVersions((current) =>
      current[id] !== undefined ? { ...current, [id]: undefined } : current,
    );
  }, []);

  const closeExample = useCallback(() => {
    if (example) revealDisclosure(example.id);
    setExample(null);
  }, [example, revealDisclosure]);

  function toggleDisclosure(id: AiConsentFeature, version: string | null) {
    setCollapsedVersions((current) => ({
      ...current,
      [id]: current[id] === version ? undefined : version,
    }));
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

  const embedded = "finish" in navigation && navigation.embedded;
  const pageInsets = embedded
    ? undefined
    : {
        paddingTop: insets.top,
        ...getSafeSidePadding(insets),
      };
  const footerInset = { paddingBottom: Math.max(insets.bottom, 16) };
  const finish = "finish" in navigation ? navigation.finish : undefined;
  const previewOnly =
    "finish" in navigation ? navigation.previewOnly : undefined;
  const visibleFeatures: (ConsentOption | ConsentFeature)[] = previewOnly
    ? onboardingFeatures.filter(isOnboardingFeature).map((id) => ({
        id,
        title: t(`settings:aiConsent.${id}.title`),
        summary: t(`settings:aiConsent.${id}.summary`),
        disclosure: t(`settings:aiConsent.offlineSharing.${id}`),
      }))
    : finish
      ? options
          .filter(({ id }) => isOnboardingFeature(id))
          .sort((a, b) => onboardingOrder[a.id] - onboardingOrder[b.id])
      : options;
  const madeChoice =
    "madeChoice" in navigation &&
    (navigation.madeChoice ||
      visibleFeatures.some(
        (feature) => "enabled" in feature && feature.enabled,
      ));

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
          ) : !embedded ? (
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
          ) : null}
          <Text accessibilityRole="header" style={style.heading}>
            {t(
              finish
                ? "settings:aiConsent.welcome"
                : "settings:aiConsent.title",
            )}
          </Text>
          {visibleFeatures.length > 0 ? (
            <>
              <Text style={style.intro}>{t("settings:aiConsent.intro")}</Text>
              <View style={style.featureList}>
                {visibleFeatures.map((feature) => {
                  const option = "version" in feature ? feature : undefined;
                  const version = option?.version ?? null;
                  const expanded = collapsedVersions[feature.id] !== version;
                  return (
                    <FeatureRow
                      key={feature.id}
                      feature={feature}
                      expanded={expanded}
                      onPreview={() => setExample(feature)}
                      onToggleDisclosure={() =>
                        toggleDisclosure(feature.id, version)
                      }
                      permission={
                        option && {
                          enabled: option.enabled,
                          pending,
                          onToggle: () => {
                            if (pending) return;
                            if (!option.enabled && !expanded) {
                              revealDisclosure(option.id);
                              return;
                            }
                            onChange(option, !option.enabled);
                          },
                        }
                      }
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
                  busy={pending}
                  onPress={finish}
                />
              )}
              <SettingsActionButton
                label={t("settings:aiConsent.skip")}
                variant={madeChoice ? "ghost" : "secondary"}
                busy={pending}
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
          style={[style.examplePage, pageInsets, footerInset]}
        >
          <ExampleHeader title={example.title} onBack={closeExample} />
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : undefined}
            enabled={example.id === "library"}
            style={style.exampleScene}
          >
            {example.id === "clip" ? (
              <ConsentPodcastClipDemo />
            ) : example.id === "live_cc" ? (
              <ConsentLiveCaptionDemo />
            ) : example.id === "dictation" ? (
              <ConsentDictationDemo />
            ) : example.id === "phrase" ? (
              <ConsentPhraseDemo
                sampleExplanationLocale={sampleExplanationLocale}
              />
            ) : (
              <ConsentLibraryDemo />
            )}
          </KeyboardAvoidingView>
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
  feature,
  expanded,
  onPreview,
  onToggleDisclosure,
  permission,
}: {
  feature: ConsentFeature;
  expanded: boolean;
  onPreview: () => void;
  onToggleDisclosure: () => void;
  permission?: {
    enabled: boolean;
    pending: boolean;
    onToggle: () => void;
  };
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const style = useThemedStyles(styles);
  const { id, title, summary, disclosure } = feature;
  const sharingLabel = t("settings:aiConsent.sharing");
  const switchDisabled = !permission || permission.pending;
  return (
    <View style={style.feature} testID={`ai-consent-${id}`}>
      <View style={style.featureLine}>
        <StyledPressable
          accessibilityRole="button"
          accessibilityLabel={t("settings:aiConsent.open", { title })}
          accessibilityHint={summary}
          onPress={onPreview}
          style={({ pressed }) => [style.openPreview, pressed && style.pressed]}
        >
          <Text style={style.featureTitle}>{title}</Text>
        </StyledPressable>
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
        {/* Keep the switch in place without presenting a saved value before it loads. */}
        <StyledPressable
          accessibilityLabel={
            expanded && permission?.enabled === false
              ? `${title}. ${sharingLabel} ${disclosure}`
              : title
          }
          accessibilityHint={
            !expanded && permission?.enabled === false
              ? t("settings:aiConsent.disclosureFirst")
              : undefined
          }
          accessibilityRole="switch"
          accessibilityState={{
            checked: permission?.enabled,
            disabled: switchDisabled,
          }}
          disabled={switchDisabled}
          testID={`ai-consent-toggle-${id}`}
          onPress={permission?.onToggle}
          style={style.switchSlot}
        >
          <View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <ExpoSettingsSwitch
              value={permission?.enabled ?? false}
              disabled={!permission}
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
    featureTitle: {
      flex: 1,
      color: colors.text.primary,
      fontSize: 16,
      fontWeight: "700",
    },
    switchSlot: { minWidth: 53, minHeight: 48, justifyContent: "center" },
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
    examplePage: {
      ...StyleSheet.absoluteFill,
      backgroundColor: colors.surface.subtle,
    },
    exampleScene: { flex: 1, paddingHorizontal: 14, paddingTop: 10 },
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
