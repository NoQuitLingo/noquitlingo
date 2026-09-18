import { Pressable, Text, View } from "react-native";
import type { LocalSourceLibrarySource } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { BookOpen, Headphones, Images } from "lucide-react-native";

import { SOURCE_SHELVES, formatSourceTypeLabel } from "./SourcesScreen.helpers";
import { styles } from "./SourcesScreen.styles";
import { useThemedStyles } from "../../../theme/mobileThemeContext";
import { useMobileTheme } from "../../../theme/mobileThemeContext";

type SourceSelectorCardProps = {
  activeSourceId: string | null;
  sources: LocalSourceLibrarySource[];
  onSelectSource: (sourceId: string) => void;
};

const getSourceIcon = (source: (typeof SOURCE_SHELVES)[number]) => {
  if (source.source_type === "audiobook") return Headphones;
  if (source.source_type === "visual-reading") return Images;
  return BookOpen;
};

export function SourceSelectorCard({
  activeSourceId,
  sources,
  onSelectSource,
}: SourceSelectorCardProps) {
  const themedStyles = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const { formatter, t } = useI18n();
  return (
    <View style={themedStyles.sourceSelectorSection}>
      <View
        accessibilityLabel={t("sources:library.a11y.sourceShelves")}
        style={themedStyles.sourceSegmentedControl}
      >
        {SOURCE_SHELVES.map((source) => {
          const active = source.source_id === activeSourceId;
          const metadata = sources.find(
            (entry) => entry.source_id === source.source_id,
          );
          const sourceItemCount = metadata
            ? (metadata.item_count ?? metadata.items.length)
            : null;
          const label = formatSourceTypeLabel(source.source_type, t);
          const countLabel =
            sourceItemCount == null
              ? null
              : t("sources:library.itemCount", {
                  count: sourceItemCount,
                  formattedCount: formatter.formatNumber(sourceItemCount),
                });
          const Icon = getSourceIcon(source);
          return (
            <Pressable
              key={source.source_id}
              accessibilityLabel={
                countLabel == null
                  ? label
                  : t("sources:library.a11y.shelf", {
                      type: label,
                      count: countLabel,
                    })
              }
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
                style={[
                  themedStyles.sourceSegmentCountSlot,
                  active
                    ? themedStyles.sourceSegmentCountActive
                    : themedStyles.sourceSegmentCountInactive,
                  sourceItemCount == null
                    ? themedStyles.sourceSegmentCountPending
                    : null,
                ]}
              >
                <Text
                  className={`text-[10px] font-semibold ${
                    active ? "text-text-inverse" : "text-text-muted"
                  }`}
                >
                  {sourceItemCount == null
                    ? ""
                    : formatter.formatNumber(sourceItemCount, {
                        maximumFractionDigits: 1,
                        notation: "compact",
                      })}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
