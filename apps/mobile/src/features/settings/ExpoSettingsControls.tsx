import { Checkbox as ExpoCheckbox, Host, Switch as ExpoSwitch } from "@expo/ui";
import {
  Checkbox as ComposeCheckbox,
  DropdownMenuItem,
  ExposedDropdownMenu,
  ExposedDropdownMenuBox,
  Host as ComposeHost,
  Switch as ComposeSwitch,
  type SwitchColors as ComposeSwitchColors,
  Text as ComposeText,
  TextField as ComposeTextField,
  useNativeState,
} from "@expo/ui/jetpack-compose";
import {
  menuAnchor,
  semantics as composeSemantics,
  testID as composeTestID,
  width as composeWidth,
} from "@expo/ui/jetpack-compose/modifiers";
import {
  Menu as SwiftUIMenu,
  Picker as SwiftUIPicker,
  Text as SwiftUIText,
} from "@expo/ui/swift-ui";
import {
  accessibilityLabel as swiftUIAccessibilityLabel,
  disabled as swiftUIDisabled,
  font,
  frame,
  labelsHidden,
  lineLimit,
  pickerStyle as swiftUIPickerStyle,
  tag,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { Picker } from "@expo/ui/community/picker";
import SegmentedControl from "@expo/ui/community/segmented-control";
import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from "react-native";
import type { LayoutChangeEvent } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { rgbaToken } from "../../styles/tokens";
import { ChromeText } from "../../components/ui/ChromeText";
import { NativeBottomSheet } from "../../components/ui/NativeBottomSheet";
import { StyledPressable } from "../../components/ui/StyledPressable";
import {
  useMobileTheme,
  useThemedStyles,
  useThemedValue,
} from "../../theme/mobileThemeContext";
import {
  createThemedStyles,
  createThemedValues,
} from "../../theme/mobileTheme";

type PickerValue = string | number;

export type ExpoSettingsPickerOption<T extends PickerValue> = {
  label: string;
  value: T;
};

type ExpoSettingsSwitchProps = {
  label?: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  testID?: string;
};

type ExpoSettingsPickerProps<T extends PickerValue> = {
  accessibilityLabel?: string;
  placeholder?: string;
  value: T;
  options: ExpoSettingsPickerOption<T>[];
  onValueChange: (value: T) => void;
  enabled?: boolean;
  testID?: string;
};

type ExpoSettingsSegmentedControlProps<T extends string> = {
  value: T;
  options: ExpoSettingsPickerOption<T>[];
  syncSelectionWithTheme?: boolean;
  onValueChange: (value: T) => void;
  enabled?: boolean;
  testID?: string;
};

type ExpoSettingsCheckboxProps = {
  accessibilityLabel?: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  testID?: string;
};

type SettingsActionButtonVariant =
  "primary" | "secondary" | "danger" | "dangerText" | "ghost";

type SettingsActionButtonProps = {
  accessibilityLabel?: string;
  /** Block presses without changing the button's appearance. */
  busy?: boolean;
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
  autoComplete?: TextInputProps["autoComplete"];
  editable?: boolean;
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
  titleAction?: React.ReactNode;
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

const nativeControlValuesByTheme = createThemedValues(({ colors }) => {
  const settingsPickerBackgroundColor = colors.surface.subtle;
  const settingsActiveColor = colors.action.primaryBg;
  const settingsActiveForegroundColor = colors.action.primaryFg;

  return {
    pickerStyle: {
      backgroundColor: settingsPickerBackgroundColor,
      maxWidth: "100%",
      minWidth: 0,
      width: "100%",
    } satisfies ViewStyle,
    pickerItemStyle: {
      color: colors.text.primary,
    },
    settingsPickerBackgroundColor,
    settingsPickerTextFieldColors: {
      focusedTextColor: colors.text.primary,
      unfocusedTextColor: colors.text.primary,
      disabledTextColor: colors.text.disabled,
      focusedContainerColor: settingsPickerBackgroundColor,
      unfocusedContainerColor: settingsPickerBackgroundColor,
      disabledContainerColor: colors.surface.subtle,
      focusedIndicatorColor: colors.focus.ring,
      unfocusedIndicatorColor: colors.border.input,
      disabledIndicatorColor: colors.border.input,
    },
    settingsDropdownMenuItemColors: {
      textColor: colors.text.primary,
      disabledTextColor: colors.text.disabled,
    },
    settingsTintModifiers: [tint(settingsActiveColor)],
    // Unspecified Compose colors fall back to the device's Material palette.
    settingsSwitchColors: {
      checkedThumbColor: settingsActiveForegroundColor,
      checkedTrackColor: settingsActiveColor,
      checkedBorderColor: colors.action.primaryBorder,
      uncheckedThumbColor: colors.text.muted,
      uncheckedTrackColor: colors.surface.subtle,
      uncheckedBorderColor: colors.border.strong,
      disabledCheckedThumbColor: colors.surface.raised,
      disabledCheckedTrackColor: colors.text.disabled,
      disabledCheckedBorderColor: colors.text.disabled,
      disabledUncheckedThumbColor: colors.text.disabled,
      disabledUncheckedTrackColor: colors.surface.subtle,
      disabledUncheckedBorderColor: colors.border.subtle,
    } satisfies ComposeSwitchColors,
    settingsCheckboxColors: {
      checkedColor: settingsActiveColor,
      checkmarkColor: settingsActiveForegroundColor,
      uncheckedColor: colors.border.default,
    },
  };
});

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

// On iOS the universal checkbox is a native switch, not a 44-point square.
// Let Host report its intrinsic width so adjacent actions do not overlap it.
const iosCheckboxHostStyle: ViewStyle = {
  flexShrink: 0,
  minHeight: 44,
  minWidth: 44,
};

const getActionButtonStyle = (
  themedStyles: (typeof styles)["light"],
  variant: SettingsActionButtonVariant,
  pressed: boolean,
) => {
  switch (variant) {
    case "primary":
      return pressed
        ? themedStyles.actionButtonPrimaryPressed
        : themedStyles.actionButtonPrimary;
    case "danger":
      return pressed
        ? themedStyles.actionButtonDangerPressed
        : themedStyles.actionButtonDanger;
    case "dangerText":
    case "ghost":
      return pressed
        ? themedStyles.actionButtonGhostPressed
        : themedStyles.actionButtonGhost;
    case "secondary":
    default:
      return pressed
        ? themedStyles.actionButtonSecondaryPressed
        : themedStyles.actionButtonSecondary;
  }
};

const getActionButtonLabelStyle = (
  themedStyles: (typeof styles)["light"],
  variant: SettingsActionButtonVariant,
) => {
  switch (variant) {
    case "primary":
      return themedStyles.actionButtonLabelPrimary;
    case "danger":
    case "dangerText":
      return themedStyles.actionButtonLabelDanger;
    case "ghost":
    case "secondary":
    default:
      return themedStyles.actionButtonLabelSecondary;
  }
};

const styles = createThemedStyles(({ colors }) => ({
  segmentedThemed: {
    alignSelf: "stretch",
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: "row",
    minHeight: 44,
    overflow: "hidden",
    width: "100%",
  },
  segmentedThemedOption: {
    alignItems: "center",
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  segmentedThemedOptionSelected: {
    backgroundColor: colors.action.primaryBg,
  },
  segmentedThemedSeparator: {
    borderStartColor: colors.border.default,
    borderStartWidth: 1,
  },
  segmentedThemedText: {
    color: colors.text.secondary,
    fontSize: 13,
    fontWeight: "600",
    textAlign: "center",
  },
  segmentedThemedTextSelected: {
    color: colors.action.primaryFg,
  },
  settingsCheckboxShell: {
    alignItems: "center",
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  actionButtonBase: {
    alignItems: "center",
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: "row",
    justifyContent: "center",
    maxWidth: "100%",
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
    backgroundColor: colors.action.primaryBg,
    borderColor: colors.action.primaryBorder,
  },
  actionButtonPrimaryPressed: {
    backgroundColor: colors.action.primaryBgPressed,
    borderColor: colors.action.primaryBorder,
  },
  actionButtonSecondary: {
    backgroundColor: colors.action.secondaryBg,
    borderColor: colors.action.secondaryBorder,
  },
  actionButtonSecondaryPressed: {
    backgroundColor: colors.action.secondaryBgPressed,
    borderColor: colors.action.secondaryBorder,
  },
  actionButtonDanger: {
    backgroundColor: colors.action.ghostBg,
    borderColor: rgbaToken(colors.status.errorRgb, 0.3),
  },
  actionButtonDangerPressed: {
    backgroundColor: rgbaToken(colors.status.errorRgb, 0.2),
    borderColor: rgbaToken(colors.status.errorRgb, 0.5),
  },
  actionButtonGhost: {
    backgroundColor: colors.action.ghostBg,
    borderColor: "transparent",
  },
  actionButtonGhostPressed: {
    backgroundColor: colors.action.secondaryBgHover,
    borderColor: "transparent",
  },
  actionButtonDisabled: {
    opacity: 0.5,
  },
  actionButtonLabel: {
    flexShrink: 1,
    fontSize: 14,
    fontWeight: "500",
    textAlign: "center",
  },
  actionButtonLabelPrimary: {
    color: colors.action.primaryFg,
  },
  actionButtonLabelSecondary: {
    color: colors.action.secondaryFg,
  },
  actionButtonLabelDanger: {
    color: colors.status.error,
  },
  actionButtonLabelDisabled: {
    color: colors.text.disabled,
  },
  actionButtonLabelWithIcon: {
    marginStart: 8,
  },
  textFieldInput: {
    backgroundColor: colors.surface.subtle,
    borderColor: colors.border.input,
    borderRadius: 8,
    borderWidth: 1,
    color: colors.text.primary,
    padding: 14,
  },
  textFieldFocused: {
    borderColor: colors.focus.ring,
  },
  textFieldLabel: {
    color: colors.text.muted,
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
    flexWrap: "wrap",
    gap: 10,
    justifyContent: "flex-end",
  },
  passwordDialogHeading: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  passwordDialogPanel: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.subtle,
    gap: 16,
    padding: 20,
    width: "100%",
  },
  passwordDialogTitle: {
    color: colors.text.primary,
    flex: 1,
    fontSize: 20,
    fontWeight: "800",
  },
}));

export function ExpoSettingsSwitch({
  label,
  value,
  onValueChange,
  disabled,
  testID,
}: ExpoSettingsSwitchProps) {
  const { colorScheme } = useMobileTheme();
  const { settingsSwitchColors, settingsTintModifiers } = useThemedValue(
    nativeControlValuesByTheme,
  );
  if (Platform.OS === "android") {
    return (
      <Host colorScheme={colorScheme} matchContents style={switchHostStyle}>
        <ComposeSwitch
          colors={settingsSwitchColors}
          enabled={!disabled}
          modifiers={[
            ...(label ? [composeSemantics({ contentDescription: label })] : []),
            ...(testID ? [composeTestID(testID)] : []),
          ]}
          onCheckedChange={onValueChange}
          value={value}
        />
      </Host>
    );
  }

  return (
    <Host
      colorScheme={colorScheme}
      ignoreSafeArea="all"
      matchContents
      style={switchHostStyle}
    >
      <ExpoSwitch
        disabled={disabled}
        label={label}
        modifiers={[...settingsTintModifiers, labelsHidden()]}
        onValueChange={onValueChange}
        testID={testID}
        value={value}
      />
    </Host>
  );
}

export function ExpoSettingsPicker<T extends PickerValue>({
  accessibilityLabel,
  placeholder = "",
  value,
  options,
  onValueChange,
  enabled = true,
  testID,
}: ExpoSettingsPickerProps<T>) {
  const { colors, colorScheme } = useMobileTheme();
  const {
    pickerItemStyle,
    pickerStyle,
    settingsDropdownMenuItemColors,
    settingsPickerBackgroundColor,
    settingsPickerTextFieldColors,
  } = useThemedValue(nativeControlValuesByTheme);
  const selectedLabel =
    options.find((option) => option.value === value)?.label ?? placeholder;
  const selectedLabelState = useNativeState(selectedLabel);
  const [expanded, setExpanded] = useState(false);
  const [androidPickerWidth, setAndroidPickerWidth] = useState(0);

  useEffect(() => {
    selectedLabelState.set(selectedLabel);
  }, [selectedLabel, selectedLabelState]);

  if (Platform.OS === "android") {
    const widthModifier =
      androidPickerWidth > 0 ? composeWidth(androidPickerWidth) : null;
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
                    <ComposeText color={colors.text.primary}>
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

  // The compatibility picker is an always-visible wheel on iOS and drops
  // testID. An inline picker inside a labeled menu preserves typed selection.
  // Its explicit trigger also avoids the menu picker's selected-value label
  // overflowing the narrow row on iOS 26 despite lineLimit on the picker.
  // Recreate the menu when its label changes: SwiftUI can otherwise paint
  // a longer selection into the old, shorter trigger even with correct AX bounds.
  if (Platform.OS === "ios") {
    return (
      <Host
        colorScheme={colorScheme}
        ignoreSafeArea="all"
        matchContents={{ vertical: true }}
        style={[pickerHostStyle, pickerStyle]}
      >
        <SwiftUIMenu
          key={selectedLabel}
          label={
            <SwiftUIText
              modifiers={[
                font({ textStyle: "subheadline" }),
                lineLimit(3),
                frame({ minWidth: 44, minHeight: 44 }),
              ]}
            >
              {selectedLabel}
            </SwiftUIText>
          }
          modifiers={[
            frame({ minWidth: 44, minHeight: 44 }),
            tint(colors.text.primary),
            swiftUIDisabled(!enabled),
            ...(accessibilityLabel
              ? [
                  swiftUIAccessibilityLabel(
                    `${accessibilityLabel}, ${selectedLabel}`,
                  ),
                ]
              : []),
          ]}
          testID={testID}
        >
          <SwiftUIPicker<T>
            label={accessibilityLabel ?? ""}
            modifiers={[swiftUIPickerStyle("inline")]}
            onSelectionChange={onValueChange}
            selection={value}
          >
            {options.map((option) => (
              <SwiftUIText
                key={String(option.value)}
                modifiers={[tag(option.value)]}
              >
                {option.label}
              </SwiftUIText>
            ))}
          </SwiftUIPicker>
        </SwiftUIMenu>
      </Host>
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
  syncSelectionWithTheme = false,
  testID,
}: ExpoSettingsSegmentedControlProps<T>) {
  const { colorScheme } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);

  // SwiftUI selects a segment before React receives its event. For Appearance,
  // commit the selected segment in the same React render as the new palette.
  if (Platform.OS === "android" || syncSelectionWithTheme) {
    return (
      <View style={themedStyles.segmentedThemed} testID={testID}>
        {options.map((option, index) => {
          const isSelected = option.value === value;
          return (
            <Pressable
              accessible
              accessibilityLabel={option.label}
              accessibilityRole="button"
              accessibilityState={{ disabled: !enabled, selected: isSelected }}
              disabled={!enabled}
              key={option.value}
              onPress={() => onValueChange(option.value)}
              style={[
                themedStyles.segmentedThemedOption,
                index > 0 ? themedStyles.segmentedThemedSeparator : null,
                isSelected ? themedStyles.segmentedThemedOptionSelected : null,
              ]}
            >
              <Text
                numberOfLines={1}
                style={[
                  themedStyles.segmentedThemedText,
                  isSelected ? themedStyles.segmentedThemedTextSelected : null,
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
      appearance={colorScheme}
      enabled={enabled}
      onChange={({ nativeEvent }) => {
        const option = options[nativeEvent.selectedSegmentIndex];
        if (option) onValueChange(option.value);
      }}
      selectedIndex={Math.max(
        0,
        options.findIndex((option) => option.value === value),
      )}
      style={segmentedControlStyle}
      testID={testID}
      values={options.map((option) => option.label)}
    />
  );
}

export function ExpoSettingsCheckbox({
  accessibilityLabel,
  value,
  onValueChange,
  disabled,
  testID,
}: ExpoSettingsCheckboxProps) {
  const { colorScheme } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const { settingsCheckboxColors, settingsTintModifiers } = useThemedValue(
    nativeControlValuesByTheme,
  );
  if (Platform.OS === "android") {
    return (
      <View style={themedStyles.settingsCheckboxShell}>
        <Host matchContents style={checkboxHostStyle}>
          <ComposeCheckbox
            colors={settingsCheckboxColors}
            enabled={!disabled}
            modifiers={[
              ...(accessibilityLabel
                ? [composeSemantics({ contentDescription: accessibilityLabel })]
                : []),
              ...(testID ? [composeTestID(testID)] : []),
            ]}
            onCheckedChange={onValueChange}
            value={value}
          />
        </Host>
      </View>
    );
  }

  return (
    <Host
      colorScheme={colorScheme}
      ignoreSafeArea="all"
      matchContents
      style={iosCheckboxHostStyle}
    >
      <ExpoCheckbox
        disabled={disabled}
        modifiers={[
          ...settingsTintModifiers,
          labelsHidden(),
          frame({ minWidth: 44, minHeight: 44 }),
          ...(accessibilityLabel
            ? [swiftUIAccessibilityLabel(accessibilityLabel)]
            : []),
        ]}
        onValueChange={onValueChange}
        testID={testID}
        value={value}
      />
    </Host>
  );
}

export function SettingsActionButton({
  accessibilityLabel,
  busy,
  disabled,
  icon,
  label,
  loading,
  onPress,
  size = "md",
  style,
  variant = "secondary",
}: SettingsActionButtonProps) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const isDangerText = variant === "dangerText";
  const labelStyle =
    isDangerText && disabled && !loading
      ? themedStyles.actionButtonLabelDisabled
      : getActionButtonLabelStyle(themedStyles, variant);
  const spinnerColor =
    variant === "danger" || isDangerText
      ? colors.status.error
      : colors.text.primary;
  const isDisabled = Boolean(disabled || loading || busy);

  return (
    <StyledPressable
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole="button"
      accessibilityState={{
        disabled: isDisabled,
        busy: Boolean(loading || busy),
      }}
      disabled={isDisabled}
      hitSlop={size === "sm" ? 4 : undefined}
      onPress={onPress}
      style={({ pressed }) => [
        themedStyles.actionButtonBase,
        size === "sm"
          ? themedStyles.actionButtonSm
          : themedStyles.actionButtonMd,
        getActionButtonStyle(themedStyles, variant, pressed && !isDisabled),
        !isDangerText && (disabled || loading)
          ? themedStyles.actionButtonDisabled
          : null,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator
          color={variant === "primary" ? colors.action.primaryFg : spinnerColor}
          size="small"
        />
      ) : (
        icon
      )}
      {label ? (
        <ChromeText
          style={[
            themedStyles.actionButtonLabel,
            labelStyle,
            icon || loading ? themedStyles.actionButtonLabelWithIcon : null,
          ]}
        >
          {label}
        </ChromeText>
      ) : null}
    </StyledPressable>
  );
}

export function SettingsTextField({
  autoComplete,
  editable,
  autoCapitalize = "none",
  autoCorrect = false,
  label,
  onChangeText,
  placeholder,
  secureTextEntry,
  value,
}: SettingsTextFieldProps) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const [focused, setFocused] = useState(false);
  return (
    <View style={themedStyles.textFieldShell}>
      <Text style={themedStyles.textFieldLabel}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        autoCapitalize={autoCapitalize}
        autoComplete={autoComplete}
        autoCorrect={autoCorrect}
        editable={editable}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.text.muted}
        secureTextEntry={secureTextEntry}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        selectionColor={colors.action.primaryBg}
        style={[
          themedStyles.textFieldInput,
          focused ? themedStyles.textFieldFocused : null,
        ]}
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
  titleAction,
  visible,
}: SettingsPasswordDialogProps) {
  const themedStyles = useThemedStyles(styles);
  if (!visible) return null;

  return (
    <NativeBottomSheet
      backdropTestID="settings-password-backdrop"
      onDismiss={onDismiss}
      showDragIndicator={false}
      testID="settings-password-sheet"
      visible={visible}
    >
      <View style={themedStyles.passwordDialogPanel}>
        <View style={themedStyles.passwordDialogHeading}>
          <Text
            accessibilityRole="header"
            style={themedStyles.passwordDialogTitle}
          >
            {title}
          </Text>
          {titleAction}
        </View>
        {children}
        {actions ? (
          <View style={themedStyles.passwordDialogActions}>{actions}</View>
        ) : null}
      </View>
    </NativeBottomSheet>
  );
}
