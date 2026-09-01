import React, { useEffect } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
} from "react-native";
import { useSentenceExplainer } from "@lumoralingo/shared";
import { BookOpenText, ChevronRight, HelpCircle, X } from "lucide-react-native";
import { nativeWindFallbacks } from "../styles/nativeWindFallbacks";
import { colorTokens } from "../styles/tokens";
import { NativeBottomSheet } from "./ui/NativeBottomSheet";
import {
  getSentenceInspectorType,
  SENTENCE_INSPECTOR_STAGE_LABELS,
  SENTENCE_INSPECTOR_STAGES,
} from "./sentenceInspectorConfig";

type SentenceAssistanceTrigger =
  "inspector_opened" | "stage_selected" | "go_deeper";

interface SentenceInspectorModalProps {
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
}: SentenceInspectorModalContentProps) => {
  if (!sentence) return null;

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
              <HelpCircle size={14} color={colorTokens.status.warning} />
              <Text className="text-status-warning-fg text-xs font-mono font-bold ml-2 uppercase">
                {unclearType || "SENTENCE"} ANALYSIS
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
            accessibilityLabel="Close sentence analysis"
            accessibilityRole="button"
            onPress={onClose}
            className="p-2"
          >
            <X size={24} color={colorTokens.text.muted} />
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
                Stage {stage}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* Content */}
        <View className="flex-1 p-4">
          <View className="flex-row items-center mb-4">
            <BookOpenText size={14} color={colorTokens.text.primary} />
            <Text className="text-action-primary-bg text-xs font-bold uppercase ml-2">
              {SENTENCE_INSPECTOR_STAGE_LABELS[currentStage]}
            </Text>
            {isLoading && (
              <ActivityIndicator
                size="small"
                color={colorTokens.text.primary}
                className="ml-auto"
              />
            )}
          </View>

          <ScrollView className="flex-1">
            {error ? (
              <Text className="text-status-warning-fg text-center mt-4">
                {error}
              </Text>
            ) : explanations[currentStage] ? (
              <Text className="text-text-primary text-base font-serif leading-8">
                {/* Simple Markdown cleaning */}
                {
                  explanations[currentStage]
                    .replace(/\*\*(.*?)\*\*/g, "$1") // Remove bold markers
                    .replace(/\*(.*?)\*/g, "$1") // Remove italic markers
                }
              </Text>
            ) : !isLoading ? (
              <Text className="text-text-muted text-center mt-8">
                Tap a stage to analyze
              </Text>
            ) : null}
          </ScrollView>
        </View>

        {/* Footer Actions */}
        <View
          className="p-4 border-t border-border-default bg-surface-raised safe-bottom"
          style={nativeWindFallbacks.borderTopDefault}
        >
          {currentStage < 3 ? (
            <TouchableOpacity
              onPress={() => onSelectStage(currentStage + 1, "go_deeper")}
              className="flex-row items-center justify-center py-3 border border-border-default rounded-lg bg-surface-card"
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-secondary font-bold text-xs uppercase mr-2">
                Still Unclear? Go Deeper
              </Text>
              <ChevronRight size={16} color={colorTokens.text.muted} />
            </TouchableOpacity>
          ) : (
            <Text className="text-center text-text-muted text-xs">
              Deepest explanation level reached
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
  unclearType,
  onAssistanceRequested,
}: SentenceInspectorModalProps) => {
  const {
    currentStage,
    setCurrentStage,
    explanations,
    isLoading,
    error,
    fetchExplanation,
  } = useSentenceExplainer(sentence, getSentenceInspectorType(unclearType));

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
    />
  );
};
