export const defaultThemeId = "light";

export const themes = Object.freeze([
  Object.freeze({ id: "light", colorScheme: "light" }),
  Object.freeze({ id: "dark", colorScheme: "dark" }),
]);

export const themeIds = Object.freeze(themes.map((theme) => theme.id));
