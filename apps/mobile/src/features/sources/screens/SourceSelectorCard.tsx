import { Pressable, Text, View } from "react-native";
import type { LocalSourceLibrarySource } from "@lumoralingo/api";
import { BookOpen, Headphones, Images } from "lucide-react-native";

import { styles } from "./SourcesScreen.styles";
import { useThemedStyles } from "../../../theme/mobileThemeContext";
import { useMobileTheme } from "../../../theme/mobileThemeContext";

type SourceSelectorCardProps = {
  activeSource: LocalSourceLibrarySource | null;
  sources: LocalSourceLibrarySource[];
  onSelectSource: (sourceId: string) => void;
};

const formatItemCount = (count: number) =>
  `${count} ${count === 1 ? "item" : "items"}`;

const formatCompactCount = (count: number) => {
  if (count >= 1000) return `${Math.floor(count / 100) / 10}k`;
  return String(count);
};

const formatSourceTypeShortLabel = (source: LocalSourceLibrarySource) => {
  if (source.source_type === "reading") return "Books";
  if (source.source_type === "visual-reading") return "Comics";
  return "Audio";
};

const getSourceIcon = (source: LocalSourceLibrarySource) => {
  if (source.source_type === "audiobook") return Headphones;
  if (source.source_type === "visual-reading") return Images;
  return BookOpen;
};

export function SourceSelectorCard({
  activeSource,
  sources,
  onSelectSource,
}: SourceSelectorCardProps) {
  const themedStyles = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  return (
    <View style={themedStyles.sourceSelectorSection}>
      <View
        accessibilityLabel="Source shelves"
        style={themedStyles.sourceSegmentedControl}
      >
        {sources.map((source) => {
          const active = source.source_id === activeSource?.source_id;
          const sourceItemCount = source.item_count ?? source.items.length;
          const label = formatSourceTypeShortLabel(source);
          const Icon = getSourceIcon(source);
          return (
            <Pressable
              key={source.source_id}
              accessibilityLabel={`${label} shelf, ${formatItemCount(sourceItemCount)}`}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => onSelectSource(source.source_id)}
              style={[
                themedStyles.sourceSegmentButton,
                active
                  ? themedStyles.sourceSegmentButtonActive
                  : themedStyles.sourceSegmentButtonInactive,
              ]}
            >
              <Icon
                size={15}
                color={active ? colors.text.inverse : colors.text.secondary}
              />
              <Text
                className={`text-xs font-semibold ${
                  active ? "text-text-inverse" : "text-text-secondary"
                }`}
                numberOfLines={1}
              >
                {label}
              </Text>
              <View
                style={
                  active
                    ? themedStyles.sourceSegmentCountActive
                    : themedStyles.sourceSegmentCountInactive
                }
              >
                <Text
                  className={`text-[10px] font-semibold ${
                    active ? "text-text-inverse" : "text-text-muted"
                  }`}
                >
                  {formatCompactCount(sourceItemCount)}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
