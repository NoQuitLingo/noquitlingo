import { TextInput, View } from "react-native";
import { Search } from "lucide-react-native";
import { surfaceStyles } from "../../styles/surfaces";
import { colorTokens } from "../../styles/tokens";

interface SearchInputProps {
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  className?: string;
}

export function SearchInput({
  value,
  onChangeText,
  placeholder = "Search",
  className,
}: SearchInputProps) {
  return (
    <View
      className={`flex-row items-center rounded-xl border px-3 py-2.5 ${className || ""}`.trim()}
      style={surfaceStyles.input}
    >
      <Search size={14} color={colorTokens.text.muted} />
      <TextInput
        value={value}
        underlineColorAndroid="transparent"
        style={{ paddingVertical: 0, borderWidth: 0 }}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colorTokens.text.muted}
        className="ml-2 flex-1 text-text-primary text-sm"
      />
    </View>
  );
}
