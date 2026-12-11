import { isValidElement, type ReactElement } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import {
  Flag,
  SkipBack,
  SkipForward,
  type LucideIcon,
} from "lucide-react-native";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { styles } from "./styles";

export function ClipLoopFlag({ awaitingB }: { awaitingB: boolean }) {
  const { colors } = useMobileTheme();
  const st = useThemedStyles(styles);
  const ink = awaitingB ? colors.action.primaryBg : colors.text.secondary;
  return (
    <View style={st.loopFlag}>
      <Flag size={22} color={ink} accessible={false} />
      {awaitingB && <Text style={st.loopFlagLabel}>B</Text>}
    </View>
  );
}

export function ClipButton(
  props: {
    label: string;
    action: () => void;
    cancel?: { label: string; action: () => void };
    selected?: boolean;
    expanded?: boolean;
    disabled?: boolean;
    busy?: boolean;
    id?: string;
  } & (
    | { kind: "step"; direction: "back" | "forward"; icon?: never }
    | { kind: "utility"; icon: LucideIcon | ReactElement }
    | {
        kind?: "quiet" | "choice" | "emphasis" | "transport" | "primary";
        icon?: LucideIcon;
      }
  ),
) {
  const {
    label,
    icon: Icon,
    action,
    cancel,
    kind = "quiet",
    selected = false,
    expanded,
    disabled = false,
    busy = false,
    id,
  } = props;
  const st = useThemedStyles(styles),
    { colors } = useMobileTheme();
  const iconOnly = kind === "utility" || kind === "step",
    companion = kind === "transport";
  const active = !!expanded || selected,
    quiet = kind === "quiet";
  const busyChoice = kind === "choice" && busy;
  // Keep the long-press handler installed through release. If it disappears on
  // cancel, Pressability dispatches a short press too and reopens the flag.
  const cancelAction = expanded ? cancel : undefined;
  const utilityInk = active ? colors.action.primaryBg : colors.text.primary;
  const Step =
    props.kind === "step"
      ? props.direction === "back"
        ? SkipBack
        : SkipForward
      : null;
  const ink =
    kind === "utility"
      ? utilityInk
      : kind === "primary"
        ? colors.action.primaryFg
        : quiet
          ? colors.text.secondary
          : colors.text.primary;
  return (
    <StyledPressable
      testID={id}
      accessibilityRole="button"
      accessibilityLabel={label}
      aria-expanded={expanded}
      accessibilityState={{
        disabled: disabled || busy,
        busy,
        expanded,
        selected: expanded === undefined && selected ? true : undefined,
      }}
      disabled={disabled || busy}
      onPress={action}
      onLongPress={cancel ? () => cancelAction?.action() : undefined}
      onAccessibilityEscape={cancelAction?.action}
      accessibilityActions={
        cancelAction
          ? [{ name: "longpress", label: cancelAction.label }]
          : undefined
      }
      onAccessibilityAction={
        cancelAction
          ? ({ nativeEvent }) => {
              if (nativeEvent.actionName === "longpress") cancelAction.action();
            }
          : undefined
      }
      style={({ pressed }) => [
        st.button,
        companion && st.toolTarget,
        iconOnly && st.iconTarget,
        iconOnly && pressed && st.iconPressed,
        kind === "choice" && st.choice,
        kind === "emphasis" && st.emphasis,
        kind === "primary" && st.primary,
        !iconOnly &&
          !companion &&
          pressed &&
          (kind === "primary" ? st.primaryPressed : st.pressed),
        disabled && !busyChoice && st.disabled,
      ]}
    >
      {({ pressed }) => (
        <View
          pointerEvents="none"
          style={[
            st.buttonFace,
            companion && st.toolFace,
            companion && st.companionFace,
            companion && pressed && st.pressed,
          ]}
        >
          {busy && (
            <ActivityIndicator
              accessible={false}
              size="small"
              color={busyChoice ? colors.action.secondaryFg : ink}
              style={busyChoice ? StyleSheet.absoluteFill : undefined}
            />
          )}
          {Step && !busy && (
            <Step size={23} color={ink} fill={ink} accessible={false} />
          )}
          {Icon &&
            !(iconOnly && busy) &&
            (isValidElement(Icon) ? (
              Icon
            ) : (
              <Icon
                size={kind === "utility" ? 22 : companion ? 17 : 16}
                color={ink}
              />
            ))}
          {!iconOnly && (
            <Text
              style={[
                st.buttonText,
                quiet && st.quietText,
                kind === "choice" && st.choiceText,
                // Keep the label's measured space while the spinner covers it.
                busyChoice && st.hiddenChoiceLabel,
                kind === "primary" && st.primaryText,
              ]}
            >
              {label}
            </Text>
          )}
        </View>
      )}
    </StyledPressable>
  );
}
