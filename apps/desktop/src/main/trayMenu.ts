import type { MenuItemConstructorOptions } from "electron";
import type { MessageKey, MessageValues } from "@noquitlingo/i18n";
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
  starting: boolean;
  summary: DesktopTaskSummary;
  translate: (id: MessageKey, values?: MessageValues) => string;
  contextInspector?: TrayContextInspectorControls;
  showMainWindow: () => void;
  openTaskCenter: () => void;
  retryLoad: () => void;
  quitApp: () => void;
}

export function buildTrayMenuTemplate({
  starting,
  summary,
  translate,
  contextInspector,
  showMainWindow,
  openTaskCenter,
  retryLoad,
  quitApp,
}: BuildTrayMenuTemplateOptions): MenuItemConstructorOptions[] {
  const quit = { label: translate("desktop:tray.quit"), click: quitApp };
  if (starting) return [quit];

  const inspectorAvailable = contextInspector?.isAvailable() === true;
  const inspectorEnabled = contextInspector?.isEnabled() === true;
  const inspectorLocked = contextInspector?.isLocked() === true;

  const inspectorItems: MenuItemConstructorOptions[] = [];
  if (inspectorAvailable && contextInspector) {
    const label = inspectorLocked
      ? inspectorEnabled
        ? translate("desktop:tray.inspector.show")
        : translate("desktop:tray.inspector.disabled")
      : inspectorEnabled
        ? translate("desktop:tray.inspector.close")
        : translate("desktop:tray.inspector.open");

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
      label: translate("desktop:tray.summary", {
        running: summary.running,
        failed: summary.failed,
      }),
      enabled: false,
    },
    { type: "separator" },
    {
      label: translate("desktop:tray.showApp"),
      click: showMainWindow,
    },
    {
      label: translate("desktop:tray.openTaskCenter"),
      click: openTaskCenter,
    },
    ...inspectorItems,
    { type: "separator" },
    {
      label: translate("desktop:tray.retryLoad"),
      click: retryLoad,
    },
    quit,
  ];
}
