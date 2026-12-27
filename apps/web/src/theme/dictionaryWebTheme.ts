import type { ResolvedDictionaryTheme } from "@noquitlingo/shared/local-dictionaries/presentation";
import type { WebTheme } from "./webTheme";

/** Resolve the Web CSS contract, rather than importing the RN/TS token value table.
 * A hidden app-owned probe also handles a theme transition before the root's
 * attribute effect has committed. This runs in a layout effect, never render.
 */
export function resolveDictionaryWebTheme(
  theme: WebTheme,
): ResolvedDictionaryTheme {
  const probe = document.createElement("span");
  probe.dataset.theme = theme.themeId;
  probe.style.display = "none";
  document.body.append(probe);
  try {
    const style = getComputedStyle(probe);
    const value = (name: string) => {
      const resolved = style.getPropertyValue(name).trim();
      if (!resolved) throw new Error(`dictionary-theme-unavailable:${name}`);
      return resolved;
    };
    return {
      background: value("--color-surface-canvas"),
      foreground: value("--color-text-primary"),
      link: value("--color-action-primary-bg"),
      border: value("--color-border-default"),
      fontFamily: value("--font-family-sans"),
      fontSize: 16,
      lineHeight: 1.6,
      colorScheme: theme.colorScheme,
    };
  } finally {
    probe.remove();
  }
}
