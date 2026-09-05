import { useEffect, useLayoutEffect, useRef } from "react";

const isEditing = (target: EventTarget | null) =>
  target instanceof Element &&
  Boolean(
    target.closest(
      "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], [role='dialog']",
    ),
  );

/** Extension-compatible modifier taps; never consume native keyboard shortcuts. */
export function useWordWiseShortcut(active: boolean, toggle: () => void) {
  const toggleRef = useRef(toggle);
  useLayoutEffect(() => {
    toggleRef.current = toggle;
  }, [toggle]);
  useEffect(() => {
    if (!active) return;
    let down: { key: string; at: number } | null = null;
    let last: { key: string; at: number } | null = null;
    const reset = () => {
      down = null;
      last = null;
    };
    const keyDown = (event: KeyboardEvent) => {
      if (
        isEditing(event.target) ||
        document.querySelector('[role="dialog"], dialog[open]') ||
        event.repeat ||
        event.altKey ||
        event.shiftKey ||
        (event.ctrlKey && event.metaKey)
      ) {
        reset();
        return;
      }
      if (event.key !== "Control" && event.key !== "Meta") {
        reset();
        return;
      }
      down = { key: event.key, at: performance.now() };
    };
    const keyUp = (event: KeyboardEvent) => {
      if (!down || down.key !== event.key || isEditing(event.target)) {
        reset();
        return;
      }
      const now = performance.now();
      const press = down;
      down = null;
      if (now - press.at > 260) {
        last = null;
        return;
      }
      if (last?.key === event.key && now - last.at <= 360) {
        last = null;
        toggleRef.current();
      } else last = { key: event.key, at: now };
    };
    const blur = (event: FocusEvent) => {
      if (event.target === window) reset();
    };
    window.addEventListener("keydown", keyDown, true);
    window.addEventListener("keyup", keyUp, true);
    window.addEventListener("pointerdown", reset, true);
    window.addEventListener("blur", blur, true);
    return () => {
      window.removeEventListener("keydown", keyDown, true);
      window.removeEventListener("keyup", keyUp, true);
      window.removeEventListener("pointerdown", reset, true);
      window.removeEventListener("blur", blur, true);
    };
  }, [active]);
}
