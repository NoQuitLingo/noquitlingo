import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useMobileTheme } from "../../theme/mobileThemeContext";

const COMPACT_HEADER_BUTTON_TARGET = 44;
export const COMPACT_HEADER_BUTTON_HEIGHT = 32;
export const COMPACT_HEADER_BUTTON_SIDE_INSET =
  (COMPACT_HEADER_BUTTON_TARGET - COMPACT_HEADER_BUTTON_HEIGHT) / 2;

export function CompactHeaderButton({
  accessibilityLabel,
  children,
  expanded,
  onPress,
  outlined = false,
  testID,
  variant = "label",
}: {
  accessibilityLabel: string;
  children: ReactNode;
  expanded?: boolean;
  onPress: () => void;
  outlined?: boolean;
  testID?: string;
  variant?: "icon" | "label";
}) {
  const { nativeWindFallbacks } = useMobileTheme();
  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      onPress={onPress}
      style={[styles.target, outlined && styles.outlineTarget]}
      testID={testID}
    >
      <View
        style={[
          styles.face,
          variant === "icon" ? styles.iconFace : styles.labelFace,
          outlined && styles.outline,
          outlined && nativeWindFallbacks.borderDefault,
        ]}
      >
        {children}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // Keep a 44-point touch target without overlapping adjacent buttons.
  target: {
    minHeight: COMPACT_HEADER_BUTTON_TARGET,
    minWidth: COMPACT_HEADER_BUTTON_TARGET,
    flexShrink: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  face: {
    minHeight: COMPACT_HEADER_BUTTON_HEIGHT,
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  iconFace: { width: COMPACT_HEADER_BUTTON_HEIGHT },
  labelFace: { gap: 6, paddingHorizontal: 10 },
  outlineTarget: { paddingHorizontal: COMPACT_HEADER_BUTTON_SIDE_INSET },
  outline: {
    height: COMPACT_HEADER_BUTTON_HEIGHT,
    borderRadius: 8,
    borderWidth: 1,
  },
});
