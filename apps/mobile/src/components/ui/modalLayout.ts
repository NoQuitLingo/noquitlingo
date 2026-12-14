import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  I18nManager,
  Keyboard,
  PixelRatio,
  Platform,
  TextInput,
  type KeyboardEvent,
  type ModalProps,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useReducedMotion } from "react-native-reanimated";
import { useMobileWindowFrame, useMobileWindowInsets } from "../../lib/mobileWindowInsets";

export const modalSupportedOrientations: ModalProps["supportedOrientations"] =
  Platform.OS === "ios"
    ? ["portrait", "portrait-upside-down", "landscape-left", "landscape-right"]
    : undefined;

export const useModalFrame = useMobileWindowFrame;

// A focused editor can outlive a full keyboard withdrawal and re-entry.
// Only fall back to an unconfirmed frame if UIKit sends no replacement.
const KEYBOARD_TRANSFER_GRACE_MS = 500;

// A docked iOS keyboard can change frames without another show/hide pair.
// Use its intersection with the current window, never a cached local Y from
// the other display. Ignore floating keyboards and offscreen frames.
export function useIOSKeyboardInset(
  presented: boolean,
  { width, height }: { width: number; height: number },
  closing = false,
  fixedSheet?: { height: number; top: number },
) {
  const isPad = Platform.OS === "ios" && Platform.isPad;
  const [frame, setFrame] = useState<KeyboardEvent["endCoordinates"]>();
  const motionDuration = useRef(0);
  const lastHeight = useRef(height);
  const lastWidth = useRef(width);
  useLayoutEffect(() => {
    lastHeight.current = height;
    lastWidth.current = width;
  }, [height, width]);
  const docked = useRef<{
    width: number;
    height: number;
    inset: number;
    byWidth: Map<number, number>;
    portrait?: number;
    landscape?: number;
    editor: ReturnType<typeof TextInput.State.currentlyFocusedInput> | null;
  } | null>(null);
  useEffect(() => {
    if (Platform.OS !== "ios" || !presented) return;
    setFrame(Keyboard.metrics());
    let pending: ReturnType<typeof setTimeout> | undefined;
    const hide = (event: KeyboardEvent, completed = false) => {
      const end = event.endCoordinates;
      const sameWidth = Math.abs(end.width - lastWidth.current) <= 1;
      const editor = TextInput.State.currentlyFocusedInput();
      if (editor && editor === docked.current?.editor) {
        // A half turn can report didHide on the very next frame, before
        // the outgoing animation has played. While the same editor owns
        // focus, allow both legs of the transfer before releasing its dock.
        if (!completed || !sameWidth || (end.height && end.screenY < lastHeight.current - 1)) return;
        clearTimeout(pending);
        const transfer = Math.max(KEYBOARD_TRANSFER_GRACE_MS, 2 * event.duration);
        pending = setTimeout(() => setFrame(undefined), transfer);
        return;
      }
      clearTimeout(pending);
      if (docked.current && sameWidth) motionDuration.current = event.duration;
      setFrame(undefined);
    };
    const update = (event: KeyboardEvent, completed = false) => {
      const next = event.endCoordinates;
      if (!next.height || next.screenY >= lastHeight.current && Math.abs(next.width - lastWidth.current) <= 1) {
        hide(event, completed);
        return;
      }
      clearTimeout(pending);
      const last = docked.current;
      if (!isPad && !event.duration && last?.inset && last.editor &&
          last.editor === TextInput.State.currentlyFocusedInput()) {
        // UIKit can project the destination keyboard through the rotating
        // window, or pair its new width with the old height (or just the
        // accessory row). Neither should overwrite this editor's measurements.
        const projected = Math.abs(PixelRatio.roundToNearestPixel(next.height) - next.height) > 0.01;
        const narrowing = next.width === last.height && next.width < last.width;
        if (projected || (narrowing && next.height <= last.inset &&
            last.byWidth.get(next.width) !== next.height)) {
          pending = setTimeout(() => setFrame(next), KEYBOARD_TRANSFER_GRACE_MS);
          return;
        }
      }
      // Animate ordinary focus with the system keyboard. A posture change
      // already has its own transition and must not animate stale frames.
      if (!docked.current?.inset && Math.abs(next.width - lastWidth.current) <= 1 &&
          next.screenY + next.height >= lastHeight.current - 1) {
        motionDuration.current = event.duration;
      }
      setFrame(next);
    };
    const listeners = [
      Keyboard.addListener("keyboardWillChangeFrame", update),
      Keyboard.addListener("keyboardDidChangeFrame", (event) => update(event, true)),
      Keyboard.addListener("keyboardWillShow", update),
      Keyboard.addListener("keyboardDidShow", (event) => update(event, true)),
      Keyboard.addListener("keyboardWillHide", hide),
      Keyboard.addListener("keyboardDidHide", (event) => hide(event, true)),
    ];
    return () => {
      clearTimeout(pending);
      listeners.forEach((listener) => listener.remove());
    };
  }, [isPad, presented]);
  const matches = frame && (Math.abs(frame.width - width) <= 1 ||
    (isPad && frame.screenX <= 0 && frame.screenX + frame.width >= width));
  const inset = presented && matches && frame.screenY > 0 &&
    frame.screenY + frame.height >= height - 1
    ? Math.max(0, Math.min(frame.height, height - frame.screenY))
    : 0;
  useLayoutEffect(() => {
    if (inset) {
      const editor = TextInput.State.currentlyFocusedInput();
      const old = docked.current;
      const last = old?.editor === editor ? old : undefined;
      const byWidth = last?.byWidth ?? new Map<number, number>();
      byWidth.set(width, inset);
      docked.current = {
        width,
        height,
        inset,
        byWidth,
        portrait: height > width ? inset : last?.portrait,
        landscape: width > height ? inset : last?.landscape,
        editor,
      };
    } else if (!presented || !frame || matches) {
      const last = docked.current;
      // UIKit may fully hide and re-show the keyboard on the old panel
      // before delivering the new bounds. Release the occupied space, not
      // this editor's measurements for the other orientations.
      docked.current = presented && last?.editor &&
        last.editor === TextInput.State.currentlyFocusedInput()
        ? { ...last, inset: 0 }
        : null;
    }
  }, [frame, height, inset, matches, presented, width]);

  // Either notification can arrive first. Bridge both orderings, but never
  // carry one editor's keyboard into another editor or a floating keyboard.
  const prior = docked.current;
  let bottom = inset;
  if (presented && frame && !matches && prior?.inset && prior.editor &&
      frame.screenX === 0 && TextInput.State.currentlyFocusedInput() === prior.editor) {
    // On the return trip the same editor's destination inset is known;
    // borrowing the tall keyboard here would leave a gap in landscape.
    // A first transfer into portrait can precede the destination keyboard
    // notification. Reserve room for the taller keyboard until it arrives;
    // never carry this estimate into the measured cache.
    const last = (height > width ? prior.portrait : prior.landscape) ?? prior.inset;
    // The suggestion row occupies a larger fraction of a short cover.
    const fallback = height > width && !isPad
      ? Math.max(last, height * (width < 500 ? 0.46 : 0.4))
      : last;
    // The keyboard can reach the new bottom before its reported width
    // changes. Use that intersection provisionally, not as a measurement.
    const atBottom = Math.abs(frame.screenY + frame.height - height) < 1;
    bottom = Math.min(prior.byWidth.get(width) ?? (atBottom ? frame.height : fallback), height * 0.55);
  }

  // A closing sheet already translates to the bottom of the window.
  // Applying the keyboard's downward layout animation too would double
  // its velocity and release the underlying player before the keyboard.
  const previous = useRef({ bottom: 0, width, height, duration: 0 });
  const old = previous.current;
  if (closing && presented) bottom = old.bottom;

  // Only a real keyboard show/hide animates. Keep its duration through
  // unrelated renders, but never interpolate between two panel geometries.
  const reduced = useReducedMotion();
  let duration = 0;
  if (presented && !closing && !reduced && old.width === width && old.height === height) {
    if (old.bottom === bottom) duration = old.duration;
    else if (Boolean(old.bottom) !== Boolean(bottom)) {
      duration = bottom > 0 ? Math.min(motionDuration.current, 200) : motionDuration.current;
    }
  }
  useLayoutEffect(() => {
    previous.current = { bottom, width, height, duration };
    motionDuration.current = 0;
  }, [bottom, duration, height, width]);

  // A shared-value write in a layout effect can land one frame after the
  // playlist switches columns. Commit both edges with the new layout and
  // let only this host interpolate them during an ordinary focus change.
  const hostStyle = {
    paddingBottom: bottom,
    ...(fixedSheet && {
      justifyContent: "flex-start" as const,
      paddingTop: Math.max(fixedSheet.top, height - fixedSheet.height - bottom),
    }),
    transitionProperty: ["paddingTop", "paddingBottom"] as ("paddingTop" | "paddingBottom")[],
    transitionDuration: duration,
    transitionTimingFunction: "ease-out" as const,
  };
  return { inset: bottom, hostStyle };
}

// On the upright cover display the camera, clock and radios stack in one
// upper corner. Keep controls there inside the physical inset; the content
// below that stack can use the full width of a window-level presentation.
export function modalStatusCorner(
  frame: { width: number; height: number },
  insets: { left: number; right: number; top: number },
) {
  return Platform.OS === "ios" && !Platform.isPad && frame.height > frame.width &&
    insets.top === 0 && (!insets.left || !insets.right)
    ? Math.max(insets.left, insets.right)
    : 0;
}

// Full-window iOS modals cover native tabs but inherit their React context.
const useInsets = Platform.OS === "ios" ? useMobileWindowInsets : useSafeAreaInsets;

export function useModalInsets(minimumSidePadding = 0) {
  const insets = useInsets();
  const left = Math.max(minimumSidePadding, insets.left);
  const right = Math.max(minimumSidePadding, insets.right);
  // Map physical edges explicitly: RN can mirror paddingLeft/Right in RTL.
  const rtl = left !== right && I18nManager.isRTL;
  const sidePadding =
    Platform.OS === "ios"
      ? {
          paddingStart: rtl ? right : left,
          paddingEnd: rtl ? left : right,
        }
      : undefined;
  return { ...insets, sidePadding };
}
