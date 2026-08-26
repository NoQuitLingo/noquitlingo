import type { MenuItemConstructorOptions } from "electron";

export type MacEditMenu = MenuItemConstructorOptions & {
  label: "Edit";
  submenu: MenuItemConstructorOptions[];
};

export function createMacEditMenu(): MacEditMenu {
  return {
    label: "Edit",
    submenu: [
      { role: "undo" },
      { role: "redo" },
      { type: "separator" },
      { role: "cut" },
      { role: "copy" },
      { role: "paste" },
      { role: "pasteAndMatchStyle" },
      { role: "delete" },
      { role: "selectAll" },
    ],
  };
}
