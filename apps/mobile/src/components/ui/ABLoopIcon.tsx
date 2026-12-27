import { StyleSheet, Text, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { AB_LOOP_ICON, type ABLoopIconMark } from "@noquitlingo/shared";

export function ABLoopIcon({
  mark,
  color,
  size = AB_LOOP_ICON.toolbarSize,
}: {
  mark: ABLoopIconMark;
  color: string;
  size?: number;
}) {
  const { arrowPath, viewBoxSize, strokeWidth, letterSize } = AB_LOOP_ICON;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size }}
    >
      <Svg
        width={size}
        height={size}
        viewBox={`0 0 ${viewBoxSize} ${viewBoxSize}`}
      >
        <Path
          d={arrowPath}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </Svg>
      <View style={[StyleSheet.absoluteFill, styles.letters]}>
        <Text
          allowFontScaling={false}
          style={[
            styles.mark,
            { color, fontSize: (size * letterSize) / viewBoxSize },
          ]}
        >
          {mark}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  letters: { alignItems: "center", justifyContent: "center" },
  mark: {
    fontWeight: "600",
    includeFontPadding: false,
    writingDirection: "ltr",
  },
});
