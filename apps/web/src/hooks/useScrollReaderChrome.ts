import {
  useEffect,
  useRef,
  type UIEvent,
  type WheelEvent,
  type TouchEvent,
  type PointerEvent,
} from "react";
import { useReaderChrome } from "@noquitlingo/shared/reader-chrome";

export function useScrollReaderChrome(identity: string, locked = false) {
  const { data, actions } = useReaderChrome(identity, locked);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const scrollbar = useRef<HTMLElement | null>(null);
  const { show, scrollBy, scrollTo } = actions;
  useEffect(() => {
    const release = () => {
      scrollbar.current = null;
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      release();
      touch.current = null;
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, [identity]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key === "Tab" ||
        event.key === "Escape" ||
        event.key === "Home"
      ) {
        show();
        return;
      }
      const target = event.target;
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        (target instanceof Element &&
          target.closest(
            "input, textarea, select, button, [data-player-title-scroll], [contenteditable='true']",
          ))
      )
        return;
      if (["ArrowDown", "PageDown", "ArrowRight"].includes(event.key))
        scrollBy(24);
      if (["ArrowUp", "PageUp", "ArrowLeft"].includes(event.key)) scrollBy(-12);
      if (event.key === " ") scrollBy(event.shiftKey ? -24 : 24);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [show, scrollBy]);
  return {
    hidden: data.hidden,
    show,
    scrollBindings: {
      // Wheel/touch/key deltas already own their gesture. Counting the resulting
      // scroll again doubles travel; restore/scrollIntoView are not gestures.
      onScrollCapture: (event: UIEvent<HTMLElement>) => {
        const target = event.target;
        if (target instanceof HTMLElement && scrollbar.current === target)
          scrollTo(target.scrollTop, target.clientHeight);
      },
      onPointerDownCapture: (event: PointerEvent<HTMLElement>) => {
        const target = event.target;
        if (!(target instanceof HTMLElement) || event.pointerType !== "mouse")
          return;
        const rect = target.getBoundingClientRect();
        if (
          target.scrollHeight > target.clientHeight &&
          (event.clientX < rect.left + target.clientLeft ||
            event.clientX >= rect.left + target.clientLeft + target.clientWidth)
        ) {
          scrollbar.current = target;
          scrollTo(target.scrollTop, target.clientHeight, false);
        }
      },
      onWheelCapture: (event: WheelEvent<HTMLElement>) => {
        if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))
          return;
        scrollBy(
          event.deltaY *
            (event.deltaMode === 1
              ? 16
              : event.deltaMode === 2
                ? event.currentTarget.clientHeight
                : 1),
        );
      },
      onTouchStartCapture: (event: TouchEvent<HTMLElement>) => {
        const point = event.touches[0];
        touch.current =
          event.touches.length === 1 && point
            ? { x: point.clientX, y: point.clientY }
            : null;
      },
      onTouchMoveCapture: (event: TouchEvent<HTMLElement>) => {
        const point = event.touches[0];
        const previous = touch.current;
        if (event.touches.length !== 1 || !point || !previous) {
          touch.current = null;
          return;
        }
        const dy = previous.y - point.clientY;
        if (Math.abs(dy) > Math.abs(previous.x - point.clientX)) scrollBy(dy);
        touch.current = { x: point.clientX, y: point.clientY };
      },
      onTouchEndCapture: () => {
        touch.current = null;
      },
      onTouchCancelCapture: () => {
        touch.current = null;
      },
    },
  };
}
