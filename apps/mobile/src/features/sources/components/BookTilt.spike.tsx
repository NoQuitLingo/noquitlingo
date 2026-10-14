import { useMemo, type ReactNode } from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import { rgbaToken } from "../../../styles/tokens";
import { useMobileTheme } from "../../../theme/mobileThemeContext";

const INITIAL_YAW = 16;
const MAX_YAW = 35;
const MAX_PITCH = 10;
const RADIANS = Math.PI / 180;
const EDGE_FACES = ["spine", "foreEdge", "top", "bottom"] as const;
const PAGE_LINES = [0.2, 0.4, 0.6, 0.8];
type Face = "front" | (typeof EDGE_FACES)[number];
type Point = [number, number, number];

type BookGeometry = {
  width: number;
  height: number;
  thickness: number;
  yaw: SharedValue<number>;
  pitch: SharedValue<number>;
  depth: SharedValue<number>;
  reducedMotion: boolean;
};

/** Project every face from the same rigid book, not independently offset cards. */
function projectFace(
  face: Face,
  width: number,
  height: number,
  thickness: number,
  yaw: number,
  pitch: number,
  amount: number,
) {
  "worklet";
  const cy = Math.cos(yaw * RADIANS);
  const sy = Math.sin(yaw * RADIANS);
  const cx = Math.cos(pitch * RADIANS);
  const sx = Math.sin(pitch * RADIANS);
  const rotate = ([x, y, z]: Point): Point => [
    cy * x + sy * z,
    sx * sy * x + cx * y - sx * cy * z,
    -cx * sy * x + sx * y + cx * cy * z,
  ];
  // Avoid singular native matrices while the depth is hidden during a handoff.
  const scale = Math.max(amount, 0.001);
  let u: Point = [1, 0, 0];
  let v: Point = [0, 1, 0];
  let normal: Point = [0, 0, 1];
  let center: Point = [0, 0, (thickness * amount) / 2];

  switch (face) {
    case "spine":
      u = [0, 0, scale];
      normal = [-1, 0, 0];
      center = [-width / 2, 0, 0];
      break;
    case "foreEdge":
      u = [0, 0, -scale];
      normal = [1, 0, 0];
      center = [width / 2, 0, 0];
      break;
    case "top":
      v = [0, 0, scale];
      normal = [0, -1, 0];
      center = [0, -height / 2, 0];
      break;
    case "bottom":
      v = [0, 0, -scale];
      normal = [0, 1, 0];
      center = [0, height / 2, 0];
      break;
  }

  const xAxis = rotate(u);
  const yAxis = rotate(v);
  const zAxis = rotate(normal);
  const origin = rotate(center);
  // Orthographic projection gives every shared corner identical screen-space
  // coordinates. Do not pass a 3D matrix to Android: native decomposition can
  // change the top face's orientation and apply a different camera to each view.
  const a = xAxis[0];
  const b = xAxis[1];
  const c = yAxis[0];
  const d = yAxis[1];
  // A = R(outer) * scale * R(inner). Nest the two rotations in separate native
  // views: a single flattened affine matrix would also lose its shear on Android.
  const axis =
    0.5 * Math.atan2(2 * (a * c + b * d), a * a + b * b - c * c - d * d);
  const axisX = a * Math.cos(axis) + c * Math.sin(axis);
  const axisY = b * Math.cos(axis) + d * Math.sin(axis);
  const scaleX = Math.sqrt(axisX * axisX + axisY * axisY);
  return {
    visible: zAxis[2] > 0.001,
    x: origin[0],
    y: origin[1],
    outerRotation: Math.atan2(axisY, axisX),
    innerRotation: -axis,
    scaleX,
    scaleY: scaleX > 0.000001 ? (a * d - b * c) / scaleX : 0,
  };
}

function BookPlane({
  face,
  model,
  backgroundColor,
  shadow,
  children,
}: {
  face: Face;
  model: BookGeometry;
  backgroundColor: string;
  shadow?: ViewStyle;
  children: ReactNode;
}) {
  const { width, height, thickness, yaw, pitch, depth, reducedMotion } = model;
  const side = face === "spine" || face === "foreEdge";
  const horizontal = face === "top" || face === "bottom";
  const planeWidth = side ? thickness : width;
  const planeHeight = horizontal ? thickness : height;
  const projection = useDerivedValue(() => {
    const amount = reducedMotion ? 1 : depth.value;
    return projectFace(
      face,
      width,
      height,
      thickness,
      yaw.value * amount,
      pitch.value * amount,
      amount,
    );
  });
  const projected = useAnimatedStyle((): ViewStyle => {
    const plane = projection.value;
    const amount = reducedMotion ? 1 : depth.value;
    return {
      opacity: plane.visible ? (face === "front" ? 1 : amount) : 0,
      transform: [
        { translateX: plane.x },
        { translateY: plane.y },
        { rotateZ: `${plane.outerRotation}rad` },
        { scaleX: plane.scaleX },
        { scaleY: plane.scaleY },
      ],
    };
  });
  const texture = useAnimatedStyle((): ViewStyle => ({
    transform: [{ rotateZ: `${projection.value.innerRotation}rad` }],
  }));
  return (
    <Animated.View
      pointerEvents="none"
      collapsable={false}
      style={[
        {
          position: "absolute",
          // Every face's untransformed center is the same book-space origin.
          left: (width - planeWidth) / 2,
          top: (height - planeHeight) / 2,
          width: planeWidth,
          height: planeHeight,
          overflow: "visible",
        },
        projected,
      ]}
    >
      <Animated.View
        collapsable={false}
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor, overflow: "visible" },
          shadow,
          texture,
        ]}
      >
        {children}
      </Animated.View>
    </Animated.View>
  );
}

