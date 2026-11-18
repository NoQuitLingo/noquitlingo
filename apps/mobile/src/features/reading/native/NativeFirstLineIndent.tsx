import React from "react";
import { View, useWindowDimensions } from "react-native";
import { nativeFirstLineWidth } from "./sourceTextLayout";

const nativeOnly = { cssInterop: false } as const;

interface IndentProps {
  em?: number;
  fontSize?: number;
  inline?: boolean;
  testID?: string;
}

/** An inert layout attachment, never a space/tab in canonical or rendered text. */
export function NativeFirstLineIndent(props: IndentProps) {
  const em = props.em;
  if (typeof em !== "number" || !Number.isFinite(em) || em <= 0 || em > 4)
    return null;
  return <MeasuredIndent {...props} em={em} />;
}

function MeasuredIndent({
  em,
  fontSize = 18,
  inline = false,
  testID,
}: IndentProps & { em: number }) {
  const { width, fontScale } = useWindowDimensions();
  const style = React.useMemo(
    () => ({
      width: nativeFirstLineWidth(em ?? 0, fontSize, fontScale, width - 40),
      maxWidth: inline ? undefined : ("30%" as const),
      height: 1,
      flexShrink: 0,
    }),
    [em, fontSize, fontScale, inline, width],
  );
  if (style.width === 0) return null;
  return (
    <View
      {...nativeOnly}
      testID={testID}
      style={style}
      collapsable={false}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
    />
  );
}
