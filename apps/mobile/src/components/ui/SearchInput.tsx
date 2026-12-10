import { TextInput, View } from "react-native";
import type { StyleProp, TextInputProps, ViewStyle } from "react-native";
import { Search } from "lucide-react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import { useMobileTheme } from "../../theme/mobileThemeContext";

interface SearchInputProps extends Pick<
  TextInputProps,
  "accessibilityLabel" | "autoCapitalize" | "autoCorrect"
> {
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  className?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  onSubmitEditing?: () => void;
  returnKeyType?: "search" | "done" | "next";
}

export function SearchInput({
  value,
  onChangeText,
  placeholder,
  accessibilityLabel,
  autoCapitalize,
  autoCorrect,
  className,
  style,
  testID,
  onSubmitEditing,
  returnKeyType = "search",
}: SearchInputProps) {
  const { t } = useI18n();
  const { colors, surfaces } = useMobileTheme();

  return (
    <View
      testID={testID}
      className={`flex-row items-center rounded-xl border px-3 py-2.5 ${className || ""}`.trim()}
      style={[surfaces.input, style]}
    >
      <Search size={14} color={colors.text.muted} />
      <TextInput
        accessibilityLabel={accessibilityLabel}
        autoCapitalize={autoCapitalize}
        autoCorrect={autoCorrect}
        value={value}
        underlineColorAndroid="transparent"
        style={{ paddingVertical: 0, borderWidth: 0 }}
        onChangeText={onChangeText}
        onSubmitEditing={() => onSubmitEditing?.()}
        returnKeyType={returnKeyType}
        placeholder={placeholder ?? t("common:actions.search")}
        placeholderTextColor={colors.text.muted}
        className="ms-2 flex-1 text-text-primary text-sm"
      />
    </View>
  );
}
