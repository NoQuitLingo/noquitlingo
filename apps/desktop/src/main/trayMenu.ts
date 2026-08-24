import type { MenuItemConstructorOptions } from "electron";
import type { DesktopTaskSummary } from "../shared/ipc";

export const TRAY_CONTEXT_INSPECTOR_MENU_ID = "tray-context-inspector";

export interface TrayContextInspectorControls {
  isAvailable: () => boolean;
  isEnabled: () => boolean;
  isLocked: () => boolean;
  setEnabled: (enabled: boolean) => Promise<void>;
  show: () => Promise<boolean>;
}

interface BuildTrayMenuTemplateOptions {
  summary: DesktopTaskSummary;
  contextInspector?: TrayContextInspectorControls;
  showMainWindow: () => void;
  openTaskCenter: () => void;
  retryLoad: () => void;
  quitApp: () => void;
}

export function buildTrayMenuTemplate({
  summary,
  contextInspector,
  showMainWindow,
  openTaskCenter,
  retryLoad,
  quitApp,
}: BuildTrayMenuTemplateOptions): MenuItemConstructorOptions[] {
  const inspectorAvailable = contextInspector?.isAvailable() === true;
  const inspectorEnabled = contextInspector?.isEnabled() === true;
  const inspectorLocked = contextInspector?.isLocked() === true;

  const inspectorItems: MenuItemConstructorOptions[] = [];
  if (inspectorAvailable && contextInspector) {
    const label = inspectorLocked
      ? inspectorEnabled
        ? "Show Context Inspector"
        : "Context Inspector Disabled"
      : inspectorEnabled
        ? "Close Context Inspector"
        : "Open Context Inspector";

    inspectorItems.push(
      { type: "separator" },
      {
        id: TRAY_CONTEXT_INSPECTOR_MENU_ID,
        label,
        enabled: !inspectorLocked || inspectorEnabled,
        click: () => {
          if (inspectorLocked) {
            if (inspectorEnabled) void contextInspector.show();
            return;
          }
          if (inspectorEnabled) {
            void contextInspector.setEnabled(false);
          } else {
            void contextInspector.show();
          }
        },
      },
    );
  }

  return [
    {
      label: `Tasks: ${summary.running} running, ${summary.failed} failed`,
      enabled: false,
    },
    { type: "separator" },
    {
      label: "Show App",
      click: showMainWindow,
    },
    {
      label: "Open Task Center",
      click: openTaskCenter,
    },
    ...inspectorItems,
    { type: "separator" },
    {
      label: "Retry Load",
      click: retryLoad,
    },
    {
      label: "Quit",
      click: quitApp,
    },
  ];
}
