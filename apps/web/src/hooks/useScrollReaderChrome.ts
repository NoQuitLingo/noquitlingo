import {
  useEffect,
  useRef,
  type UIEvent,
  type WheelEvent,
  type TouchEvent,
} from "react";
import { useReaderChrome } from "@lumoralingo/shared/reader-chrome";

export function useScrollReaderChrome(identity: string, locked = false) {
  const { data, actions } = useReaderChrome(identity, locked);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const { show, scrollBy, scrollTo } = actions;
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
            "input, textarea, select, button, [contenteditable='true']",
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
      onScrollCapture: (event: UIEvent<HTMLElement>) => {
        const target = event.target;
        if (target instanceof HTMLElement)
          scrollTo(target.scrollTop, target.clientHeight);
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
