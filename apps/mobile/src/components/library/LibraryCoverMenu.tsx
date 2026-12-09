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
// Keep the Comics icon spacing even when the menu has only one action.
// The icons sit closer together than their disjoint 44-point touch targets.
const FIRST_ACTION_CENTER = 21;
const SECOND_ACTION_CENTER = 10;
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
  removeBusy,
  onToggle,
  onRemove,
  scanAction,
}: {
  expanded: boolean;
  optionsLabel: string;
  removeLabel: string;
  removeBusy?: boolean;
  onToggle: () => void;
  onRemove?: () => void;
  scanAction?: { label: string; busy?: boolean; onPress: () => void };
}) {
  const { colors } = useMobileTheme();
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
      busy: removeBusy,
      onPress: onRemove,
      icon: removeBusy ? (
        <ActivityIndicator color={colors.status.error} size="small" />
      ) : (
        <Trash2 color={colors.status.error} size={18} />
      ),
    });
  }
  const lastIconCenter =
    actions.length === 1 ? FIRST_ACTION_CENTER : SECOND_ACTION_CENTER;
  const pillHeight = actions.length
    ? TOUCH_SIZE * actions.length + lastIconCenter - TRIGGER_CENTER + PILL_WIDTH
    : PILL_WIDTH;

  return (
    <CoverActionPill height={pillHeight}>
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
          iconCenter={index === 0 ? FIRST_ACTION_CENTER : SECOND_ACTION_CENTER}
        >
          {icon}
        </CoverMenuButton>
      ))}
    </CoverActionPill>
  );
}

/** A primary one-tap cover action with the same backing as a collapsed menu. */
export function LibraryCoverAction({
  label,
  onPress,
  busy,
  disabled,
  children,
}: Pick<CoverAction, "label" | "onPress" | "busy"> & {
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <CoverActionPill height={PILL_WIDTH}>
      <CoverMenuButton
        label={label}
        onPress={onPress}
        busy={busy}
        disabled={disabled}
        iconCenter={TRIGGER_CENTER}
        collapsed
      >
        {children}
      </CoverMenuButton>
    </CoverActionPill>
  );
}

function CoverActionPill({
  height,
  children,
}: {
  height: number;
  children: ReactNode;
}) {
  const styles = useThemedStyles(coverMenuStyles);
  return (
    <View pointerEvents="box-none" style={styles.menu}>
      <View pointerEvents="none" style={[styles.pill, { height }]} />
      {children}
    </View>
  );
}

function CoverMenuButton({
  label,
  onPress,
  expanded,
  collapsed,
  busy,
  disabled,
  iconCenter,
  children,
}: {
  label: string;
  onPress: () => void;
  expanded?: boolean;
  collapsed?: boolean;
  busy?: boolean;
  disabled?: boolean;
  iconCenter: number;
  children: ReactNode;
}) {
  const styles = useThemedStyles(coverMenuStyles);
  const unavailable = disabled || busy;
  return (
    <StyledPressable
      accessible
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ expanded, busy, disabled: unavailable }}
      disabled={unavailable}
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
