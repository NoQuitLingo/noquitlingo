import {
  Checkbox as ExpoCheckbox,
  Host,
  Switch as ExpoSwitch,
} from "@expo/ui";
import {
  Checkbox as ComposeCheckbox,
  DropdownMenuItem,
  ExposedDropdownMenu,
  ExposedDropdownMenuBox,
  Host as ComposeHost,
  Switch as ComposeSwitch,
  Text as ComposeText,
  TextField as ComposeTextField,
  useNativeState,
} from "@expo/ui/jetpack-compose";
import {
  menuAnchor,
  testID as composeTestID,
  width as composeWidth,
} from "@expo/ui/jetpack-compose/modifiers";
import { tint } from "@expo/ui/swift-ui/modifiers";
import { Picker } from "@expo/ui/community/picker";
import SegmentedControl from "@expo/ui/community/segmented-control";
import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import type { LayoutChangeEvent } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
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

type SettingsActionButtonVariant = "primary" | "secondary" | "danger" | "ghost";

type SettingsActionButtonProps = {
  accessibilityLabel?: string;
  disabled?: boolean;
  icon?: React.ReactNode;
  label?: string;
  loading?: boolean;
  onPress?: () => void;
  size?: "sm" | "md";
  style?: StyleProp<ViewStyle>;
  variant?: SettingsActionButtonVariant;
};

type SettingsTextFieldProps = {
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  autoCorrect?: boolean;
  label: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  secureTextEntry?: boolean;
  value: string;
};

