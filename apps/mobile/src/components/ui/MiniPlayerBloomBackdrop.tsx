import { useState } from "react";
import { StyleSheet } from "react-native";
import { Canvas } from "@shopify/react-native-skia";
import { useDerivedValue } from "react-native-reanimated";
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
  const [size, setSize] = useState({ width: 1, height: 56 });
  const rect = useDerivedValue(() => ({
    rect: { x: 0, y: 0, ...size },
    rx: 15,
    ry: 15,
  }));
  const cover = useDerivedValue(() => ({
    x: edgeLayout ? 3 : 8,
    y: (size.height - (edgeLayout ? 50 : 40)) / 2,
    width: edgeLayout ? 50 : 40,
    height: edgeLayout ? 50 : 40,
  }));
  return (
    <Canvas
      pointerEvents="none"
      accessible={false}
      style={StyleSheet.absoluteFill}
      onLayout={({ nativeEvent }) =>
        setSize({
          width: nativeEvent.layout.width,
          height: nativeEvent.layout.height,
        })
      }
    >
      {image ? (
        <MiniPlayerBloomMaterial
          image={image}
          rect={rect}
          cover={cover}
          playing={playing}
          surfaceColor={colors.surface.canvas}
          surfaceRgb={colors.surface.canvasRgb}
        />
      ) : null}
    </Canvas>
  );
}
