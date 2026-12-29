import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  LoaderCircle,
  Minus,
  MoreHorizontal,
  Plus,
  ScanLine,
} from "lucide-react";

const focusRingClass =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg focus-visible:ring-offset-2 focus-visible:ring-offset-surface-canvas";

const headerButtonClass = `inline-flex h-9 shrink-0 items-center justify-center rounded-lg border border-border bg-surface-card text-text-secondary transition-colors hover:bg-surface-raisedHover hover:text-text-primary ${focusRingClass}`;

export function IntensiveTranscriptButton({
  className = "",
  ...props
}: ComponentProps<"button">) {
  return (
    <button
      type="button"
      {...props}
      className={`${headerButtonClass} gap-1.5 px-3 text-[10px] font-semibold hover:border-action-primary-bg/45 ${className}`}
    />
  );
}

export function IntensiveSessionTools({
  menuOpen,
  onToggleMenu,
  onCloseMenu,
  children,
}: {
  menuOpen: boolean;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;

    const dismissOutside = (event: PointerEvent | FocusEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        menuContainerRef.current?.contains(target)
      ) {
        return;
      }
      onCloseMenu();
    };

    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onCloseMenu();
      triggerRef.current?.focus();
    };

    document.addEventListener("keydown", dismissOnEscape, true);
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside, true);
    return () => {
      document.removeEventListener("keydown", dismissOnEscape, true);
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside, true);
    };
  }, [menuOpen, onCloseMenu]);

  return (
    <div ref={menuContainerRef} className="relative flex shrink-0">
      <button
        ref={triggerRef}
        type="button"
        onClick={onToggleMenu}
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        aria-label={t("podcast:intensive.sessionTools")}
        title={t("podcast:intensive.sessionTools")}
        className={`${headerButtonClass} w-9`}
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>
      {menuOpen ? (
        <div
          role="menu"
          aria-label={t("podcast:intensive.sessionTools")}
          data-session-tools-panel="true"
          className="absolute end-0 top-full z-40 mt-2 max-h-[calc(100dvh-5.5rem)] w-[22rem] max-w-[calc(100vw-2.5rem)] overflow-y-auto rounded-xl border border-border bg-surface-card shadow-soft"
        >
          <div className="px-4 py-3">
            <p className="text-sm text-text-primary">
              {t("podcast:intensive.sessionTools")}
            </p>
          </div>

          {children}
        </div>
      ) : null}
    </div>
  );
}

export interface SubtitleTimingProps {
  subtitleOffsetLabel: string;
  onAdjustSubtitleOffset: (delta: number) => void;
  onResetSubtitleOffset: () => void;
  onAlignSubtitles?: () => void;
  alignmentBusy?: boolean;
}

export function SubtitleTimingControls({
  subtitleOffsetLabel,
  onAdjustSubtitleOffset,
  onResetSubtitleOffset,
  onAlignSubtitles,
  alignmentBusy = false,
  stepSeconds,
  showShortcuts = false,
}: SubtitleTimingProps & { stepSeconds: number; showShortcuts?: boolean }) {
  const { t } = useI18n();
  const shortcutTitle = (action: string, shortcut: string) =>
    showShortcuts
      ? t("player:hotkeys.shortcutHint", { action, shortcut })
      : action;

  return (
    <section
      data-session-tool-panel="timing"
      className="border-t border-border px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-text-primary">
          {t("podcast:intensive.subtitleTiming")}
        </p>
        <div className="inline-flex shrink-0 items-center overflow-hidden rounded-lg border border-border">
          <button
            type="button"
            aria-label={t("podcast:intensive.decreaseSubtitleOffset")}
            title={shortcutTitle(
              t("podcast:intensive.decreaseSubtitleOffset"),
              "[",
            )}
            onClick={() => onAdjustSubtitleOffset(-stepSeconds)}
            className={`inline-flex h-8 w-8 items-center justify-center border-e border-border text-text-secondary hover:text-text-primary ${focusRingClass}`}
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label={t("podcast:intensive.resetSubtitleOffset")}
            title={shortcutTitle(
              t("podcast:intensive.resetSubtitleOffset"),
              "\\",
            )}
            onClick={onResetSubtitleOffset}
            className={`h-8 w-16 font-mono text-[10px] tabular-nums text-text-primary ${focusRingClass}`}
          >
            {subtitleOffsetLabel}
          </button>
          <button
            type="button"
            aria-label={t("podcast:intensive.increaseSubtitleOffset")}
            title={shortcutTitle(
              t("podcast:intensive.increaseSubtitleOffset"),
              "]",
            )}
            onClick={() => onAdjustSubtitleOffset(stepSeconds)}
            className={`inline-flex h-8 w-8 items-center justify-center border-s border-border text-text-secondary hover:text-text-primary ${focusRingClass}`}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          {onAlignSubtitles ? (
            <button
              type="button"
              onClick={onAlignSubtitles}
              disabled={alignmentBusy}
              aria-busy={alignmentBusy}
              aria-label={t("player:alignment.action")}
              title={t(
                alignmentBusy
                  ? "player:alignment.busy"
                  : "player:alignment.action",
              )}
              className={`inline-flex h-8 w-8 items-center justify-center border-s border-border text-text-secondary hover:text-action-primary-bg disabled:opacity-60 ${focusRingClass}`}
            >
              {alignmentBusy ? (
                <LoaderCircle className="h-4 w-4 animate-spin" />
              ) : (
                <ScanLine className="h-4 w-4" />
              )}
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