type SettingsPasswordDialogProps = {
  actions?: React.ReactNode;
  children?: React.ReactNode;
  onDismiss: () => void;
  title: string;
  visible: boolean;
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

const settingsPickerBackgroundColor = colorTokens.surface.subtle;

const pickerStyle: ViewStyle = {
  backgroundColor: settingsPickerBackgroundColor,
  maxWidth: "100%",
  minWidth: 0,
  width: "100%",
};

const pickerItemStyle = {
  color: colorTokens.text.primary,
};

const settingsPickerTextFieldColors = {
  focusedTextColor: colorTokens.text.primary,
  unfocusedTextColor: colorTokens.text.primary,
  disabledTextColor: colorTokens.text.disabled,
  focusedContainerColor: settingsPickerBackgroundColor,
  unfocusedContainerColor: settingsPickerBackgroundColor,
  disabledContainerColor: colorTokens.surface.subtle,
  focusedIndicatorColor: colorTokens.border.subtle,
  unfocusedIndicatorColor: colorTokens.border.subtle,
  disabledIndicatorColor: colorTokens.border.subtle,
};

const settingsDropdownMenuItemColors = {
  textColor: colorTokens.text.primary,
  disabledTextColor: colorTokens.text.disabled,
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

const getActionButtonStyle = (variant: SettingsActionButtonVariant) => {
  switch (variant) {
    case "primary":
      return styles.actionButtonPrimary;
    case "danger":
      return styles.actionButtonDanger;
    case "ghost":
      return styles.actionButtonGhost;
    case "secondary":
    default:
      return styles.actionButtonSecondary;
  }
};

const getActionButtonLabelStyle = (variant: SettingsActionButtonVariant) => {
  switch (variant) {
    case "primary":
      return styles.actionButtonLabelPrimary;
    case "danger":
      return styles.actionButtonLabelDanger;
    case "ghost":
    case "secondary":
    default:
      return styles.actionButtonLabelSecondary;
  }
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
  actionButtonBase: {
    alignItems: "center",
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: "row",
    justifyContent: "center",
  },
  actionButtonSm: {
    height: 36,
    minWidth: 36,
    paddingHorizontal: 10,
  },
  actionButtonMd: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  actionButtonPrimary: {
    backgroundColor: colorTokens.text.primary,
    borderColor: colorTokens.text.primary,
  },
  actionButtonSecondary: {
    backgroundColor: colorTokens.surface.canvas,
    borderColor: colorTokens.border.subtle,
  },
  actionButtonDanger: {
    backgroundColor: colorTokens.surface.canvas,
    borderColor: colorTokens.border.subtle,
  },
  actionButtonGhost: {
    backgroundColor: "transparent",
    borderColor: "transparent",
  },
  actionButtonDisabled: {
    opacity: 0.5,
  },
  actionButtonLabel: {
    fontSize: 12,
    fontWeight: "800",
    textTransform: "uppercase",
  },
  actionButtonLabelPrimary: {
    color: colorTokens.text.inverse,
  },
  actionButtonLabelSecondary: {
    color: colorTokens.text.primary,
  },
  actionButtonLabelDanger: {
    color: colorTokens.status.error,
  },
  actionButtonLabelWithIcon: {
    marginLeft: 8,
  },
  textFieldInput: {
    backgroundColor: rgbaToken(colorTokens.surface.canvasRgb, 0.8),
    borderColor: colorTokens.surface.subtle,
    borderRadius: 12,
    borderWidth: 1,
    color: colorTokens.text.primary,
    padding: 14,
  },
  textFieldLabel: {
    color: colorTokens.text.muted,
    fontSize: 12,
    fontWeight: "800",
    marginBottom: 8,
    textTransform: "uppercase",
  },
  textFieldShell: {
    gap: 0,
  },
  passwordDialogActions: {
    flexDirection: "row",
    gap: 10,
    marginTop: 18,
  },
  passwordDialogPanel: {
    backgroundColor: colorTokens.surface.card,
    borderColor: colorTokens.border.subtle,
    borderRadius: 18,
    borderWidth: 1,
    gap: 16,
    maxWidth: 420,
    padding: 20,
    width: "100%",
  },
  passwordDialogScrim: {
    alignItems: "center",
    backgroundColor: rgbaToken(colorTokens.overlay.scrimRgb, 0.58),
    flex: 1,
    justifyContent: "center",
    padding: 20,
  },
  passwordDialogTitle: {
    color: colorTokens.text.primary,
    fontSize: 20,
    fontWeight: "800",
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
  const selectedLabel = options.find((option) => option.value === value)?.label ?? "";
  const selectedLabelState = useNativeState(selectedLabel);
  const [expanded, setExpanded] = useState(false);
  const [androidPickerWidth, setAndroidPickerWidth] = useState(0);

  useEffect(() => {
    selectedLabelState.set(selectedLabel);
  }, [selectedLabel, selectedLabelState]);

  if (Platform.OS === "android") {
    const widthModifier = androidPickerWidth > 0 ? composeWidth(androidPickerWidth) : null;
    const anchorModifiers = [
      menuAnchor(),
      ...(widthModifier ? [widthModifier] : []),
      ...(testID ? [composeTestID(testID)] : []),
    ];
    const menuModifiers = widthModifier ? [widthModifier] : undefined;

    return (
      <View
        onLayout={(event: LayoutChangeEvent) => {
          const nextWidth = Math.round(event.nativeEvent.layout.width);
          if (nextWidth > 0 && nextWidth !== androidPickerWidth) {
            setAndroidPickerWidth(nextWidth);
          }
        }}
        style={[pickerHostStyle, pickerStyle]}
      >
        <ComposeHost matchContents style={pickerStyle}>
          <ExposedDropdownMenuBox
            expanded={expanded}
            onExpandedChange={enabled ? setExpanded : undefined}
          >
            <ComposeTextField
              colors={settingsPickerTextFieldColors}
              enabled={enabled}
              modifiers={anchorModifiers}
              readOnly
              value={selectedLabelState}
            />
            <ExposedDropdownMenu
              containerColor={settingsPickerBackgroundColor}
              expanded={expanded}
              modifiers={menuModifiers}
              onDismissRequest={() => setExpanded(false)}
            >
              {options.map((option) => (
                <DropdownMenuItem
                  elementColors={settingsDropdownMenuItemColors}
                  key={String(option.value)}
                  onClick={() => {
                    selectedLabelState.set(option.label);
                    onValueChange(option.value);
                    setExpanded(false);
                  }}
                >
                  <DropdownMenuItem.Text>
                    <ComposeText color={colorTokens.text.primary}>
                      {option.label}
                    </ComposeText>
                  </DropdownMenuItem.Text>
                </DropdownMenuItem>
              ))}
            </ExposedDropdownMenu>
          </ExposedDropdownMenuBox>
        </ComposeHost>
      </View>
    );
  }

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
          style={pickerItemStyle}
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

export function SettingsActionButton({
  accessibilityLabel,
  disabled,
  icon,
  label,
  loading,
  onPress,
  size = "md",
  style,
  variant = "secondary",
}: SettingsActionButtonProps) {
  const labelStyle = getActionButtonLabelStyle(variant);
  const spinnerColor =
    variant === "danger" ? colorTokens.status.error : colorTokens.text.primary;

  return (
    <TouchableOpacity
      accessibilityLabel={accessibilityLabel ?? label}
      disabled={disabled || loading}
      onPress={onPress}
      style={[
        styles.actionButtonBase,
        size === "sm" ? styles.actionButtonSm : styles.actionButtonMd,
        getActionButtonStyle(variant),
        disabled || loading ? styles.actionButtonDisabled : null,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator
          color={variant === "primary" ? colorTokens.text.inverse : spinnerColor}
          size="small"
        />
      ) : (
        icon
      )}
      {label ? (
        <Text
          style={[
            styles.actionButtonLabel,
            labelStyle,
            icon || loading ? styles.actionButtonLabelWithIcon : null,
          ]}
        >
          {label}
        </Text>
      ) : null}
    </TouchableOpacity>
  );
}

export function SettingsTextField({
  autoCapitalize = "none",
  autoCorrect = false,
  label,
  onChangeText,
  placeholder,
  secureTextEntry,
  value,
}: SettingsTextFieldProps) {
  return (
    <View style={styles.textFieldShell}>
      <Text style={styles.textFieldLabel}>{label}</Text>
      <TextInput
        autoCapitalize={autoCapitalize}
        autoCorrect={autoCorrect}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colorTokens.text.muted}
        secureTextEntry={secureTextEntry}
        style={styles.textFieldInput}
        value={value}
      />
    </View>
  );
}

export function SettingsPasswordDialog({
  actions,
  children,
  onDismiss,
  title,
  visible,
}: SettingsPasswordDialogProps) {
  if (!visible) return null;

  return (
    <Modal
      animationType="fade"
      onRequestClose={onDismiss}
      transparent
      visible={visible}
    >
      <View style={styles.passwordDialogScrim}>
        <View style={styles.passwordDialogPanel}>
          <Text style={styles.passwordDialogTitle}>{title}</Text>
          {children}
          {actions ? (
            <View style={styles.passwordDialogActions}>{actions}</View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}
