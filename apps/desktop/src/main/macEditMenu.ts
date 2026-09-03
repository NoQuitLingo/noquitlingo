import type { MenuItemConstructorOptions } from "electron";

export type MacEditMenu = MenuItemConstructorOptions & {
  role: "editMenu";
};

/** Electron supplies the platform-localized Edit menu and standard actions. */
export function createMacEditMenu(): MacEditMenu {
  return { role: "editMenu" };
}
