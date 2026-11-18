import { useEffect, useState, type ComponentProps } from "react";
import { Pressable } from "react-native";

type StyledPressableProps = ComponentProps<typeof Pressable>;

/** Resolve callback styles before NativeWind, which only accepts static styles. */
export function StyledPressable({
  style,
  disabled,
  onPressIn,
  onPressOut,
  ...props
}: StyledPressableProps) {
  const [pressed, setPressed] = useState(false);
  const hasPressStyle = typeof style === "function";

  useEffect(() => {
    if (disabled) setPressed(false);
  }, [disabled]);

  return (
    <Pressable
      {...props}
      disabled={disabled}
      style={hasPressStyle ? style({ pressed: pressed && !disabled }) : style}
      onPressIn={(event) => {
        if (hasPressStyle && !disabled) setPressed(true);
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        if (hasPressStyle) setPressed(false);
        onPressOut?.(event);
      }}
    />
  );
}
