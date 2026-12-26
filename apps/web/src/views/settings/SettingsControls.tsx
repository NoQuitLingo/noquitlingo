import type { ComponentType, ReactNode } from "react";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown } from "lucide-react";

interface SettingsSectionProps {
  title: string;
  icon: ComponentType<{ className?: string }>;
  children: ReactNode;
  navigationId?: string;
  showHeading?: boolean;
  compact?: boolean;
}

const CompactSettings = createContext(false);

export const SettingsSection = ({
  title,
  icon: Icon,
  children,
  navigationId,
  showHeading = true,
  compact = false,
}: SettingsSectionProps) => (
  <section className="py-2 sm:py-3" data-settings-section={navigationId}>
    {showHeading && (
      <h2
        className={`${compact ? "mb-6" : "mb-5 sm:mb-8"} flex items-center gap-2.5 sm:gap-3 text-lg sm:text-xl font-serif font-bold text-text-primary`}
      >
        <Icon className="h-4 w-4 shrink-0 text-action-primary-bg sm:h-5 sm:w-5" />
        {title}
      </h2>
    )}

    <CompactSettings.Provider value={compact}>
      <div
        className={compact ? "flex flex-col gap-5" : "space-y-5 sm:space-y-6"}
      >
        {children}
      </div>
    </CompactSettings.Provider>
  </section>
);

interface SettingsRowProps {
  title: ReactNode;
  description?: string;
  children: ReactNode;
  layout?: "stacked" | "inline";
  contentMode?: "split" | "full";
  subordinate?: boolean;
}

export const SettingsRow = ({
  title,
  description,
  children,
  layout = "stacked",
  contentMode = "split",
  subordinate = false,
}: SettingsRowProps) => {
  const compact = useContext(CompactSettings);
  const heading = (
    <h3
      className={
        subordinate
          ? "text-sm font-medium text-text-secondary"
          : compact
            ? "text-base font-medium text-text-primary"
            : "text-base font-medium tracking-wide text-text-primary"
      }
    >
      {title}
    </h3>
  );
  const hint = description && (
    <p
      className={
        compact
          ? "mt-1 text-sm leading-relaxed text-text-muted [overflow-wrap:anywhere]"
          : "mt-1.5 text-sm font-light leading-relaxed text-text-muted break-words"
      }
    >
      {description}
    </p>
  );
  return (
    <div
      data-settings-row=""
      className={
        subordinate
          ? "-mt-2.5 ms-1 border-s-2 border-border-subtle ps-5"
          : compact && contentMode !== "full"
            ? undefined
            : "pt-4 first:pt-0"
      }
    >
      {layout === "inline" ? (
        <>
          <div
            className={`flex justify-between gap-3 ${compact ? "min-h-11 items-center" : "items-start"}`}
          >
            {heading}
            <div className="shrink-0">{children}</div>
          </div>
          {hint}
        </>
      ) : contentMode === "full" ? (
        <>
          {heading}
          {hint}
          <div className="mt-4 w-full">{children}</div>
        </>
      ) : (
        <div
          className={`flex flex-col justify-between gap-3 md:flex-row md:gap-6 ${compact ? "md:min-h-11 md:items-center" : "md:items-start"}`}
        >
          <div className="min-w-0 flex-1">
            {heading}
            {hint && <div className="max-w-lg">{hint}</div>}
          </div>
          <div
            className={`flex w-full items-stretch md:w-auto md:min-w-[220px] md:justify-end ${compact ? "md:max-w-[60%]" : "shrink-0"}`}
          >
            {children}
          </div>
        </div>
      )}
    </div>
  );
};

interface ToggleProps {
  value: boolean;
  onChange: (next: boolean) => void;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  disabled?: boolean;
  dimWhenDisabled?: boolean;
}

export const Toggle = ({
  value,
  onChange,
  ariaLabel,
  ariaDescribedBy,
  disabled = false,
  dimWhenDisabled = true,
}: ToggleProps) => (
  <button
    type="button"
    aria-label={ariaLabel}
    aria-describedby={ariaDescribedBy}
    disabled={disabled}
    onClick={() => onChange(!value)}
    aria-pressed={value}
    className={`relative inline-flex h-8 w-14 items-center rounded-full transition-colors duration-150 disabled:cursor-not-allowed${dimWhenDisabled ? " disabled:opacity-50" : ""} focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50 ${
      value
        ? "bg-action-primary-bg hover:bg-action-primary-bgHover active:bg-action-primary-bgPressed"
        : "bg-action-secondary-bg border border-border hover:bg-action-secondary-bgHover active:bg-action-secondary-bgPressed"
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
  wrapLabels?: boolean;
  getOptionLabel?: (value: number | string) => string;
}

export const Select = ({
  options,
  value,
  onChange,
  mode = "segmented",
  wrapLabels = false,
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
    const labelStyle = wrapLabels ? "min-w-0 break-words" : "truncate";

    return (
      <div className="relative w-full max-w-full md:w-[240px]">
        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
          className={`${wrapLabels ? "min-h-10 py-2 sm:min-h-11" : "h-10 sm:h-11"} w-full rounded-lg border border-border bg-surface-card px-3 pe-9 text-start text-sm text-text-primary transition-colors hover:bg-surface-raisedHover active:bg-action-secondary-bgHover focus-visible:outline-none focus-visible:border-border-focus focus-visible:ring-[3px] focus-visible:ring-focus-ring/50`}
        >
          <span className="flex h-full items-center">
            <span className={`${labelStyle} pe-2`}>{selectedLabel}</span>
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
                        className={`flex w-full items-center rounded-md px-3 py-2 text-start text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring/50 ${
                          isSelected
                            ? "bg-action-primary-bg/10 text-text-primary hover:bg-action-primary-bg/15"
                            : "text-text-primary hover:bg-surface-raisedHover"
                        }`}
                      >
                        <span className={labelStyle}>{renderLabel(opt)}</span>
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
      className={`grid w-full gap-2 bg-surface-card rounded-xl p-1.5 border border-border sm:w-auto sm:max-w-full sm:flex ${
        options.length <= 2 ? "grid-cols-2" : "grid-cols-3"
      }`}
    >
      {options.map((opt) => (
        <button
          type="button"
          key={opt}
          aria-pressed={value === opt}
          onClick={() => onChange(opt)}
          className={`min-w-0 w-full sm:w-auto [overflow-wrap:anywhere] px-2 lg:px-4 py-2 text-xs font-medium rounded-md transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50 ${
            value === opt
              ? "bg-action-primary-bg text-action-primary-fg hover:bg-action-primary-bgHover active:bg-action-primary-bgPressed"
              : "text-text-muted hover:bg-surface-raisedHover hover:text-text-primary active:bg-action-secondary-bgHover"
          }`}
        >
          {renderLabel(opt)}
        </button>
      ))}
    </div>
  );
};
