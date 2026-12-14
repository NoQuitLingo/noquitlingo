import { createContext, useContext, type ComponentProps } from "react";
import { Platform, StyleSheet, Text, type TextProps } from "react-native";

// A retained iOS Fabric paragraph can redraw the larger glyphs inside its
// previous line box on a live Dynamic Type change. Recreate just that label,
// not its scroll, gesture, playback or input owner. Ordinary resizes do not
// change the key or notify the labels.
export const ChromeFontScale = createContext(1);

function IosChromeText(props: ComponentProps<typeof Text>) {
  const scale = useContext(ChromeFontScale);
  return <Text key={scale} {...props} />;
}

// For bounded controls and prose with explicit metrics, native font scaling
// can race ahead of a frame change. Apply the user's scale in the same
// React commit as the new line boxes, artwork and surrounding controls.
function IosLayoutText({ style, ...props }: TextProps) {
  const scale = useContext(ChromeFontScale);
  const { fontSize, lineHeight } = StyleSheet.flatten(style) ?? {};
  if (!fontSize || props.allowFontScaling === false) {
    return <Text {...props} style={style} />;
  }
  const cap = props.maxFontSizeMultiplier;
  const multiplier = cap && cap > 0 ? Math.min(scale, cap) : scale;
  return (
    <Text
      {...props}
      allowFontScaling={false}
      style={[
        style,
        {
          fontSize: fontSize * multiplier,
          lineHeight: lineHeight && lineHeight * multiplier,
        },
      ]}
    />
  );
}

// Android already scales native labels. Keep its original Text component
// instead of adding an extra context consumer to every retained list cell.
export const ChromeText = Platform.OS === "ios" ? IosChromeText : Text;
export const LayoutText = Platform.OS === "ios" ? IosLayoutText : Text;
