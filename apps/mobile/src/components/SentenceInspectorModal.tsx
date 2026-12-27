import React, { useEffect } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
} from "react-native";
import { useSentenceExplainer } from "@noquitlingo/shared";
import type { MessageDescriptor } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { useSettingsStore } from "@noquitlingo/store";
import { BookOpenText, HelpCircle, X } from "lucide-react-native";
import { NativeBottomSheet } from "./ui/NativeBottomSheet";
import { ForwardChevronIcon } from "./ui/DirectionalIcons";
import {
  getSentenceInspectorStageMessageId,
  getSentenceInspectorType,
  getSentenceInspectorTypeMessageId,
  SENTENCE_INSPECTOR_STAGES,
} from "./sentenceInspectorConfig";
import { useMobileTheme } from "../theme/mobileThemeContext";
import { useAiFeaturePermission } from "../features/ai-consent/useAiPermissions";

type SentenceAssistanceTrigger =
  "inspector_opened" | "stage_selected" | "go_deeper";

interface SentenceInspectorModalProps {
  learningLanguage?: string;
  contentLanguage?: string;
  visible: boolean;
  onClose: () => void;
  sentence: string | null;
  unclearType?: string;
  onAssistanceRequested?: (
    stage: number,
    trigger: SentenceAssistanceTrigger,
  ) => void;
}

interface SentenceInspectorModalContentProps extends SentenceInspectorModalProps {
  currentStage: number;
  onSelectStage: (
    stage: number,
    trigger: Exclude<SentenceAssistanceTrigger, "inspector_opened">,
  ) => void;
  explanations: Record<number, string>;
  isLoading: boolean;
  error: string | null;
  errorDescriptor?: MessageDescriptor | null;
  onRetry?: () => void;
}

