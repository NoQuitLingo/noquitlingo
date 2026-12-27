import { memo } from "react";
import { Pressable, Text, View } from "react-native";
import { ChevronDown, ChevronUp, SlidersHorizontal } from "lucide-react-native";
import {
  useLabToolPicker,
  type LabToolPickerProps,
} from "@noquitlingo/shared/assistant";
import { useI18n } from "@noquitlingo/i18n/react";
import { SearchInput } from "../../../components/ui/SearchInput";
import { useMobileTheme } from "../../../theme/mobileThemeContext";
import {
  ExpoSettingsCheckbox,
  SettingsActionButton,
} from "../../settings/ExpoSettingsControls";

export const LabToolPicker = memo(function LabToolPicker(
  props: LabToolPickerProps,
) {
  const { t } = useI18n();
  const p = useLabToolPicker(props);
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const Chevron = p.open ? ChevronUp : ChevronDown;
  return (
    <View
      style={nativeWindFallbacks.borderDefault}
      className="rounded-xl border border-border-default bg-surface-card"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={p.summary}
        accessibilityState={{ expanded: p.open }}
        testID="assistant-tool-picker"
        onPress={p.toggleOpen}
        className="min-h-12 flex-row items-center gap-3 rounded-xl px-4 py-2 active:opacity-70"
      >
        <SlidersHorizontal
          size={18}
          color={colors.text.secondary}
          accessible={false}
        />
        <Text className="flex-1 font-semibold text-text-primary">
          {p.summary}
        </Text>
        <Chevron size={16} color={colors.text.secondary} accessible={false} />
      </Pressable>
      {p.open && (
        <View
          style={nativeWindFallbacks.borderTopSubtle}
          className="gap-3 border-t border-border-subtle px-3 py-3"
        >
          <SearchInput
            accessibilityLabel={p.searchLabel}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={p.searchLabel}
            value={p.query}
            onChangeText={p.setQuery}
          />
          {(p.editable || p.filtering) && (
            <View className="flex-row flex-wrap gap-1">
              {p.editable && (
                <>
                  <SettingsActionButton
                    size="sm"
                    variant="secondary"
                    label={p.selectAllLabel}
                    onPress={p.selectAll}
                    disabled={p.allSelected}
                  />
                  <SettingsActionButton
                    size="sm"
                    variant="ghost"
                    label={p.selectNoneLabel}
                    onPress={p.selectNone}
                    disabled={p.noneSelected}
                  />
                </>
              )}
              {p.filtering && (
                <SettingsActionButton
                  size="sm"
                  variant="ghost"
                  label={p.clearLabel}
                  onPress={() => p.setQuery("")}
                />
              )}
            </View>
          )}
          {p.groups.map(({ label, tools }) => (
            <View key={label} className="gap-2">
              <Text
                accessibilityRole="header"
                className="text-sm font-semibold text-text-primary"
              >
                {label}{" "}
                <Text className="font-normal text-text-secondary">
                  ({tools.length})
                </Text>
              </Text>
              <View
                style={nativeWindFallbacks.borderDefault}
                className="overflow-hidden rounded-lg border border-border-default"
              >
                {tools.map(({ name, title, hint, checked }, index) => (
                  <Pressable
                    key={name}
                    accessibilityRole="checkbox"
                    accessibilityLabel={title}
                    accessibilityHint={t(
                      "podcast:transcription.action.a11yNoState",
                      { label: name, description: hint },
                    )}
                    accessibilityState={{ checked, disabled: !p.editable }}
                    disabled={!p.editable}
                    testID={`assistant-tool-${name}`}
                    onPress={() => p.toggle(name)}
                    style={
                      index ? nativeWindFallbacks.borderTopSubtle : undefined
                    }
                    className={`min-h-12 flex-row items-center gap-2 px-3 py-2 active:bg-surface-subtle ${index ? "border-t border-border-subtle" : ""}`}
                  >
                    <View className="min-w-0 flex-1">
                      <View className="flex-row flex-wrap items-baseline gap-x-2">
                        <Text className="text-sm font-semibold text-text-primary">
                          {title}
                        </Text>
                        <Text className="font-mono text-xs text-text-muted">
                          {name}
                        </Text>
                      </View>
                      <Text className="text-xs leading-5 text-text-secondary">
                        {hint}
                      </Text>
                    </View>
                    <View
                      pointerEvents="none"
                      accessibilityElementsHidden
                      importantForAccessibility="no-hide-descendants"
                    >
                      <ExpoSettingsCheckbox
                        value={checked}
                        disabled={!p.editable}
                        onValueChange={() => p.toggle(name)}
                      />
                    </View>
                  </Pressable>
                ))}
              </View>
            </View>
          ))}
          {!p.groups.length && (
            <Text
              accessibilityLiveRegion="polite"
              className="text-sm text-text-secondary"
            >
              {p.emptyText}
            </Text>
          )}
          <Text className="text-xs leading-5 text-text-secondary">
            {p.footer}
          </Text>
        </View>
      )}
    </View>
  );
});
