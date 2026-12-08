import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import {
  libraryCoverPillButtonClass,
  libraryCoverPillClass,
} from "./libraryHubStyles";

export interface LibraryCoverMenuAction {
  id: string;
  label: string;
  tooltip?: string;
  icon: ReactNode;
  destructive?: boolean;
  pressed?: boolean;
  busy?: boolean;
  keepOpen?: boolean;
  onSelect: () => void;
}

/** Render over the cover as a sibling of its open/play button. */
export function LibraryCoverMenu({
  label,
  actions,
  className = "",
  control,
}: {
  label: string;
  actions: readonly LibraryCoverMenuAction[];
  className?: string;
  control?: { expanded: boolean; setExpanded: (expanded: boolean) => void };
}) {
  const [localExpanded, setLocalExpanded] = useState(false);
  const expanded = control?.expanded ?? localExpanded;
  const setExpanded = control?.setExpanded ?? setLocalExpanded;
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const actionsId = useId();

  useEffect(() => {
    if (!expanded) return;
    const dismissOutside = (event: MouseEvent) => {
      if (
        event.target instanceof Node &&
        !menuRef.current?.contains(event.target)
      ) {
        setExpanded(false);
      }
    };
    document.addEventListener("click", dismissOutside, true);
    return () => document.removeEventListener("click", dismissOutside, true);
  }, [expanded, setExpanded]);

  const closeAndFocusTrigger = () => {
    setExpanded(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  return (
    <div
      ref={menuRef}
      className={`${libraryCoverPillClass} flex flex-col ${className}`}
      onBlur={(event) => {
        if (
          expanded &&
          event.relatedTarget &&
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          setExpanded(false);
        }
      }}
      onKeyDown={(event) => {
        if (!expanded || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        closeAndFocusTrigger();
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-expanded={expanded}
        aria-controls={expanded ? actionsId : undefined}
        title={label}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          setExpanded(!expanded);
        }}
        className={libraryCoverPillButtonClass}
      >
        <MoreHorizontal className="size-4" aria-hidden="true" />
      </button>
      {expanded ? (
        <div id={actionsId} className="flex flex-col">
          {actions.map((action) => (
            <button
              key={action.id}
              type="button"
              data-cover-menu-action={action.id}
              aria-label={action.label}
              aria-pressed={action.pressed}
              aria-busy={action.busy || undefined}
              disabled={action.busy}
              title={action.tooltip ?? action.label}
              className={`${libraryCoverPillButtonClass}${action.destructive || action.pressed ? " text-status-error-fg" : ""}`}
              onClick={() => {
                if (!action.keepOpen) closeAndFocusTrigger();
                action.onSelect();
              }}
            >
              {action.icon}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
