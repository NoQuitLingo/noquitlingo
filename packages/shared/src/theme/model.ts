export const THEME_IDS = ["light", "dark"] as const;
export const THEME_PREFERENCES = ["system", ...THEME_IDS] as const;

export type ThemeId = (typeof THEME_IDS)[number];
export type ThemePreference = (typeof THEME_PREFERENCES)[number];
export type ResolvedTheme = ThemeId;
export type ThemeColorScheme = "light" | "dark";

export interface ThemeDescriptor {
  id: ThemeId;
  colorScheme: ThemeColorScheme;
}

export const DEFAULT_THEME_ID: ThemeId = "light";
export const DEFAULT_THEME_PREFERENCE: ThemePreference = "system";

export const THEME_DESCRIPTORS: Readonly<Record<ThemeId, ThemeDescriptor>> = {
  light: { id: "light", colorScheme: "light" },
  dark: { id: "dark", colorScheme: "dark" },
};

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && THEME_IDS.includes(value as ThemeId);
}

export function isThemePreference(value: unknown): value is ThemePreference {
  return (
    typeof value === "string" &&
    THEME_PREFERENCES.includes(value as ThemePreference)
  );
}

export function normalizeThemePreference(
  preference: unknown,
  fallback: ThemePreference = DEFAULT_THEME_PREFERENCE,
): ThemePreference {
  return isThemePreference(preference) ? preference : fallback;
}

export function resolveThemeId(
  preference: unknown,
  fallback: ThemeId = DEFAULT_THEME_ID,
): ResolvedTheme {
  return isThemeId(preference) ? preference : fallback;
}

export function resolveThemePreference(
  preference: unknown,
  systemColorScheme: unknown,
  fallback: ThemeId = DEFAULT_THEME_ID,
): ResolvedTheme {
  const normalizedPreference = normalizeThemePreference(preference);
  return normalizedPreference === "system"
    ? resolveThemeId(systemColorScheme, fallback)
    : normalizedPreference;
}

export function getThemeDescriptor(theme: ThemeId): ThemeDescriptor {
  return THEME_DESCRIPTORS[theme];
}
