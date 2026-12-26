import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  type AccessibilityActionEvent,
  type GestureResponderEvent,
  I18nManager,
  Platform,
  type ScrollView,
  type View,
} from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { authService } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { hideContinueItem } from "@lumoralingo/shared";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { playMobileHaptic } from "../../lib/mobileHaptics";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
import type { ContinueApiItem, ContinueItem } from "./navTypes";

export function useContinueBookHide(active: boolean) {
  const { t } = useI18n();
  const [revealed, setRevealed] = useState<string | null>(null);
  const touch = useRef<{ x: number; y: number; cancelled: boolean } | null>(
    null,
  );
  const hiding = useRef(new Set<string>());
  const rail = useRef<ScrollView>(null);
  const revealedSlot = useRef<View>(null);
  const reduceMotion = useReducedMotion();

  // A partly visible cover can receive a hold with its entire × offscreen.
  // Measure only on reveal, not on every scroll or layout of the rail.
  useLayoutEffect(() => {
    if (!revealed) return;
    const scroll = rail.current?.getNativeScrollRef();
    if (!scroll || !revealedSlot.current) return;
    const viewport = scroll.getBoundingClientRect();
    const slot = revealedSlot.current.getBoundingClientRect();
    const delta =
      Math.min(0, slot.left - viewport.left) ||
      Math.max(0, slot.right - viewport.right);
    if (Math.abs(delta) < 1) return;
    const left = scroll.scrollLeft + delta;
    // iOS scrollTo uses a leading-edge offset, unlike DOM geometry.
    const x =
      Platform.OS === "ios" && I18nManager.isRTL
        ? scroll.scrollWidth - scroll.clientWidth - left
        : left;
    rail.current?.scrollTo({ x, animated: !reduceMotion });
  }, [revealed, reduceMotion]);

  const cancel = useCallback(() => {
    if (touch.current) touch.current.cancelled = true;
    setRevealed(null);
  }, []);
  useEffect(() => {
    if (!active) cancel();
  }, [active, cancel]);

  function forCard(
    item: ContinueItem,
    record: ContinueApiItem | undefined,
    open: () => void,
  ) {
    if (
      !record ||
      (record.source_type === "epub" && !record.source_id?.startsWith("epub:"))
    ) {
      return { press: { onPress: open } };
    }
    // The visible title may be a chapter, but the action hides the whole book.
    const label = t("navigation:dashboard.continue.hideBook", {
      title: record.title.trim() || item.title,
    });
    const hide = async () => {
      if (!active || hiding.current.has(record.id)) return;
      cancel();
      hiding.current.add(record.id);
      const current = authService.captureRuntimeGuard();
      try {
        await hideContinueItem(record);
      } catch (error) {
        if (!current()) return;
        reportMobileActionFailure(error, { operation: "home.continue.hide" });
        showNativeNotice({
          message:
            record.source_type === "podcast"
              ? t("errors:generic.message")
              : t("navigation:dashboard.continue.hideFailed"),
          tone: "warning",
        });
      } finally {
        hiding.current.delete(record.id);
      }
    };
    return {
      press: {
        delayLongPress: 500,
        // Pressability cancels a hold on travel, but can still deliver a tap
        // inside the card. Only a new touch (not re-entry) resets that veto.
        onTouchStart(event: GestureResponderEvent) {
          event.stopPropagation();
          const { pageX, pageY } = event.nativeEvent;
          touch.current = { x: pageX, y: pageY, cancelled: false };
          setRevealed(null);
        },
        onPressMove({ nativeEvent }: GestureResponderEvent) {
          const start = touch.current;
          if (
            start &&
            !start.cancelled &&
            Math.hypot(
              nativeEvent.pageX - start.x,
              nativeEvent.pageY - start.y,
            ) > 10
          )
            cancel();
        },
        onLongPress() {
          if (!active || touch.current?.cancelled) return;
          playMobileHaptic("gesture");
          setRevealed(item.id);
        },
        onPress(event: GestureResponderEvent) {
          if (touch.current?.cancelled && event?.nativeEvent?.touches) return;
          cancel();
          open();
        },
        onFocus: () => setRevealed(item.id),
        accessibilityActions: [{ name: "hide", label }],
        onAccessibilityAction({ nativeEvent }: AccessibilityActionEvent) {
          if (nativeEvent.actionName === "hide") void hide();
        },
        onAccessibilityEscape: cancel,
      },
      button:
        active && revealed === item.id
          ? { label, onHide: hide, onDismiss: cancel }
          : undefined,
    };
  }
  return { cancel, forCard, rail, revealedSlot };
}
