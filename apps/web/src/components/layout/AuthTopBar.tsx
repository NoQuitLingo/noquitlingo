import { useI18n } from "@lumoralingo/i18n/react";
import { AppTitlebarBrand, DesktopWindowControls } from "./AppTitlebarChrome";
import {
  desktopDragRegionStyle,
  desktopNoDragRegionStyle,
  getDesktopWindowControls,
  isMacDesktopShell,
} from "./desktopTitlebar";

export function AuthTopBar() {
  const { t } = useI18n();
  if (!getDesktopWindowControls()) {
    return null;
  }

  const isMacDesktop = isMacDesktopShell();

  return (
    <nav
      data-lumoralingo-app-top-nav="true"
      className="fixed inset-x-0 top-0 z-50 border-b border-border-default/80 bg-surface-canvas/90 py-2.5 backdrop-blur-md"
      style={desktopDragRegionStyle}
    >
      <div className="relative flex min-h-10 w-full items-center px-5 lg:px-10">
        <div
          data-lumoralingo-top-nav-brand="true"
          className={`absolute top-1/2 inline-flex -translate-y-1/2 items-center ${
            isMacDesktop ? "right-3 lg:right-4" : "left-3 lg:left-4"
          }`}
          style={desktopNoDragRegionStyle}
        >
          <AppTitlebarBrand ariaLabel={t("common:appName")} />
        </div>

        {!isMacDesktop ? (
          <div
            className="absolute right-3 top-1/2 flex -translate-y-1/2 items-center lg:right-4"
            style={desktopNoDragRegionStyle}
          >
            <DesktopWindowControls className="inline-flex items-center gap-1" />
          </div>
        ) : null}
      </div>
    </nav>
  );
}
