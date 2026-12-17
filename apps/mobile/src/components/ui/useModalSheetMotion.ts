import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Keyboard, Platform } from "react-native";
import { Gesture } from "react-native-gesture-handler";
import {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useNativePresentation } from "./nativePresentation";

const timing = {
  duration: 180,
  easing: Easing.out(Easing.cubic),
  reduceMotion: ReduceMotion.System,
};

const keyboardExit = {
  ...timing,
  duration: 320,
  easing: Easing.inOut(Easing.cubic),
};

/** Motion only: callers retain their modal, keyboard, content and data owners. */
export function useModalSheetMotion(
  visible: boolean,
  onClose: () => void,
  distance: number,
  keyboardSheet = false,
) {
  useNativePresentation(visible);
  const [presented, setPresented] = useState(visible);
  const [backdropVisible, setBackdropVisible] = useState(visible);
  const visibleRef = useRef(visible);
  const closeRequested = useRef(false);
  const dismissingKeyboard = useRef(false);
  const onCloseRef = useRef(onClose);
  visibleRef.current = visible;
  onCloseRef.current = onClose;
  const offset = useSharedValue(distance);
  const backdrop = useSharedValue(0);
  const dragClosing = useSharedValue(false);

  const finishClose = useCallback(() => {
    if (!visibleRef.current) setPresented(false);
  }, []);
  const close = useCallback(() => {
    if (closeRequested.current) return;
    closeRequested.current = true;
    dismissingKeyboard.current =
      keyboardSheet && Platform.OS === "ios" && Keyboard.isVisible();
    setBackdropVisible(false);
    // Notify the owner now, not at the end of the visual exit.
    onCloseRef.current();
  }, [keyboardSheet]);

  useEffect(() => {
    if (visible) {
      closeRequested.current = false;
      dismissingKeyboard.current = false;
      setPresented(true);
      setBackdropVisible(true);
      dragClosing.value = false;
      offset.value = withTiming(0, timing);
      backdrop.value = withTiming(1, timing);
    } else {
      setBackdropVisible(false);
      dragClosing.value = true;
      const waitForKeyboard = dismissingKeyboard.current;
      // Retain the modal until the keyboard has left. The sheet itself
      // must clear the window sooner, before keyboard withdrawal exposes
      // the already dismissed owner's reset content underneath.
      const onExit = (finished?: boolean) => {
        "worklet";
        if (finished) scheduleOnRN(finishClose);
      };
      offset.value = withTiming(
        distance,
        timing,
        waitForKeyboard ? undefined : onExit,
      );
      backdrop.value = withTiming(
        0,
        waitForKeyboard ? keyboardExit : timing,
        waitForKeyboard ? onExit : undefined,
      );
    }
  }, [backdrop, distance, dragClosing, finishClose, offset, visible]);

  useEffect(
    () => () => {
      cancelAnimation(offset);
      cancelAnimation(backdrop);
    },
    [backdrop, offset],
  );

  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetY([-6, 6])
        .failOffsetX([-24, 24])
        .onStart(() => {
          cancelAnimation(offset);
          dragClosing.value = false;
        })
        .onUpdate((event) => {
          offset.value = Math.max(0, event.translationY);
        })
        .onEnd((event) => {
          if (event.translationY > 96 || event.velocityY > 1100) {
            dragClosing.value = true;
            // Continue the drag on the UI thread without pausing at release
            // for the owner and keyboard to process the close request.
            offset.value = withTiming(distance, timing);
            if (!keyboardSheet || Platform.OS !== "ios") backdrop.value = 0;
            scheduleOnRN(close);
          } else {
            offset.value = withTiming(0, timing);
          }
        })
        .onFinalize(() => {
          if (!dragClosing.value) offset.value = withTiming(0, timing);
        }),
    [backdrop, close, distance, dragClosing, keyboardSheet, offset],
  );

  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: offset.value }],
  }));
  const backdropStyle = useAnimatedStyle(() => ({ opacity: backdrop.value }));
  return {
    presented,
    backdropVisible,
    sheetStyle,
    backdropStyle,
    gesture,
    close,
  };
}