/** Wrap only the cover's outer edge, not a second copy of its title. */
function BookSpineMaterial({
  children,
  width,
  thickness,
  ink,
}: {
  children: ReactNode;
  width: number;
  thickness: number;
  ink: string;
}) {
  const stripWidth = width * 0.04;
  return (
    <View
      style={styles.edgeTexture}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View
        style={{
          position: "absolute",
          top: 0,
          bottom: 0,
          left: thickness,
          width: stripWidth,
          overflow: "hidden",
          transformOrigin: "left center",
          transform: [{ scaleX: -thickness / stripWidth }],
        }}
      >
        {/* Mirror the narrow crop so the cover's left edge meets the hinge. */}
        <View style={{ width, height: "100%" }}>{children}</View>
      </View>
      <View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: ink, opacity: 0.12 },
        ]}
      />
      <View
        style={[
          styles.verticalLine,
          { right: 0, backgroundColor: ink, opacity: 0.22 },
        ]}
      />
    </View>
  );
}

/** Throwaway book-material/drag spike. Artwork is still owned by AnimatedBook. */
export function BookTiltSpike({
  children,
  spineArtwork,
  width,
  depth,
  enabled,
  reducedMotion,
  onInteractionChange,
}: {
  children: ReactNode;
  spineArtwork?: ReactNode;
  width: number;
  depth: SharedValue<number>;
  enabled: boolean;
  reducedMotion: boolean;
  onInteractionChange?: (active: boolean) => void;
}) {
  const { colors, shadows } = useMobileTheme();
  const height = width * 1.5;
  const thickness = Math.min(24, Math.max(14, width * 0.14));
  const ink = rgbaToken(colors.overlay.scrimRgb, 1);
  const paper = colors.overlay.white;
  const paperLine = rgbaToken(colors.overlay.scrimRgb, 0.14);
  const yaw = useSharedValue(INITIAL_YAW);
  const pitch = useSharedValue(0);
  const startYaw = useSharedValue(INITIAL_YAW);
  const startPitch = useSharedValue(0);

  const drag = useMemo(
    () =>
      Gesture.Pan()
        .enabled(enabled)
        .minDistance(2)
        .maxPointers(1)
        .shouldCancelWhenOutside(false)
        .onBegin(() => {
          startYaw.value = yaw.value;
          startPitch.value = pitch.value;
          if (onInteractionChange) runOnJS(onInteractionChange)(true);
        })
        .onUpdate((event) => {
          yaw.value = Math.max(
            -MAX_YAW,
            Math.min(
              MAX_YAW,
              startYaw.value + (event.translationX / width) * 65,
            ),
          );
          pitch.value = Math.max(
            -MAX_PITCH,
            Math.min(
              MAX_PITCH,
              startPitch.value - (event.translationY / height) * 32,
            ),
          );
        })
        .onFinalize(() => {
          // Keep the user's angle; the next drag continues from this same pose.
          if (onInteractionChange) runOnJS(onInteractionChange)(false);
        }),
    [
      enabled,
      height,
      onInteractionChange,
      pitch,
      startPitch,
      startYaw,
      width,
      yaw,
    ],
  );
  const model = { width, height, thickness, yaw, pitch, depth, reducedMotion };

  return (
    <GestureDetector gesture={drag}>
      <Animated.View
        collapsable={false}
        style={{ width, height, overflow: "visible" }}
        testID="book-tilt-spike"
      >
        {EDGE_FACES.map((face) => {
          const horizontal = face === "top" || face === "bottom";
          return (
            <BookPlane
              key={face}
              face={face}
              model={model}
              backgroundColor={paper}
            >
              {face === "spine" ? (
                <BookSpineMaterial
                  width={width}
                  thickness={thickness}
                  ink={ink}
                >
                  {spineArtwork}
                </BookSpineMaterial>
              ) : (
                <View style={styles.edgeTexture}>
                  {PAGE_LINES.map((fraction) => (
                    <View
                      key={fraction}
                      style={[
                        horizontal
                          ? styles.horizontalLine
                          : styles.verticalLine,
                        { backgroundColor: paperLine },
                        horizontal
                          ? { top: thickness * fraction }
                          : { left: thickness * fraction },
                      ]}
                    />
                  ))}
                  {[0, thickness - 0.75].map((position) => (
                    <View
                      key={position}
                      style={[
                        horizontal
                          ? styles.horizontalLine
                          : styles.verticalLine,
                        { backgroundColor: ink, opacity: 0.3 },
                        horizontal
                          ? { top: position, height: 0.75 }
                          : { left: position, width: 0.75 },
                      ]}
                    />
                  ))}
                </View>
              )}
            </BookPlane>
          );
        })}
        <BookPlane
          face="front"
          model={model}
          backgroundColor={colors.surface.subtle}
          shadow={shadows.soft}
        >
          <View style={styles.face}>
            {children}
            <View
              style={[styles.bindingSeam, { backgroundColor: paperLine }]}
            />
          </View>
        </BookPlane>
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  face: {
    ...StyleSheet.absoluteFill,
    borderRadius: 1.5,
    overflow: "hidden",
  },
  edgeTexture: { ...StyleSheet.absoluteFill, overflow: "hidden" },
  verticalLine: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: StyleSheet.hairlineWidth,
  },
  horizontalLine: {
    position: "absolute",
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
  },
  bindingSeam: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 4,
    width: StyleSheet.hairlineWidth,
  },
});
