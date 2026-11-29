import type { ReactNode } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { MoreHorizontal, ScanText, Trash2 } from "lucide-react-native";

import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { StyledPressable } from "../ui/StyledPressable";

const TOUCH_SIZE = 44;
const PILL_WIDTH = 36;
const TRIGGER_CENTER = 32;
// Center the Scan icon visually between the trigger and Delete without
// changing the menu height or compressing the 44-point touch targets.
const MIDDLE_ACTION_CENTER = 21;
const LAST_ACTION_CENTER = 10;
const PILL_TOP = TRIGGER_CENTER - PILL_WIDTH / 2;
const FEEDBACK_SIZE = 24;

type CoverAction = {
  key: string;
  label: string;
  busy?: boolean;
  onPress: () => void;
  icon: ReactNode;
};

/** Keep cover actions separate from the cover's open/play press target. */
export function LibraryCoverMenu({
  expanded,
  optionsLabel,
  removeLabel,
  onToggle,
  onRemove,
  scanAction,
}: {
  expanded: boolean;
  optionsLabel: string;
  removeLabel: string;
  onToggle: () => void;
  onRemove?: () => void;
  scanAction?: { label: string; busy?: boolean; onPress: () => void };
}) {
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(coverMenuStyles);
  const actions: CoverAction[] = [];
  if (expanded && scanAction) {
    actions.push({
      ...scanAction,
      key: "scan",
      icon: scanAction.busy ? (
        <ActivityIndicator color={colors.text.primary} size="small" />
      ) : (
        <ScanText color={colors.text.primary} size={18} />
      ),
    });
  }
  if (expanded && onRemove) {
    actions.push({
      key: "remove",
      label: removeLabel,
      onPress: onRemove,
      icon: <Trash2 color={colors.status.error} size={18} />,
    });
  }
  // Ink is closer together than the hit regions. Keep the 44-point rows
  // disjoint, and don't let the decorative backing receive touches.
  const pillHeight = actions.length
    ? TOUCH_SIZE * actions.length +
      LAST_ACTION_CENTER -
      TRIGGER_CENTER +
      PILL_WIDTH
    : PILL_WIDTH;

  return (
    <View pointerEvents="box-none" style={styles.menu}>
      <View
        pointerEvents="none"
        style={[styles.pill, { height: pillHeight }]}
      />
      <CoverMenuButton
        label={optionsLabel}
        onPress={onToggle}
        expanded={expanded}
        iconCenter={TRIGGER_CENTER}
        collapsed={!actions.length}
      >
        <MoreHorizontal color={colors.text.primary} size={16} />
      </CoverMenuButton>
      {actions.map(({ key, icon, ...action }, index) => (
        <CoverMenuButton
          key={key}
          {...action}
          iconCenter={
            index === actions.length - 1
              ? LAST_ACTION_CENTER
              : MIDDLE_ACTION_CENTER
          }
        >
          {icon}
        </CoverMenuButton>
      ))}
    </View>
  );
}

function CoverMenuButton({
  label,
  onPress,
  expanded,
  collapsed,
  busy,
  iconCenter,
  children,
}: {
  label: string;
  onPress: () => void;
  expanded?: boolean;
  collapsed?: boolean;
  busy?: boolean;
  iconCenter: number;
  children: ReactNode;
}) {
  const styles = useThemedStyles(coverMenuStyles);
  return (
    <StyledPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ expanded, busy, disabled: busy }}
      disabled={busy}
      onPress={(event) => {
        event?.stopPropagation();
        onPress();
      }}
      style={[styles.touchTarget, collapsed && styles.collapsedTarget]}
    >
      {({ pressed }) => (
        <View
          pointerEvents="none"
          style={[
            styles.icon,
            { top: iconCenter - FEEDBACK_SIZE / 2 },
            pressed && styles.pressed,
          ]}
        >
          {children}
        </View>
      )}
    </StyledPressable>
  );
}

const coverMenuStyles = createThemedStyles(({ colors }) => ({
  menu: {
    alignItems: "center",
    position: "absolute",
    end: 4,
    top: 0,
    zIndex: 20,
  },
  pill: {
    position: "absolute",
    top: PILL_TOP,
    width: PILL_WIDTH,
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.94),
    borderColor: colors.border.default,
    borderRadius: PILL_WIDTH / 2,
    borderWidth: StyleSheet.hairlineWidth,
  },
  touchTarget: {
    alignItems: "center",
    height: TOUCH_SIZE,
    width: TOUCH_SIZE,
  },
  collapsedTarget: { height: PILL_TOP + PILL_WIDTH },
  icon: {
    alignItems: "center",
    borderRadius: FEEDBACK_SIZE / 2,
    height: FEEDBACK_SIZE,
    justifyContent: "center",
    position: "absolute",
    width: FEEDBACK_SIZE,
  },
  pressed: { backgroundColor: colors.surface.cardHover },
}));
