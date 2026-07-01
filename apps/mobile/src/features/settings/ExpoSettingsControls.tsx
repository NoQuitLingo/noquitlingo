import {
  Checkbox as ExpoCheckbox,
  Host,
  Switch as ExpoSwitch,
} from "@expo/ui";
import {
  Checkbox as ComposeCheckbox,
  Switch as ComposeSwitch,
} from "@expo/ui/jetpack-compose";
import { testID as composeTestID } from "@expo/ui/jetpack-compose/modifiers";
import { tint } from "@expo/ui/swift-ui/modifiers";
import { Picker } from "@expo/ui/community/picker";
import SegmentedControl from "@expo/ui/community/segmented-control";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { ViewStyle } from "react-native";
import { colorTokens, rgbaToken } from "../../styles/tokens";

type PickerValue = string | number;

export type ExpoSettingsPickerOption<T extends PickerValue> = {
  label: string;
  value: T;
};

type ExpoSettingsSwitchProps = {
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  testID?: string;
};

type ExpoSettingsPickerProps<T extends PickerValue> = {
  value: T;
  options: ExpoSettingsPickerOption<T>[];
  onValueChange: (value: T) => void;
  enabled?: boolean;
  testID?: string;
};

type ExpoSettingsSegmentedControlProps<T extends string> = {
  value: T;
  options: ExpoSettingsPickerOption<T>[];
  onValueChange: (value: T) => void;
  enabled?: boolean;
  testID?: string;
};

type ExpoSettingsCheckboxProps = {
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  testID?: string;
};

const switchHostStyle: ViewStyle = {
  alignItems: "flex-end",
  flexShrink: 1,
  justifyContent: "center",
  maxWidth: "100%",
  minWidth: 52,
};

const pickerHostStyle: ViewStyle = {
  alignItems: "flex-end",
  flexShrink: 1,
  justifyContent: "center",
  maxWidth: "100%",
  minWidth: 0,
  width: "100%",
};

const pickerStyle: ViewStyle = {
  maxWidth: "100%",
  minWidth: 0,
  width: "100%",
};

const segmentedControlStyle: ViewStyle = {
  alignSelf: "stretch",
  maxWidth: "100%",
  minWidth: "100%",
  width: "100%",
};

const checkboxHostStyle: ViewStyle = {
  alignItems: "center",
  height: 44,
  justifyContent: "center",
  maxWidth: "100%",
  width: 44,
};

const settingsActiveColor = colorTokens.text.primary;
const settingsActiveForegroundColor = colorTokens.surface.canvas;
const settingsInactiveTrackColor = colorTokens.border.subtle;
const settingsInactiveThumbColor = colorTokens.surface.raised;

const settingsTintModifiers = [tint(settingsActiveColor)];

const settingsSwitchColors = {
  checkedThumbColor: settingsActiveForegroundColor,
  checkedTrackColor: settingsActiveColor,
  uncheckedThumbColor: settingsInactiveThumbColor,
  uncheckedTrackColor: settingsInactiveTrackColor,
};

const settingsCheckboxColors = {
  checkedColor: settingsActiveColor,
  checkmarkColor: settingsActiveForegroundColor,
  uncheckedColor: colorTokens.border.default,
};

