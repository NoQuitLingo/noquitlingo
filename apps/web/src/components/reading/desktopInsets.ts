export const READING_LOOKUP_DESKTOP_PANEL_TOP_CLASS =
  "top-[calc(var(--lumoralingo-titlebar-height,0px)+0.75rem)]";

export function getDesktopLookupTriggerStyle(): { top: string } {
  return {
    top: "calc(50% + (var(--lumoralingo-titlebar-height, 0px) / 2))",
  };
}
