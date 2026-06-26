import { View, Text, ScrollView, ActivityIndicator } from "react-native";
import { nativeWindFallbacks } from "../styles/nativeWindFallbacks";
import { colorTokens } from "../styles/tokens";

interface Props {
  inspectorData: any;
  contextExplanation?: string | null;
  isLoading?: boolean;
}

const getDefinitionText = (sense: any) => {
  if (typeof sense?.definition === "string") return sense.definition;
  if (typeof sense?.definition?.en === "string") return sense.definition.en;
  if (Array.isArray(sense?.definitions)) {
    return sense.definitions.find((item: any) => item?.text)?.text || "";
  }
  return "";
};

const getDisplaySources = (inspectorData: any) => {
  const explicitSources = Array.isArray(inspectorData?.sources)
    ? inspectorData.sources
        .filter((source: any) => source?.found)
        .map((source: any, index: number) => ({
          key: source.sourceId || source.displayName || `source-${index}`,
          label: source.displayName || source.sourceId || `Source ${index + 1}`,
          entries: source.entries || (source.entry ? [source.entry] : []),
        }))
    : [];
  if (explicitSources.length > 0) return explicitSources;

  const fallbackSources = [];
  if (inspectorData?.ldoce?.found) {
    fallbackSources.push({
      key: "ldoce",
      label: "Longman Dictionary",
      entries: inspectorData.ldoce.entries || [],
    });
  }
  if (inspectorData?.collins?.found) {
    fallbackSources.push({
      key: "collins",
      label: "Collins COBUILD",
      entries: inspectorData.collins.entry ? [inspectorData.collins.entry] : [],
    });
  }
  return fallbackSources;
};

export function DictionaryResultView({
  inspectorData,
  contextExplanation,
  isLoading,
}: Props) {
  if (isLoading && !inspectorData) {
    return (
      <View className="flex-1 justify-center items-center p-8">
        <ActivityIndicator size="large" color={colorTokens.text.primary} />
        <Text className="text-text-muted mt-4 font-mono text-xs">
          SEARCHING...
        </Text>
      </View>
    );
  }

  if (!inspectorData && !contextExplanation && !isLoading) {
    return (
      <View className="flex-1 justify-center items-center p-8 opacity-50">
        <Text className="text-text-muted text-center">
          Enter a word to see definitions from active dictionaries.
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

          {getDisplaySources(inspectorData).map((source) => (
            <View key={source.key} className="mb-8">
              <View className="flex-row items-center mb-4">
                <View className="h-4 w-1 bg-action-info-bg mr-2 rounded-full" />
                <Text className="text-action-info-bg font-bold text-xs uppercase tracking-wider font-mono">
                  {source.label}
                </Text>
              </View>
              {source.entries.flatMap((entry: any, entryIndex: number) =>
                (entry?.senses || []).slice(0, 5).map((sense: any, i: number) => (
                  <View
                    key={`${entryIndex}-${i}`}
                    className="mb-4 pl-3 border-l border-border-subtle"
                    style={nativeWindFallbacks.borderLeftSubtle}
                  >
                    {sense.part_of_speech && (
                      <Text className="text-action-info-bg text-xs font-mono mb-1">
                        {sense.part_of_speech}
                      </Text>
                    )}
                    <Text className="text-text-primary text-base font-serif leading-6">
                      {getDefinitionText(sense)}
                    </Text>
                    {sense.examples?.slice(0, 2).map((ex: any, j: number) => (
                      <Text
                        key={j}
                        className="text-text-secondary italic text-sm mt-1 leading-5"
                      >
                        "{ex.text}"
                      </Text>
                    ))}
                  </View>
                )),
              )}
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
            AI Context Analysis
          </Text>
          <Text className="text-text-primary leading-7 font-serif text-base">
            {contextExplanation}
          </Text>
        </View>
      )}
    </ScrollView>
  );
}
