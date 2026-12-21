import { StyleSheet, View } from "react-native";
import { Canvas } from "@shopify/react-native-skia";
import { useDerivedValue, useSharedValue } from "react-native-reanimated";
import { MiniPlayerBloomMaterial } from "./MiniPlayerBloomMaterial";
import { useMiniPlayerArtworkImage } from "./useMiniPlayerArtworkImage";
import type { MiniPlayerEdgeArtwork } from "./miniPlayerEdgeArtwork";
import { useMobileTheme } from "../../theme/mobileThemeContext";

/** Material for the ordinary (non-edge-docked) audio bar, below its native cover. */
export function MiniPlayerBloomBackdrop({
  artwork,
  playing,
  edgeLayout = false,
}: {
  artwork: MiniPlayerEdgeArtwork;
  playing: boolean;
  edgeLayout?: boolean;
}) {
  const { colors } = useMobileTheme();
  const image = useMiniPlayerArtworkImage(artwork);
  const size = useSharedValue({ width: 1, height: 56 });
  const rect = useDerivedValue(() => ({
    rect: { x: 0, y: 0, ...size.value },
    rx: 15,
    ry: 15,
  }));
  const cover = useDerivedValue(() => ({
    x: edgeLayout ? 0 : 8,
    y: (size.value.height - (edgeLayout ? 56 : 40)) / 2,
    width: edgeLayout ? 56 : 40,
    height: edgeLayout ? 56 : 40,
  }));
  return (
    // Fabric doesn't dispatch Canvas layout. Measure the plate when it
    // changes rather than polling the canvas every frame while paused.
    <View
      pointerEvents="none"
      accessible={false}
      style={StyleSheet.absoluteFill}
      onLayout={({ nativeEvent: { layout } }) => {
        size.value = { width: layout.width, height: layout.height };
      }}
    >
      <Canvas style={StyleSheet.absoluteFill}>
        {image ? (
          <MiniPlayerBloomMaterial
            image={image}
            rect={rect}
            cover={cover}
            playing={playing}
            surfaceRgb={colors.surface.canvasRgb}
          />
        ) : null}
      </Canvas>
    </View>
  );
}
