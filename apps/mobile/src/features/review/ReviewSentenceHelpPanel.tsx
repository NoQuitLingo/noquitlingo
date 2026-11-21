import { useCallback, useEffect, useMemo } from "react";
import {
  ActivityIndicator,
  AppState,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import { useFocusEffect } from "expo-router";
import { useSettingsStore } from "@lumoralingo/store";
import {
  useReviewSentenceHelp,
  type ReviewSentenceHelpTarget,
  type ExplanationLocale,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { NativeBottomSheet } from "../../components/ui/NativeBottomSheet";
import {
  DictionaryConversationSection,
  DictionaryConversationComposer,
} from "../../components/DictionaryConversationSection";
import { StreamingSimpleMarkdown } from "../../components/StreamingSimpleMarkdown";
import {
  createMobileContextualLookupStreamClient,
  createMobileFollowUpStreamClient,
} from "../../contextualLookup/mobileContextualLookupStreamClient";
import { useMobileTheme } from "../../theme/mobileThemeContext";

import { useAiFeaturePermission } from "../ai-consent/useAiPermissions";
const explanationClient = createMobileFollowUpStreamClient<
  Record<string, unknown>
>("/api/sentence-study/simplify");
export function MobileReviewSentenceHelpPanel({
  target,
  beforeReveal,
  onHelpExposure,
  reviewTargetKind,
  onClose,
}: {
  target: ReviewSentenceHelpTarget;
  beforeReveal: () => Promise<boolean>;
  onHelpExposure?: Parameters<
    typeof useReviewSentenceHelp
  >[0]["onHelpExposure"];
  reviewTargetKind?: Parameters<
    typeof useReviewSentenceHelp
  >[0]["reviewTargetKind"];
  onClose: () => void;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const learningLanguage = useSettingsStore((s) => s.learningLanguage);
  const explanationLocale = useSettingsStore((s) => s.explanationLocale);
  const { allowed, canUse } = useAiFeaturePermission("phrase");
  const followUpClient = useMemo(
    () =>
      allowed
        ? createMobileContextualLookupStreamClient({ canUse })
        : undefined,
    [allowed, canUse],
  );
  const help = useReviewSentenceHelp({
    target,
    beforeReveal,
    onHelpExposure,
    reviewTargetKind,
    explanationClient,
    followUpClient,
    learningLanguage,
    explanationLocale: explanationLocale as ExplanationLocale,
  });
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") onClose();
    });
    return () => subscription.remove();
  }, [onClose]);
  useFocusEffect(useCallback(() => () => onClose(), [onClose]));
  return (
    <NativeBottomSheet visible onDismiss={onClose} snapPoints={["100%"]}>
      <View style={{ flex: 1 }}>
        <View
          style={{
            padding: 16,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <Text
            style={{
              fontSize: 18,
              fontWeight: "600",
              color: colors.text.primary,
            }}
          >
            {t("learning:reviewWorkspace.help")}
          </Text>
          <Pressable onPress={onClose} hitSlop={12}>
            <Text style={{ color: colors.action.primaryBg }}>
              {t("common:actions.close")}
            </Text>
          </Pressable>
        </View>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: 16 }}
        >
          <Text
            selectable
            style={{
              margin: 16,
              paddingLeft: 12,
              borderLeftWidth: 2,
              borderLeftColor: colors.action.primaryBg,
              color: colors.text.primary,
              fontSize: 17,
              lineHeight: 28,
            }}
          >
            {target.text}
          </Text>
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              gap: 8,
              paddingHorizontal: 16,
            }}
          >
            {([1, 2, 3, 4] as const).map((stage) => (
              <Pressable
                key={stage}
                accessibilityRole="button"
                accessibilityState={{ selected: help.stage === stage }}
                disabled={help.gating}
                onPress={() => void help.requestStage(stage)}
                style={{
                  minHeight: 40,
                  paddingHorizontal: 12,
                  justifyContent: "center",
                  borderRadius: 10,
                  backgroundColor:
                    help.stage === stage
                      ? colors.action.primaryBg
                      : colors.surface.raised,
                }}
              >
                <Text
                  style={{
                    fontSize: 12,
                    color:
                      help.stage === stage
                        ? colors.text.inverse
                        : colors.text.secondary,
                  }}
                >
                  {t(`learning:reviewWorkspace.stage${stage}`)}
                </Text>
              </Pressable>
            ))}
          </View>
          <View style={{ padding: 16 }}>
            <StreamingSimpleMarkdown
              isStreaming={help.loading}
              revealKey={`${target.key}:${help.stage}`}
              style={{ color: colors.text.primary }}
            >
              {help.results[help.stage] ?? ""}
            </StreamingSimpleMarkdown>
            {help.loading || help.gating ? <ActivityIndicator /> : null}
            {help.error ? (
              <Pressable
                onPress={() =>
                  void (help.unclearError
                    ? help.reportStillUnclear()
                    : help.requestStage(help.stage))
                }
              >
                <Text style={{ color: colors.status.errorFg }}>
                  {t("learning:sentenceAssistance.errors.message")} ·{" "}
                  {t("common:actions.retry")}
                </Text>
              </Pressable>
            ) : null}
          </View>
          {reviewTargetKind ? (
            <Pressable
              testID="review-target-still-unclear"
              accessibilityRole="button"
              accessibilityState={{
                selected: help.reportedUnclear,
                disabled:
                  help.reportedUnclear ||
                  help.loading ||
                  help.gating ||
                  (allowed && !help.conversation.data.canSubmit),
              }}
              disabled={
                help.reportedUnclear ||
                help.loading ||
                help.gating ||
                (allowed && !help.conversation.data.canSubmit)
              }
              onPress={() => void help.reportStillUnclear()}
              style={{
                minHeight: 44,
                marginHorizontal: 16,
                marginBottom: 12,
                paddingHorizontal: 12,
                justifyContent: "center",
                alignItems: "center",
                borderRadius: 10,
                backgroundColor: help.reportedUnclear
                  ? colors.action.primaryBg
                  : colors.surface.raised,
              }}
            >
              <Text
                style={{
                  color: help.reportedUnclear
                    ? colors.text.inverse
                    : colors.text.secondary,
                }}
              >
                {t("learning:sentenceReview.stillUnclear")}
              </Text>
            </Pressable>
          ) : null}
          {allowed ? (
            <DictionaryConversationSection conversation={help.conversation} />
          ) : null}
        </ScrollView>
        {allowed ? (
          <DictionaryConversationComposer
            conversation={help.conversation}
            sessionKey={target.key}
          />
        ) : null}
      </View>
    </NativeBottomSheet>
  );
}
