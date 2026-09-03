import { View, Text, ScrollView, ActivityIndicator } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import DictionaryResults from "./DictionaryResults";
import { useMobileTheme } from "../theme/mobileThemeContext";

interface Props {
  inspectorData: any;
  contextExplanation?: string | null;
  isLoading?: boolean;
}

const getDisplaySources = (
  inspectorData: any,
  fallbackLabel: (index: number) => string,
) => {
  const explicitSources = Array.isArray(inspectorData?.sources)
    ? inspectorData.sources
        .filter((source: any) => source?.found)
        .map((source: any, index: number) => ({
          key: source.sourceId || source.displayName || `source-${index}`,
          label:
            source.displayName || source.sourceId || fallbackLabel(index + 1),
          entries: source.entries || (source.entry ? [source.entry] : []),
        }))
    : [];
  return explicitSources;
};

export function DictionaryResultView({
  inspectorData,
  contextExplanation,
  isLoading,
}: Props) {
  const { t, formatter } = useI18n();
  const { colors, nativeWindFallbacks } = useMobileTheme();
  if (isLoading && !inspectorData) {
    return (
      <View className="flex-1 justify-center items-center p-8">
        <ActivityIndicator size="large" color={colors.text.primary} />
        <Text className="text-text-muted mt-4 font-mono text-xs">
          {t("dictionary:status.searching")}
        </Text>
      </View>
    );
  }

  if (!inspectorData && !contextExplanation && !isLoading) {
    return (
      <View className="flex-1 justify-center items-center p-8 opacity-50">
        <Text className="text-text-muted text-center">
          {t("dictionary:result.empty")}
        </Text>
      </View>
    );
  }

  return (
    <ScrollView
      className="flex-1"
      contentContainerStyle={{ padding: 24, paddingBottom: 100 }}
      showsVerticalScrollIndicator={false}
    >
      {/* Dictionary Entries */}
      {inspectorData && (
        <View className="mb-8">
          {/* Word Header if not shown elsewhere */}
          <Text className="text-3xl font-serif font-bold text-text-primary mb-6">
            {inspectorData.word}
          </Text>

          {getDisplaySources(inspectorData, (index) =>
            t("dictionary:sources.numbered", {
              formattedNumber: formatter.formatNumber(index),
            }),
          ).map((source) => (
            <View key={source.key} className="mb-8">
              <View className="flex-row items-center mb-4">
                <View className="h-4 w-1 bg-action-info-bg mr-2 rounded-full" />
                <Text className="text-action-info-bg font-bold text-xs uppercase tracking-wider font-mono">
                  {source.label}
                </Text>
              </View>
              <DictionaryResults
                word={inspectorData.word || ""}
                source={source.label}
                entries={source.entries}
              />
            </View>
          ))}
        </View>
      )}

      {/* AI Context */}
      {contextExplanation && (
        <View
          className="bg-surface-card p-5 rounded-xl border border-status-success-fg/30 mb-8"
          style={nativeWindFallbacks.successSoft}
        >
          <Text className="text-status-success-fg font-bold mb-3 text-xs uppercase tracking-wider font-mono">
            {t("dictionary:result.contextAnalysis")}
          </Text>
          <Text className="text-text-primary leading-7 font-serif text-base">
            {contextExplanation}
          </Text>
        </View>
      )}
    </ScrollView>
  );
}
