import {
  View,
  TextInput,
  TouchableOpacity,
  Text,
  Keyboard,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useState } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { useWordExplainer } from "../../src/hooks/useWordExplainer";
import { DictionaryResultView } from "../../src/components/DictionaryResultView";
import { Search, X } from "lucide-react-native";

import { useMobileTheme } from "../../src/theme/mobileThemeContext";
export default function DictionaryScreen() {
  const { t } = useI18n();
  const { surfaces, nativeWindFallbacks, colors } = useMobileTheme();
  const [query, setQuery] = useState("");
  const {
    handleWordClick,
    inspectorData,
    contextExplanation,
    isInspecting,
    isExplaining,
  } = useWordExplainer();

  const handleSearch = () => {
    if (query.trim()) {
      Keyboard.dismiss();
      handleWordClick(query.trim(), "", "");
    }
  };

  return (
    <SafeAreaView
      className="flex-1 bg-surface-canvas"
      style={surfaces.page}
      testID="dictionary-screen"
    >
      {/* Search Header */}
      <View
        className="p-4 border-b border-border-default"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <Text className="text-2xl font-bold font-serif text-text-primary mb-4">
          {t("dictionary:result.title")}
        </Text>
        <View
          className="flex-row items-center bg-surface-card border border-border-default rounded-xl px-3 py-2"
          style={nativeWindFallbacks.borderDefault}
        >
          <TouchableOpacity
            accessibilityLabel={t("common:actions.search")}
            accessibilityRole="button"
            hitSlop={8}
            onPress={handleSearch}
            testID="dictionary-search-submit"
          >
            <Search size={20} color={colors.text.muted} />
          </TouchableOpacity>
          <TextInput
            className="flex-1 ml-2 text-text-primary font-sans text-base h-10"
            testID="dictionary-search-input"
            placeholder={t("dictionary:result.searchPlaceholder")}
            placeholderTextColor={colors.text.muted}
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={handleSearch}
            returnKeyType="search"
            autoCapitalize="none"
          />
          {query.length > 0 && (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={t("dictionary:result.clearSearch")}
              onPress={() => setQuery("")}
            >
              <X size={18} color={colors.text.muted} />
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
