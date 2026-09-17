import { useI18n } from "@lumoralingo/i18n/react";
import { Maximize2, Minus, X } from "lucide-react";
import { getCustomDesktopWindowControls } from "./desktopTitlebar";

export function AppTitlebarBrand({
  ariaLabel,
  onClick,
}: {
  ariaLabel: string;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center"
      aria-label={ariaLabel}
    >
      <img
        src="/lumoralingo-icon-bubble.svg"
        alt=""
        aria-hidden="true"
        className="h-9 w-9 rounded-xl shadow-soft transition-transform duration-200 hover:scale-105"
      />
    </button>
  );
}

export function DesktopWindowControls({
  className = "inline-flex items-center gap-1 border-s border-border-default/70 ps-2",
}: {
  className?: string;
}) {
  const desktopShell = getCustomDesktopWindowControls();
  const { t } = useI18n();

  if (!desktopShell) {
    return null;
  }

  return (
    <div className={className}>
      <button
        type="button"
        aria-label={t("desktop:window.minimizeA11y")}
        title={t("desktop:window.minimize")}
        onClick={() => void desktopShell.minimizeWindow()}
        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary"
      >
        <Minus className="h-4 w-4" />
      </button>
      <button
        type="button"
        aria-label={t("desktop:window.maximizeA11y")}
        title={t("desktop:window.maximize")}
        onClick={() => void desktopShell.toggleMaximizeWindow()}
        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary"
      >
        <Maximize2 className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        aria-label={t("desktop:window.closeA11y")}
        title={t("desktop:window.close")}
        onClick={() => void desktopShell.closeWindow()}
        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-status-error-fg"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
