import { Host } from "@expo/ui";
import {
  SegmentedButton,
  SingleChoiceSegmentedButtonRow,
  Text,
} from "@expo/ui/jetpack-compose";
import {
  defaultMinSize,
  fillMaxWidth,
  height,
} from "@expo/ui/jetpack-compose/modifiers";
import { useWindowDimensions, View } from "react-native";

import { useMobileTheme } from "../../theme/mobileThemeContext";
import type { AndroidComicReaderSegmentsProps } from "./AndroidComicReaderSegments";

const rowModifiers = [fillMaxWidth(), defaultMinSize({ minHeight: 48 })];
const compactButtonModifiers = [height(36)];
const labelStyle = {
  fontSize: 12,
  fontWeight: "500",
  textAlign: "center",
} as const;

export function AndroidComicReaderSegments<T extends string>({
  value,
  options,
  onValueChange,
  testID,
}: AndroidComicReaderSegmentsProps<T>) {
  const { colorScheme, colors } = useMobileTheme();
  const { fontScale, width } = useWindowDimensions();
  const segmentColors = {
    activeContainerColor: colors.surface.subtle,
    activeContentColor: colors.text.primary,
    activeBorderColor: colors.border.strong,
    inactiveContainerColor: colors.surface.card,
    inactiveContentColor: colors.text.secondary,
    inactiveBorderColor: colors.border.default,
  };
  // Keep 48 dp between row centers, but use a shorter face for short labels.
  // Let Compose size longer translations and larger system text naturally.
  const useCompactFace =
    width >= 280 &&
    fontScale <= 1 &&
    options.every(({ label }) => label.length <= 10);

  return (
    <View testID={testID}>
      <Host colorScheme={colorScheme} matchContents={{ vertical: true }}>
        <SingleChoiceSegmentedButtonRow modifiers={rowModifiers}>
          {options.map((option) => (
            <SegmentedButton
              key={option.value}
              selected={value === option.value}
              onClick={() => onValueChange(option.value)}
              colors={segmentColors}
              modifiers={useCompactFace ? compactButtonModifiers : undefined}
            >
              <SegmentedButton.Label>
                <Text style={labelStyle}>{option.label}</Text>
              </SegmentedButton.Label>
            </SegmentedButton>
          ))}
        </SingleChoiceSegmentedButtonRow>
      </Host>
    </View>
  );
}
