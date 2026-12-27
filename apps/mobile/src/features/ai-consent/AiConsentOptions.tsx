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
import type { AiConsentFeature } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import type { ExplanationLocale } from "@noquitlingo/shared";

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
  updatedLabel?: string;
};

export type ConsentOption = ConsentFeature & {
  version: string;
  enabled: boolean;
  alignmentReview?: boolean;
};

type Props = {
  options?: ConsentOption[];
  onChange?: (option: ConsentOption, enabled: boolean) => void;
  navigation:
    | {
        finish: () => void;
        embedded?: boolean;
        onPreviewChange?: (open: boolean) => void;
      }
    | { back: () => void };
  pending?: boolean;
  status?: ReactNode;
  sampleExplanationLocale?: ExplanationLocale | null;
};

type FeatureVersions = Partial<Record<AiConsentFeature, string | null>>;
const onboardingFeatures: AiConsentFeature[] = [
  "phrase",
  "library",
  "clip",
  "dictation",
  "live_cc",
];

const enterExample = FadeIn.duration(160).reduceMotion(ReduceMotion.System);
const ignoreSwitchChange = () => {};

export function AiConsentOptions({
  options = [],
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
  const [expandedVersions, setExpandedVersions] = useState<FeatureVersions>({});
  const insets = useSafeAreaInsets();
  const style = useThemedStyles(styles);

  const closeExample = useCallback(() => setExample(null), []);
  function toggleDisclosure(id: AiConsentFeature, version: string | null) {
    setExpandedVersions((current) => ({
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
  const visibleFeatures: (ConsentOption | ConsentFeature)[] = finish
    ? onboardingFeatures.map((id) => ({
        id,
        title: t(`settings:aiConsent.${id}.title`),
        summary: t(`settings:aiConsent.${id}.summary`),
        disclosure: "",
      }))
    : options;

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
          contentContainerStyle={[
            style.rail,
            !finish && style.settingsRail,
            !finish && footerInset,
          ]}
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
              {finish && (
                <Text style={style.intro}>{t("settings:aiConsent.intro")}</Text>
              )}
              <View style={[style.featureList, !finish && style.settingsList]}>
                {visibleFeatures.map((feature) => {
                  const option = "version" in feature ? feature : undefined;
                  const version = option?.version ?? null;
                  const expanded = expandedVersions[feature.id] === version;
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
                          onToggle: () => onChange?.(option, !option.enabled),
                          allowAlignment: option.alignmentReview
                            ? () => onChange?.(option, true)
                            : undefined,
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
              <SettingsActionButton
                label={t("settings:aiConsent.finish")}
                variant="primary"
                onPress={finish}
              />
              <SettingsActionButton
                label={t("settings:aiConsent.skip")}
                variant="ghost"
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
            enabled={example.id === "library" || example.id === "dictation"}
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
    allowAlignment?: () => void;
  };
}) {
  const { t, formatter } = useI18n();
  const { colors } = useMobileTheme();
  const style = useThemedStyles(styles);
  const { id, title, summary, disclosure, updatedLabel } = feature;
  const label = permission
    ? t("settings:aiConsent.sharingFor", { title })
    : t("settings:aiConsent.open", { title });
  return (
    <View style={style.feature} testID={`ai-consent-${id}`}>
      <View style={style.featureLine}>
        <StyledPressable
          accessibilityRole="button"
          accessibilityLabel={
            updatedLabel
              ? formatter.formatList([label, updatedLabel], { type: "unit" })
              : label
          }
          accessibilityHint={permission ? undefined : summary}
          accessibilityState={permission ? { expanded } : undefined}
          onPress={permission ? onToggleDisclosure : onPreview}
          style={({ pressed }) => [
            style.openPreview,
            permission && style.setting,
            pressed && style.pressed,
          ]}
        >
          <View style={[style.featureInfo, updatedLabel && style.inlineTitle]}>
            <Text style={style.featureTitle}>{title}</Text>
            {updatedLabel && (
              <View style={style.updated}>
                <View style={style.updatedDot} />
                <Text style={style.updatedLabel}>{updatedLabel}</Text>
              </View>
            )}
            {!permission && <Text style={style.featureSummary}>{summary}</Text>}
          </View>
          {permission ? (
            expanded ? (
              <ChevronUp size={17} color={colors.text.muted} />
            ) : (
              <ChevronDown size={17} color={colors.text.muted} />
            )
          ) : (
            <ForwardChevronIcon size={18} color={colors.text.muted} />
          )}
        </StyledPressable>
        {permission && (
          <StyledPressable
            accessibilityLabel={title}
            accessibilityRole="switch"
            accessibilityState={{
              checked: permission.enabled,
              disabled: permission.pending,
            }}
            disabled={permission.pending}
            testID={`ai-consent-toggle-${id}`}
            onPress={permission.onToggle}
            style={style.switchSlot}
          >
            <View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <ExpoSettingsSwitch
                value={permission.enabled}
                onValueChange={ignoreSwitchChange}
              />
            </View>
          </StyledPressable>
        )}
      </View>
      {expanded && (
        <View style={style.disclosure}>
          <Text
            style={style.disclosureText}
            testID={`ai-consent-sharing-${id}`}
          >
            {disclosure}
          </Text>
          {permission?.allowAlignment && (
            <SettingsActionButton
              variant="secondary"
              label={t("settings:aiConsent.allowAlignment")}
              busy={permission.pending}
              onPress={permission.allowAlignment}
            />
          )}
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
    settingsRail: { paddingHorizontal: 16 },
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
    settingsList: { marginTop: 18 },
    setting: { minHeight: 56, paddingVertical: 11 },
    featureInfo: { flex: 1, gap: 4 },
    inlineTitle: {
      flexDirection: "row",
      alignItems: "center",
      flexWrap: "wrap",
      columnGap: 8,
    },
    updated: { flexDirection: "row", alignItems: "center", gap: 6 },
    updatedDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: colors.status.updatedDot,
    },
    updatedLabel: {
      flexShrink: 1,
      color: colors.status.updated,
      fontSize: 13,
      lineHeight: 18,
      fontWeight: "500",
    },
    featureSummary: {
      fontSize: 14,
      lineHeight: 19,
      color: colors.text.secondary,
    },
    featureTitle: {
      color: colors.text.primary,
      fontSize: 16,
      fontWeight: "700",
    },
    switchSlot: { minWidth: 53, minHeight: 48, justifyContent: "center" },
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
    footer: {
      paddingTop: 12,
      paddingHorizontal: 24,
      borderTopColor: colors.border.subtle,
      borderTopWidth: line,
    },
    actions: { width: "100%", maxWidth: 464, alignSelf: "center", gap: 8 },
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
