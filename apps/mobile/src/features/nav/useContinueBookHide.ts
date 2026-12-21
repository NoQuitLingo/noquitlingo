import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AccessibilityActionEvent,
  GestureResponderEvent,
} from "react-native";
import { authService } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { hideContinueBook } from "@lumoralingo/shared";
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
    const sourceId = record?.source_id;
    if (record?.source_type !== "epub" || !sourceId?.startsWith("epub:")) {
      return { press: { onPress: open } };
    }
    // The visible title may be the chapter, but the action hides the book.
    const label = t("navigation:dashboard.continue.hideBook", {
      title: record.title.trim() || item.title,
    });
    const hide = async () => {
      if (!active || hiding.current.has(sourceId)) return;
      cancel();
      hiding.current.add(sourceId);
      const current = authService.captureRuntimeGuard();
      try {
        await hideContinueBook(sourceId);
      } catch (error) {
        if (!current()) return;
        reportMobileActionFailure(error, { operation: "home.continue.hide" });
        showNativeNotice({
          message: t("navigation:dashboard.continue.hideFailed"),
          tone: "warning",
        });
      } finally {
        hiding.current.delete(sourceId);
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
  return { cancel, forCard };
}
