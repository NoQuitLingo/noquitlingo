import assert from "node:assert/strict";

import { createMacEditMenu } from "../src/main/macEditMenu.ts";

const menu = createMacEditMenu();
assert.equal(menu.label, "Edit");
assert.deepEqual(
  menu.submenu.map((item) => item.role ?? item.type),
  [
    "undo",
    "redo",
    "separator",
    "cut",
    "copy",
    "paste",
    "pasteAndMatchStyle",
    "delete",
    "selectAll",
  ],
);

process.stdout.write("Application menu test passed.\n");
