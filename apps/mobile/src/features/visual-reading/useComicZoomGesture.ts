import { useCallback, useMemo, useState } from "react";
import { Gesture } from "react-native-gesture-handler";
import {
  cancelAnimation,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

const MIN_PINCH_SCALE = 0.85;
const MAX_ZOOM_SCALE = 4;
const ZOOMED_IN_THRESHOLD = 1.02;

export type ComicZoomPanAxis = "both" | "horizontal";

const clampZoomTranslation = (
  value: number,
  scale: number,
  contentSize: number,
  containerSize: number,
) => {
  "worklet";
  const maxOffset = Math.max(0, (contentSize * scale - containerSize) / 2);
  return Math.min(maxOffset, Math.max(-maxOffset, value));
};

export const useComicZoomGesture = ({
  containerWidth,
  containerHeight,
  contentWidth,
  contentHeight,
  panAxis,
  onGestureSettled,
}: {
  containerWidth: number;
  containerHeight: number;
  contentWidth: number;
  contentHeight: number;
  panAxis: ComicZoomPanAxis;
  onGestureSettled?: () => void;
}) => {
  const scale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const pinchStart = useSharedValue({
    scale: 1,
    eventScale: 1,
    translateX: 0,
    translateY: 0,
    focalX: 0,
    focalY: 0,
  });
  const panStart = useSharedValue({ translateX: 0, translateY: 0 });
  const [isZoomed, setIsZoomed] = useState(false);

  useAnimatedReaction(
    () => scale.value > ZOOMED_IN_THRESHOLD,
    (zoomed, previous) => {
      if (zoomed !== previous) {
        scheduleOnRN(setIsZoomed, zoomed);
      }
    },
  );

  const notifyGestureSettled = useCallback(() => {
    onGestureSettled?.();
  }, [onGestureSettled]);

  // Attach to the scrollable inside the zoom container so pinch can activate
  // even when the native scroll gesture already claimed the touch stream.
  const scrollNativeGesture = useMemo(() => Gesture.Native(), []);

  const pinchGesture = useMemo(
    () =>
      Gesture.Pinch()
        .simultaneousWithExternalGesture(scrollNativeGesture)
        .onStart((event) => {
          cancelAnimation(scale);
          cancelAnimation(translateX);
          cancelAnimation(translateY);
          pinchStart.value = {
            scale: scale.value,
            eventScale: event.scale,
            translateX: translateX.value,
            translateY: translateY.value,
            focalX: event.focalX - containerWidth / 2,
            focalY: event.focalY - containerHeight / 2,
          };
        })
        .onUpdate((event) => {
          // Never read the live focal point here: when a finger lifts, the
          // focal jumps to the remaining finger on a frame that still reports
          // two pointers, which visibly jolts the content on release. The
          // zoom stays anchored to the focal captured at pinch start instead.
          if (event.numberOfPointers < 2) {
            return;
          }
          const start = pinchStart.value;
          const nextScale = Math.min(
            MAX_ZOOM_SCALE,
            Math.max(
              MIN_PINCH_SCALE,
              start.scale * (event.scale / start.eventScale),
            ),
          );
          const scaleRatio = nextScale / start.scale;
          translateX.value = clampZoomTranslation(
            start.focalX - (start.focalX - start.translateX) * scaleRatio,
            nextScale,
            contentWidth,
            containerWidth,
          );
          translateY.value = clampZoomTranslation(
            start.focalY - (start.focalY - start.translateY) * scaleRatio,
            nextScale,
            contentHeight,
            containerHeight,
          );
          scale.value = nextScale;
        })
        .onFinalize(() => {
          if (scale.value <= ZOOMED_IN_THRESHOLD) {
            scale.value = withTiming(1);
            translateX.value = withTiming(0);
            translateY.value = withTiming(0);
          }
          scheduleOnRN(notifyGestureSettled);
        }),
    [
      containerHeight,
      containerWidth,
      contentHeight,
      contentWidth,
      notifyGestureSettled,
      pinchStart,
      scale,
      scrollNativeGesture,
      translateX,
      translateY,
    ],
  );

  const panGesture = useMemo(() => {
    const gesture = Gesture.Pan()
      .enabled(isZoomed)
      .maxPointers(1)
      .onStart(() => {
        cancelAnimation(translateX);
        cancelAnimation(translateY);
        panStart.value = {
          translateX: translateX.value,
          translateY: translateY.value,
        };
      })
      .onUpdate((event) => {
        translateX.value = clampZoomTranslation(
          panStart.value.translateX + event.translationX,
          scale.value,
          contentWidth,
          containerWidth,
        );
        if (panAxis === "both") {
          translateY.value = clampZoomTranslation(
            panStart.value.translateY + event.translationY,
            scale.value,
            contentHeight,
            containerHeight,
          );
        }
      })
      .onEnd(() => {
        scheduleOnRN(notifyGestureSettled);
      });
    if (panAxis === "horizontal") {
      // Vertical drags stay owned by the inner scrollable while zoomed.
      gesture.activeOffsetX([-12, 12]).failOffsetY([-12, 12]);
    }
    return gesture;
  }, [
    containerHeight,
    containerWidth,
    contentHeight,
    contentWidth,
    isZoomed,
    notifyGestureSettled,
    panAxis,
    panStart,
    scale,
    translateX,
    translateY,
  ]);

  const zoomGesture = useMemo(
    () => Gesture.Simultaneous(pinchGesture, panGesture),
    [panGesture, pinchGesture],
  );

  const zoomAnimatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { scale: scale.value },
    ] as const,
  }));

  const resetZoom = useCallback(() => {
    cancelAnimation(scale);
    cancelAnimation(translateX);
    cancelAnimation(translateY);
    scale.value = 1;
    translateX.value = 0;
    translateY.value = 0;
  }, [scale, translateX, translateY]);

  return {
    isZoomed,
    resetZoom,
    scrollNativeGesture,
    zoomAnimatedStyle,
    zoomGesture,
  };
};
