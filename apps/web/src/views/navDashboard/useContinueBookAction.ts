import { useI18n } from "@lumoralingo/i18n/react";
import { hideContinueBook } from "@lumoralingo/shared";
import {
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";

import { useScopedToast } from "../../components/ui/Toast";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";

export function useContinueBookAction(
  chapterSourceId: string | undefined,
  onOpen: () => void,
) {
  const { t } = useI18n();
  const { showScopedToast, dismissScopedToast } = useScopedToast(
    chapterSourceId ?? "",
  );
  const slot = useRef<HTMLDivElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const [reveal, setReveal] = useState<"hover" | "focus" | "touch" | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const hold = useRef<{ x: number; y: number; timer: number } | null>(null);
  const suppressOpen = useRef(false);

  const cancelHold = () => {
    if (hold.current) window.clearTimeout(hold.current.timer);
    hold.current = null;
  };
  useEffect(() => cancelHold, [chapterSourceId]);

  useEffect(() => {
    if (!reveal) return;
    const dismissOutside = (event: globalThis.PointerEvent) => {
      if (!slot.current?.contains(event.target as Node)) setReveal(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (slot.current?.contains(document.activeElement))
        openButton.current?.focus();
      setReveal(null);
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("keydown", escape);
    };
  }, [reveal]);

  const slotProps = chapterSourceId && {
    ref: slot,
    onPointerEnter(event: PointerEvent) {
      if (event.pointerType !== "touch")
        setReveal((previous) => previous ?? "hover");
    },
    onPointerLeave() {
      setReveal((previous) => (previous === "hover" ? null : previous));
    },
    onFocus(event: FocusEvent) {
      if (event.target.matches(":focus-visible")) setReveal("focus");
    },
    onBlur(event: FocusEvent) {
      if (!event.currentTarget.contains(event.relatedTarget)) setReveal(null);
    },
  };

  const openProps = chapterSourceId
    ? {
        ref: openButton,
        onPointerDown(event: PointerEvent<HTMLButtonElement>) {
          cancelHold();
          suppressOpen.current = false;
          if (event.pointerType !== "touch" || event.isPrimary === false)
            return;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          hold.current = {
            x: event.clientX,
            y: event.clientY,
            timer: window.setTimeout(() => {
              suppressOpen.current = true;
              setReveal("touch");
            }, 500),
          };
        },
        onPointerMove(event: PointerEvent) {
          const start = hold.current;
          if (
            start &&
            Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10
          ) {
            cancelHold();
            suppressOpen.current = true;
          }
        },
        onPointerUp: cancelHold,
        onPointerCancel: cancelHold,
        onPointerLeave: cancelHold,
        onContextMenu(event: MouseEvent) {
          if (hold.current || reveal === "touch") event.preventDefault();
        },
        onKeyDown() {
          suppressOpen.current = false;
        },
        onClick() {
          if (!suppressOpen.current) onOpen();
          suppressOpen.current = false;
        },
      }
    : { onClick: onOpen };

  const hide = async () => {
    if (!chapterSourceId || saving) return;
    dismissScopedToast();
    setSaving(true);
    try {
      await hideContinueBook(chapterSourceId);
    } catch (error) {
      reportWebActionFailure(error, { operation: "navigation.continue.hide" });
      if (slot.current)
        showScopedToast(t("navigation:dashboard.continue.hideFailed"), "error");
    } finally {
      setSaving(false);
    }
  };

  return { slotProps, openProps, hide, saving, revealed: reveal !== null };
}