export const SentenceInspectorModalContent = ({
  visible,
  onClose,
  sentence,
  unclearType,
  currentStage,
  onSelectStage,
  explanations,
  isLoading,
  error,
  errorDescriptor,
  onRetry,
}: SentenceInspectorModalContentProps) => {
  const { formatMessage, t } = useI18n();
  const { nativeWindFallbacks, colors } = useMobileTheme();
  if (!sentence) return null;

  const typeLabel = t(getSentenceInspectorTypeMessageId(unclearType));
  const stageLabel = t(getSentenceInspectorStageMessageId(currentStage));
  const errorMessage = errorDescriptor ? formatMessage(errorDescriptor) : error;

  return (
    <NativeBottomSheet
      visible={visible}
      onDismiss={onClose}
      snapPoints={["100%"]}
      testID="sentence-inspector-sheet"
    >
      <View
        className="flex-1 bg-surface-card overflow-hidden border-t border-border-default"
        style={nativeWindFallbacks.borderTopDefault}
      >
        {/* Header */}
        <View
          className="p-4 border-b border-border-default bg-surface-raised flex-row justify-between items-start"
          style={nativeWindFallbacks.borderBottomDefault}
        >
          <View className="flex-1 pr-4">
            <View className="flex-row items-center mb-2">
              <HelpCircle size={14} color={colors.status.warning} />
              <Text className="text-status-warning-fg text-xs font-mono font-bold ml-2 uppercase">
                {t("learning:sentenceAssistance.inspector.analysisTitle", {
                  type: typeLabel,
                })}
              </Text>
            </View>
            <Text
              className="text-text-primary font-serif leading-6"
              numberOfLines={3}
            >
              {sentence}
            </Text>
          </View>
          <TouchableOpacity
            accessibilityLabel={t(
              "learning:sentenceAssistance.inspector.closeAnalysis",
            )}
            accessibilityRole="button"
            onPress={onClose}
            className="p-2"
          >
            <X size={24} color={colors.text.muted} />
          </TouchableOpacity>
        </View>

        {/* Tabs */}
        <View
          className="flex-row border-b border-border-default bg-surface-card"
          style={nativeWindFallbacks.borderBottomDefault}
        >
          {SENTENCE_INSPECTOR_STAGES.map((stage) => (
            <TouchableOpacity
              key={stage}
              onPress={() => onSelectStage(stage, "stage_selected")}
              className={`flex-1 py-3 items-center border-b-2 ${
                currentStage === stage
                  ? "border-action-primary-bg bg-action-primary-bg/5"
                  : "border-transparent"
              }`}
              style={
                currentStage === stage
                  ? nativeWindFallbacks.primaryBottomBorder
                  : nativeWindFallbacks.borderBottomTransparent
              }
            >
              <Text
                className={`text-xs font-bold uppercase ${
                  currentStage === stage
                    ? "text-action-primary-bg"
                    : "text-text-muted"
                }`}
              >
                {t("learning:sentenceAssistance.stage", { stage })}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* Content */}
        <View className="flex-1 p-4">
          <View className="flex-row items-center mb-4">
            <BookOpenText size={14} color={colors.text.primary} />
            <Text className="text-action-primary-bg text-xs font-bold uppercase ml-2">
              {stageLabel}
            </Text>
            {isLoading && (
              <ActivityIndicator
                size="small"
                color={colors.text.primary}
                className="ml-auto"
              />
            )}
          </View>

          <ScrollView className="flex-1">
            {errorMessage ? (
              <Text className="text-status-warning-fg text-center mt-4">
                {errorMessage}
              </Text>
            ) : null}
            {explanations[currentStage] ? (
              <Text className="text-text-primary text-base font-serif leading-8">
                {/* Simple Markdown cleaning */}
                {
                  explanations[currentStage]
                    .replace(/\*\*(.*?)\*\*/g, "$1") // Remove bold markers
                    .replace(/\*(.*?)\*/g, "$1") // Remove italic markers
                }
              </Text>
            ) : !isLoading && !errorMessage ? (
              <Text className="text-text-muted text-center mt-8">
                {t("learning:sentenceAssistance.inspector.empty")}
              </Text>
            ) : null}
          </ScrollView>
        </View>

        {/* Footer Actions */}
        <View
          className="p-4 border-t border-border-default bg-surface-raised safe-bottom"
          style={nativeWindFallbacks.borderTopDefault}
        >
          {errorMessage || currentStage < 3 ? (
            <TouchableOpacity
              disabled={isLoading}
              onPress={() =>
                errorMessage
                  ? onRetry?.()
                  : onSelectStage(currentStage + 1, "go_deeper")
              }
              className="flex-row items-center justify-center py-3 border border-border-default rounded-lg bg-surface-card"
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-secondary font-bold text-xs uppercase me-2">
                {errorMessage
                  ? t("common:actions.retry")
                  : t("learning:sentenceAssistance.inspector.goDeeper")}
              </Text>
              <ForwardChevronIcon size={16} color={colors.text.muted} />
            </TouchableOpacity>
          ) : (
            <Text className="text-center text-text-muted text-xs">
              {t("learning:sentenceAssistance.inspector.deepestReached")}
            </Text>
          )}
        </View>
      </View>
    </NativeBottomSheet>
  );
};

export const SentenceInspectorModal = ({
  visible,
  onClose,
  sentence,
  learningLanguage: capturedLanguage,
  contentLanguage,
  unclearType,
  onAssistanceRequested,
}: SentenceInspectorModalProps) => {
  const permission = useAiFeaturePermission("phrase", visible);
  const learningLanguage = useSettingsStore((state) => state.learningLanguage);
  const explanationLocale = useSettingsStore(
    (state) => state.explanationLocale,
  );
  const {
    currentStage,
    setCurrentStage,
    explanations,
    isLoading,
    error,
    errorDescriptor,
    fetchExplanation,
  } = useSentenceExplainer(sentence, {
    type: getSentenceInspectorType(unclearType),
    workflow: "reading",
    generationPermission: permission,
    learningLanguage: capturedLanguage ?? learningLanguage,
    contentLanguage,
    explanationLocale: explanationLocale ?? "en-US",
  });

  const openedSentenceRef = React.useRef<string | null>(null);
  const selectStage = React.useCallback(
    (
      stage: number,
      trigger: Exclude<SentenceAssistanceTrigger, "inspector_opened">,
    ) => {
      const normalizedStage = Math.max(1, Math.min(3, Math.floor(stage)));
      if (normalizedStage === currentStage) return;
      setCurrentStage(normalizedStage);
      onAssistanceRequested?.(normalizedStage, trigger);
    },
    [currentStage, onAssistanceRequested, setCurrentStage],
  );

  // Fetch when visible.
  useEffect(() => {
    if (!visible || !sentence) {
      openedSentenceRef.current = null;
      return;
    }
    if (openedSentenceRef.current !== sentence) {
      openedSentenceRef.current = sentence;
      onAssistanceRequested?.(1, "inspector_opened");
    }
    fetchExplanation(currentStage);
  }, [
    visible,
    sentence,
    currentStage,
    fetchExplanation,
    onAssistanceRequested,
  ]);

  return (
    <SentenceInspectorModalContent
      visible={visible}
      onClose={onClose}
      sentence={sentence}
      unclearType={unclearType}
      currentStage={currentStage}
      onSelectStage={selectStage}
      explanations={explanations}
      isLoading={isLoading}
      error={error}
      errorDescriptor={errorDescriptor}
      onRetry={() => void fetchExplanation(currentStage)}
    />
  );
};
