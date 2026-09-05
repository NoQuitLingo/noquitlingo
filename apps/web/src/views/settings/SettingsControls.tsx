import type { ComponentType, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown } from "lucide-react";

interface SettingsSectionProps {
  title: string;
  icon: ComponentType<{ className?: string }>;
  children: ReactNode;
}

export const SettingsSection = ({
  title,
  icon: Icon,
  children,
}: SettingsSectionProps) => (
  <section className="py-2 sm:py-3">
    <h2 className="mb-5 sm:mb-8 flex items-center gap-2.5 sm:gap-3 text-lg sm:text-xl font-serif font-bold text-text-primary">
      <div className="p-1.5 sm:p-2 rounded-lg bg-action-primary-bg/10 border border-action-primary-bg/20 text-action-primary-bg">
        <Icon className="w-4 h-4 sm:w-5 sm:h-5" />
      </div>
      {title}
    </h2>

    <div className="space-y-5 sm:space-y-6">{children}</div>
  </section>
);

interface SettingsRowProps {
  title: string;
  description: string;
  children: ReactNode;
  layout?: "stacked" | "inline";
  contentMode?: "split" | "full";
}

export const SettingsRow = ({
  title,
  description,
  children,
  layout = "stacked",
  contentMode = "split",
}: SettingsRowProps) => (
  <div className="pt-4 first:pt-0">
    {layout === "inline" ? (
      <>
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-base font-medium tracking-wide text-text-primary">
            {title}
          </h3>
          <div className="shrink-0">{children}</div>
        </div>
        <p className="mt-1.5 text-sm font-light leading-relaxed text-text-muted break-words">
          {description}
        </p>
      </>
    ) : contentMode === "full" ? (
      <>
        <h3 className="text-base font-medium tracking-wide text-text-primary">
          {title}
        </h3>
        <p className="mt-1.5 text-sm font-light leading-relaxed text-text-muted break-words">
          {description}
        </p>
        <div className="mt-4 w-full">{children}</div>
      </>
    ) : (
      <div className="flex flex-col md:flex-row md:items-start justify-between gap-3 md:gap-6">
        <div className="flex-1">
          <h3 className="text-base font-medium tracking-wide text-text-primary">
            {title}
          </h3>
          <p className="mt-1.5 max-w-lg text-sm font-light leading-relaxed text-text-muted break-words">
            {description}
          </p>
        </div>
        <div className="w-full md:w-auto md:min-w-[220px] shrink-0 flex items-stretch md:justify-end">
          {children}
        </div>
      </div>
    )}
  </div>
);

interface ToggleProps {
  value: boolean;
  onChange: (next: boolean) => void;
  ariaLabel?: string;
}

export const Toggle = ({ value, onChange, ariaLabel }: ToggleProps) => (
  <button
    type="button"
    aria-label={ariaLabel}
    onClick={() => onChange(!value)}
    aria-pressed={value}
    className={`relative inline-flex h-8 w-14 items-center rounded-full transition-all duration-300 focus:outline-none focus:ring-2 focus:ring-action-primary-bg/50 focus:ring-offset-2 focus:ring-offset-surface-canvas ${
      value
        ? "bg-action-primary-bg shadow-[0_0_15px_rgba(var(--color-action-primary-bg-rgb),0.4)]"
        : "bg-surface-card border border-border"
    }`}
  >
    <span
      className={`${
        value
          ? "bg-text-inverse ltr:translate-x-7 rtl:-translate-x-7"
          : "bg-surface-raised ltr:translate-x-1 rtl:-translate-x-1"
      } inline-block h-6 w-6 transform rounded-full transition-transform duration-300`}
    />
  </button>
);

interface SelectProps {
  options: Array<number | string>;
  value: number | string;
  onChange: (value: number | string) => void;
  mode?: "segmented" | "dropdown";
  getOptionLabel?: (value: number | string) => string;
}

