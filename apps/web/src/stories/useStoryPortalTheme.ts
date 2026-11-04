import { useLayoutEffect } from "react";
import { applyWebTheme, useWebTheme } from "../theme";

// Dialog portals mount outside the story's theme scope. Keep the iframe body in
// that scope too, and restore it when the story unmounts. Portal stories use
// non-inline docs previews so different themes do not share one document.
export function useStoryPortalTheme() {
  const { themeId } = useWebTheme();
  useLayoutEffect(() => {
    const target = document.body;
    const previousTheme = target.getAttribute("data-theme");
    const previousScheme = target.style.colorScheme;
    applyWebTheme(target, themeId);
    return () => {
      if (previousTheme === null) target.removeAttribute("data-theme");
      else target.setAttribute("data-theme", previousTheme);
      target.style.colorScheme = previousScheme;
    };
  }, [themeId]);
}
