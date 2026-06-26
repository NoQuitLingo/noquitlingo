import { View, TextInput, TouchableOpacity, Text, Keyboard } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useState } from "react";
import { useWordExplainer } from "../../src/hooks/useWordExplainer";
import { DictionaryResultView } from "../../src/components/DictionaryResultView";
import { Search, X } from "lucide-react-native";
import { nativeWindFallbacks } from "../../src/styles/nativeWindFallbacks";
import { surfaceStyles } from "../../src/styles/surfaces";
import { colorTokens } from "../../src/styles/tokens";

export default function DictionaryScreen() {
  const [query, setQuery] = useState("");
  const { 
    handleWordClick, 
    inspectorData, 
    contextExplanation, 
    isInspecting, 
    isExplaining 
  } = useWordExplainer();

  const handleSearch = () => {
    if (query.trim()) {
      Keyboard.dismiss();
      handleWordClick(query.trim(), "", ""); 
    }
  };

  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaceStyles.page}>
      {/* Search Header */}
      <View
        className="p-4 border-b border-border-default"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <Text className="text-2xl font-bold font-serif text-text-primary mb-4">Dictionary</Text>
        <View
          className="flex-row items-center bg-surface-card border border-border-default rounded-xl px-3 py-2"
          style={nativeWindFallbacks.borderDefault}
        >
          <Search size={20} color={colorTokens.text.muted} />
          <TextInput
            className="flex-1 ml-2 text-text-primary font-sans text-base h-10"
            placeholder="Type a word..."
            placeholderTextColor={colorTokens.text.muted}
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={handleSearch}
            returnKeyType="search"
            autoCapitalize="none"
          />
          {query.length > 0 && (
            <TouchableOpacity onPress={() => setQuery("")}>
              <X size={18} color={colorTokens.text.muted} />
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Results */}
      <DictionaryResultView 
        inspectorData={inspectorData}
        contextExplanation={contextExplanation}
        isLoading={isInspecting || isExplaining}
      />
    </SafeAreaView>
  );
}
