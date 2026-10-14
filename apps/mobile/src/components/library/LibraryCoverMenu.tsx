import { StyleSheet, View } from "react-native";
import { MoreHorizontal, Trash2 } from "lucide-react-native";

import { rgbaToken } from "../../styles/tokens";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { StyledPressable } from "../ui/StyledPressable";

/** Keep cover actions separate from the cover's open/play press target. */
export function LibraryCoverMenu({
  expanded,
  optionsLabel,
  removeLabel,
  onToggle,
  onRemove,
}: {
  expanded: boolean;
  optionsLabel: string;
  removeLabel: string;
  onToggle: () => void;
  onRemove?: () => void;
}) {
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(coverMenuStyles);

  return (
    <View style={styles.menu}>
      <StyledPressable
        accessibilityLabel={optionsLabel}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={(event) => {
          event?.stopPropagation();
          onToggle();
        }}
        style={styles.touchTarget}
      >
        {({ pressed }) => (
          <View
            pointerEvents="none"
            style={[styles.button, pressed && styles.pressed]}
          >
            <MoreHorizontal color={colors.text.primary} size={16} />
          </View>
        )}
      </StyledPressable>
      {expanded && onRemove ? (
        <StyledPressable
          accessibilityLabel={removeLabel}
          accessibilityRole="button"
          onPress={(event) => {
            event?.stopPropagation();
            onRemove();
          }}
          style={styles.touchTarget}
        >
          {({ pressed }) => (
            <View
              pointerEvents="none"
              style={[styles.button, pressed && styles.pressed]}
            >
              <Trash2 color={colors.status.errorFg} size={16} />
            </View>
          )}
        </StyledPressable>
      ) : null}
    </View>
  );
}

const coverMenuStyles = createThemedStyles(({ colors }) => ({
  menu: {
    alignItems: "center",
    gap: 6,
    position: "absolute",
    // The inset visible circle remains 8px from the cover, like Comics.
    end: 4,
    top: 4,
    zIndex: 20,
  },
  touchTarget: {
    alignItems: "center",
    justifyContent: "center",
    height: 44,
    width: 44,
  },
  button: {
    alignItems: "center",
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.94),
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    height: 36,
    justifyContent: "center",
    width: 36,
  },
  pressed: { backgroundColor: colors.surface.cardHover },
}));