const styles = StyleSheet.create({
  segmentedAndroid: {
    alignSelf: "stretch",
    borderColor: rgbaToken(colorTokens.border.defaultRgb, 0.45),
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: "row",
    minHeight: 44,
    overflow: "hidden",
    width: "100%",
  },
  segmentedAndroidOption: {
    alignItems: "center",
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  segmentedAndroidOptionSelected: {
    backgroundColor: colorTokens.action.primaryBg,
  },
  segmentedAndroidSeparator: {
    borderLeftColor: rgbaToken(colorTokens.border.defaultRgb, 0.35),
    borderLeftWidth: 1,
  },
  segmentedAndroidText: {
    color: colorTokens.text.secondary,
    fontSize: 13,
    fontWeight: "600",
    textAlign: "center",
  },
  segmentedAndroidTextSelected: {
    color: colorTokens.action.primaryFg,
  },
  settingsCheckboxShell: {
    alignItems: "center",
    height: 44,
    justifyContent: "center",
    width: 44,
  },
});

export function ExpoSettingsSwitch({
  value,
  onValueChange,
  disabled,
  testID,
}: ExpoSettingsSwitchProps) {
  if (Platform.OS === "android") {
    return (
      <Host matchContents style={switchHostStyle}>
        <ComposeSwitch
          colors={settingsSwitchColors}
          enabled={!disabled}
          modifiers={testID ? [composeTestID(testID)] : undefined}
          onCheckedChange={onValueChange}
          value={value}
        />
      </Host>
    );
  }

  return (
    <Host matchContents style={switchHostStyle}>
      <ExpoSwitch
        disabled={disabled}
        modifiers={settingsTintModifiers}
        onValueChange={onValueChange}
        testID={testID}
        value={value}
      />
    </Host>
  );
}

export function ExpoSettingsPicker<T extends PickerValue>({
  value,
  options,
  onValueChange,
  enabled = true,
  testID,
}: ExpoSettingsPickerProps<T>) {
  return (
    <Picker<T>
      enabled={enabled}
      onValueChange={onValueChange}
      selectedValue={value}
      style={[pickerHostStyle, pickerStyle]}
      testID={testID}
    >
      {options.map((option) => (
        <Picker.Item
          key={String(option.value)}
          label={option.label}
          value={option.value}
        />
      ))}
    </Picker>
  );
}

export function ExpoSettingsSegmentedControl<T extends string>({
  value,
  options,
  onValueChange,
  enabled = true,
  testID,
}: ExpoSettingsSegmentedControlProps<T>) {
  const values = options.map((option) => option.label);
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );

  if (Platform.OS === "android") {
    return (
      <View style={styles.segmentedAndroid} testID={testID}>
        {options.map((option, index) => {
          const isSelected = option.value === value;
          return (
            <Pressable
              accessibilityRole="button"
              disabled={!enabled}
              key={option.value}
              onPress={() => onValueChange(option.value)}
              style={[
                styles.segmentedAndroidOption,
                index > 0 ? styles.segmentedAndroidSeparator : null,
                isSelected ? styles.segmentedAndroidOptionSelected : null,
              ]}
            >
              <Text
                numberOfLines={1}
                style={[
                  styles.segmentedAndroidText,
                  isSelected ? styles.segmentedAndroidTextSelected : null,
                ]}
              >
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    );
  }

  return (
    <SegmentedControl
      enabled={enabled}
      onValueChange={(label) => {
        const option = options.find((item) => item.label === label);
        if (option) onValueChange(option.value);
      }}
      selectedIndex={selectedIndex}
      style={segmentedControlStyle}
      testID={testID}
      values={values}
    />
  );
}

export function ExpoSettingsCheckbox({
  value,
  onValueChange,
  disabled,
  testID,
}: ExpoSettingsCheckboxProps) {
  if (Platform.OS === "android") {
    return (
      <View style={styles.settingsCheckboxShell}>
        <Host matchContents style={checkboxHostStyle}>
          <ComposeCheckbox
            colors={settingsCheckboxColors}
            enabled={!disabled}
            modifiers={testID ? [composeTestID(testID)] : undefined}
            onCheckedChange={onValueChange}
            value={value}
          />
        </Host>
      </View>
    );
  }

  return (
    <View style={styles.settingsCheckboxShell}>
      <Host matchContents style={checkboxHostStyle}>
        <ExpoCheckbox
          disabled={disabled}
          modifiers={settingsTintModifiers}
          onValueChange={onValueChange}
          testID={testID}
          value={value}
        />
      </Host>
    </View>
  );
}
