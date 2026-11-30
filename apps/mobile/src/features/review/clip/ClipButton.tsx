import { isValidElement, type ReactElement } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import type { LucideIcon } from "lucide-react-native";
import Svg, { Path } from "react-native-svg";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { podcastControlIconSize } from "../../podcast/PodcastControlIcons";
import { styles } from "./styles";

export function ClipLoopFlag({ mark }: { mark?: "A" | "B" }) {
  const { colors } = useMobileTheme();
  const ink = mark ? colors.action.primaryBg : colors.text.muted;
  return (
    <Svg
      width={podcastControlIconSize}
      height={podcastControlIconSize}
      viewBox="0 0 24 24"
      accessible={false}
    >
      <Path
        d="M3 21.5V2.5"
        stroke={ink}
        strokeWidth={2}
        strokeLinecap="round"
      />
      <Path
        d="M3 3h18l-2.5 6.8L21 17H3Z"
        fill={mark ? ink : "none"}
        stroke={ink}
        strokeWidth={1.8}
        strokeLinejoin="round"
      />
      {mark && (
        <Path
          d={
            mark === "A"
              ? "M7 14.1l3.6-8.4h.5l3.6 8.4M8.2 11.6h5.3"
              : "M8.5 5.8h3.4c3.4 0 3.5 4.1.1 4.1H8.5m0-4.1v8.4h3.8c3.7 0 3.7-4.3-.3-4.3"
          }
          fill="none"
          stroke={colors.action.primaryFg}
          strokeWidth={1.6}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </Svg>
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
  const utilityInk = active ? colors.action.primaryBg : colors.text.muted;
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
          {props.kind === "step" && !busy && (
            <Svg width={24} height={24} viewBox="0 0 24 24">
              <Path
                d={
                  props.direction === "back"
                    ? "M16.7 3 L7 12 L16.7 21"
                    : "M7.3 3 L17 12 L7.3 21"
                }
                fill="none"
                stroke={ink}
                strokeWidth={1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </Svg>
          )}
          {Icon &&
            !(iconOnly && busy) &&
            (isValidElement(Icon) ? (
              Icon
            ) : (
              <Icon
                size={
                  kind === "utility"
                    ? podcastControlIconSize
                    : companion
                      ? 17
                      : 16
                }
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