export const Select = ({
  options,
  value,
  onChange,
  mode = "segmented",
  getOptionLabel,
}: SelectProps) => {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuPosition, setMenuPosition] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);
  const renderLabel =
    getOptionLabel ||
    ((opt: number | string) =>
      typeof opt === "number" ? `${opt}x` : String(opt));

  useEffect(() => {
    if (mode !== "dropdown" || !open) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const targetNode = event.target as Node;
      const isInsideTrigger = triggerRef.current?.contains(targetNode);
      const isInsideMenu = menuRef.current?.contains(targetNode);
      if (!isInsideTrigger && !isInsideMenu) {
        setOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [mode, open]);

  useEffect(() => {
    if (mode === "dropdown") {
      return;
    }
    setOpen(false);
    setMenuPosition(null);
  }, [mode]);

  useEffect(() => {
    if (mode !== "dropdown" || !open) {
      return;
    }

    const updateMenuPosition = (measuredMenuHeight?: number) => {
      const triggerRect = triggerRef.current?.getBoundingClientRect();
      if (!triggerRect) {
        return;
      }

      const viewportPadding = 8;
      const menuGap = 4;
      const preferredWidth = Math.max(triggerRect.width, 200);
      const width = Math.min(
        preferredWidth,
        window.innerWidth - viewportPadding * 2,
      );
      const preferredLeft =
        document.documentElement.dir === "rtl"
          ? triggerRect.right - width
          : triggerRect.left;
      const left = Math.min(
        Math.max(viewportPadding, preferredLeft),
        window.innerWidth - width - viewportPadding,
      );

      const spaceBelow =
        window.innerHeight - triggerRect.bottom - viewportPadding;
      const spaceAbove = triggerRect.top - viewportPadding;
      const placeAbove = spaceBelow < 220 && spaceAbove > spaceBelow;
      const availableHeight = Math.max(
        120,
        placeAbove ? spaceAbove - menuGap : spaceBelow - menuGap,
      );
      const estimatedMenuHeight = Math.min(
        availableHeight,
        measuredMenuHeight || options.length * 40 + 8,
      );
      const top = placeAbove
        ? Math.max(
            viewportPadding,
            triggerRect.top - estimatedMenuHeight - menuGap,
          )
        : triggerRect.bottom + menuGap;

      setMenuPosition({ top, left, width, maxHeight: availableHeight });
    };

    updateMenuPosition();
    const syncMeasuredPosition = () => {
      updateMenuPosition(menuRef.current?.getBoundingClientRect().height);
    };
    const frameId = window.requestAnimationFrame(syncMeasuredPosition);
    window.addEventListener("resize", syncMeasuredPosition);
    window.addEventListener("scroll", syncMeasuredPosition, true);
    return () => {
      window.cancelAnimationFrame(frameId);
      window.removeEventListener("resize", syncMeasuredPosition);
      window.removeEventListener("scroll", syncMeasuredPosition, true);
    };
  }, [mode, open, options.length]);

  if (mode === "dropdown") {
    const selectedLabel = renderLabel(value);

    return (
      <div className="relative w-full md:w-[240px]">
        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
          className="h-10 sm:h-11 w-full rounded-lg border border-border bg-surface-raised px-3 pe-9 text-start text-sm text-text-primary transition-colors hover:bg-surface-card focus:outline-none focus:border-action-primary-bg/60 focus:ring-2 focus:ring-action-primary-bg/20"
        >
          <span className="flex h-full items-center">
            <span className="truncate pe-2">{selectedLabel}</span>
          </span>
          <ChevronDown
            className={`pointer-events-none absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted transition-transform duration-200 ${open ? "rotate-180" : ""}`}
          />
        </button>

        {open && menuPosition
          ? createPortal(
              <div
                ref={menuRef}
                className="fixed z-[80] rounded-lg border border-border bg-surface-card shadow-card"
                style={{
                  top: menuPosition.top,
                  left: menuPosition.left,
                  width: menuPosition.width,
                }}
              >
                <div
                  className="overflow-y-auto p-1"
                  style={{ maxHeight: menuPosition.maxHeight }}
                >
                  {options.map((opt) => {
                    const isSelected = value === opt;
                    return (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => {
                          onChange(opt);
                          setOpen(false);
                        }}
                        className={`flex w-full items-center rounded-md px-3 py-2 text-start text-sm transition-colors ${
                          isSelected
                            ? "bg-action-primary-bg/10 text-text-primary"
                            : "text-text-primary hover:bg-surface-raised"
                        }`}
                      >
                        <span className="truncate">{renderLabel(opt)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>,
              document.body,
            )
          : null}
      </div>
    );
  }

  return (
    <div
      className={`grid w-full gap-2 bg-surface-raised rounded-xl p-1.5 border border-border sm:w-auto sm:flex sm:flex-wrap sm:items-center ${
        options.length <= 2 ? "grid-cols-2" : "grid-cols-3"
      }`}
    >
      {options.map((opt) => (
        <button
          type="button"
          key={opt}
          onClick={() => onChange(opt)}
          className={`w-full sm:w-auto px-3 sm:px-4 py-2 text-xs font-mono font-bold uppercase tracking-wider rounded-lg transition-colors active:scale-95 ${
            value === opt
              ? "bg-action-primary-bg text-text-inverse shadow-accent"
              : "text-text-muted hover:bg-surface-canvas hover:text-text-primary"
          }`}
        >
          {renderLabel(opt)}
        </button>
      ))}
    </div>
  );
};
