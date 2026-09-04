import {
  DEFAULT_THEME_ID,
  THEME_IDS,
  getThemeDescriptor,
  type ThemeColorScheme,
  type ThemeId,
} from "@lumoralingo/shared/theme";

export interface WebTheme {
  themeId: ThemeId;
  colorScheme: ThemeColorScheme;
}

export const webThemesById = Object.fromEntries(
  THEME_IDS.map((themeId) => {
    const descriptor = getThemeDescriptor(themeId);
    return [themeId, { themeId, colorScheme: descriptor.colorScheme }];
  }),
) as Readonly<Record<ThemeId, WebTheme>>;

export const defaultWebTheme = webThemesById[DEFAULT_THEME_ID];

export function applyWebTheme(element: HTMLElement, theme: ThemeId): void {
  const { colorScheme } = webThemesById[theme];
  element.dataset.theme = theme;
  element.style.colorScheme = colorScheme;
}
