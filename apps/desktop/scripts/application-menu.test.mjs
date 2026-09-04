import assert from "node:assert/strict";

import { createMacEditMenu } from "../src/main/macEditMenu.ts";
import {
  buildTrayMenuTemplate,
  TRAY_CONTEXT_INSPECTOR_MENU_ID,
} from "../src/main/trayMenu.ts";

const menu = createMacEditMenu();
assert.equal(menu.role, "editMenu");
assert.equal(menu.label, undefined);

const translations = {
  "desktop:tray.inspector.show": "Show Context Inspector",
  "desktop:tray.inspector.disabled": "Context Inspector disabled",
  "desktop:tray.inspector.close": "Close Context Inspector",
  "desktop:tray.inspector.open": "Open Context Inspector",
  "desktop:tray.showApp": "Show app",
  "desktop:tray.openTaskCenter": "Open task center",
  "desktop:tray.retryLoad": "Retry load",
  "desktop:tray.quit": "Quit",
};
const translate = (id, values = {}) =>
  id === "desktop:tray.summary"
    ? `Tasks: ${values.running} running, ${values.failed} failed`
    : translations[id];

let inspectorEnabled = false;
let inspectorLocked = false;
let inspectorAvailable = true;
let showInspectorCalls = 0;
const enabledValues = [];
const contextInspector = {
  isAvailable: () => inspectorAvailable,
  isEnabled: () => inspectorEnabled,
  isLocked: () => inspectorLocked,
  setEnabled: async (enabled) => {
    inspectorEnabled = enabled;
    enabledValues.push(enabled);
  },
  show: async () => {
    showInspectorCalls += 1;
    inspectorEnabled = true;
    return true;
  },
};
const buildTrayMenu = () =>
  buildTrayMenuTemplate({
    summary: { running: 2, failed: 1 },
    translate,
    contextInspector,
    showMainWindow: () => {},
    openTaskCenter: () => {},
    retryLoad: () => {},
    quitApp: () => {},
  });

let trayMenu = buildTrayMenu();
assert.deepEqual(
  trayMenu.map((item) => item.label ?? item.type),
  [
    "Tasks: 2 running, 1 failed",
    "separator",
    "Show app",
    "Open task center",
    "separator",
    "Open Context Inspector",
    "separator",
    "Retry load",
    "Quit",
  ],
);

let inspectorItem = trayMenu.find(
  (item) => item.id === TRAY_CONTEXT_INSPECTOR_MENU_ID,
);
assert(inspectorItem);
assert.equal(inspectorItem.label, "Open Context Inspector");
assert.equal(inspectorItem.enabled, true);

inspectorItem.click();
await Promise.resolve();
assert.equal(showInspectorCalls, 1);
assert.equal(inspectorEnabled, true);

trayMenu = buildTrayMenu();
inspectorItem = trayMenu.find(
  (item) => item.id === TRAY_CONTEXT_INSPECTOR_MENU_ID,
);
assert.equal(inspectorItem?.label, "Close Context Inspector");
inspectorItem?.click();
await Promise.resolve();
assert.deepEqual(enabledValues, [false]);
assert.equal(inspectorEnabled, false);

inspectorEnabled = true;
inspectorLocked = true;
trayMenu = buildTrayMenu();
inspectorItem = trayMenu.find(
  (item) => item.id === TRAY_CONTEXT_INSPECTOR_MENU_ID,
);
assert.equal(inspectorItem?.label, "Show Context Inspector");
assert.equal(inspectorItem?.enabled, true);
inspectorItem?.click();
await Promise.resolve();
assert.equal(showInspectorCalls, 2);

inspectorEnabled = false;
trayMenu = buildTrayMenu();
inspectorItem = trayMenu.find(
  (item) => item.id === TRAY_CONTEXT_INSPECTOR_MENU_ID,
);
assert.equal(inspectorItem?.label, "Context Inspector disabled");
assert.equal(inspectorItem?.enabled, false);

inspectorAvailable = false;
trayMenu = buildTrayMenu();
assert.equal(
  trayMenu.some((item) => item.id === TRAY_CONTEXT_INSPECTOR_MENU_ID),
  false,
);

process.stdout.write("Application menu test passed.\n");
