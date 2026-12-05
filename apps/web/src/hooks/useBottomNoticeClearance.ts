import { useCallback } from "react";

// The fixed upload stack and the active reader controls each own one slot.
// Measure their height instead of assuming a line count or a font size.
export function useBottomNoticeClearance(
  property: "--app-upload-notice-clearance" | "--app-reader-notice-clearance",
  bottomInset = "0px",
) {
  return useCallback(
    (element: HTMLElement | null) => {
      if (!element) return;
      const root = document.documentElement;
      const update = () => {
        root.style.setProperty(
          property,
          `calc(${element.offsetHeight}px + ${bottomInset})`,
        );
      };
      update();
      const observer =
        typeof ResizeObserver === "undefined"
          ? null
          : new ResizeObserver(update);
      observer?.observe(element, { box: "border-box" });
      return () => {
        observer?.disconnect();
        root.style.removeProperty(property);
      };
    },
    [bottomInset, property],
  );
}
