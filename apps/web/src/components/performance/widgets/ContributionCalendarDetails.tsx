import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  autoUpdate,
  flip,
  offset,
  shift,
  useFloating,
} from "@floating-ui/react-dom";
import { useI18n } from "@noquitlingo/i18n/react";
import type { ContributionActivity } from "./contributionGraph";

// Mounted only for the inspected day: no positioning controllers or detailed
// localized tooltip strings are created while mounting the 365-day calendar.
function DayTooltip({
  anchor,
  activity,
  id,
  onClose,
  onPointerEnter,
  onPointerLeave,
}: {
  anchor: SVGElement;
  activity: ContributionActivity;
  id: string;
  onClose: () => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}) {
  const { formatter, t, direction } = useI18n();
  const {
    refs: { setReference, setFloating, floating: floatingRef },
    floatingStyles,
    isPositioned,
  } = useFloating({
    open: true,
    placement: "top",
    middleware: [offset(8), flip(), shift({ padding: 12 })],
    whileElementsMounted: autoUpdate,
  });
  const text = useMemo(
    () =>
      t("learning:performance.heatmap.tooltip", {
        date: formatter.formatCalendarDate(activity.date),
        duration: formatter.formatDuration(activity.count * 60, {
          maxUnits: 2,
          unitDisplay: "narrow",
        }),
      }),
    [activity.date, activity.count, formatter, t],
  );

  useLayoutEffect(() => {
    setReference(anchor);
    anchor.setAttribute("aria-describedby", id);
    return () => anchor.removeAttribute("aria-describedby");
  }, [anchor, id, setReference]);

  useEffect(() => {
    const dismiss = (event: KeyboardEvent | PointerEvent) => {
      if (event instanceof KeyboardEvent) {
        if (event.key === "Escape") onClose();
      } else if (
        event.target instanceof Node &&
        !anchor.contains(event.target) &&
        !floatingRef.current?.contains(event.target)
      ) {
        onClose();
      }
    };
    document.addEventListener("keydown", dismiss);
    document.addEventListener("pointerdown", dismiss);
    return () => {
      document.removeEventListener("keydown", dismiss);
      document.removeEventListener("pointerdown", dismiss);
    };
  }, [anchor, onClose, floatingRef]);

  return createPortal(
    <div
      ref={setFloating}
      id={id}
      role="tooltip"
      dir={direction}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      className="z-[9999] max-w-[calc(100vw-24px)] rounded-lg border border-border-default bg-surface-card px-3 py-2 text-sm text-text-primary shadow-soft"
      style={{
        ...floatingStyles,
        visibility: isPositioned ? "visible" : "hidden",
      }}
    >
      {text}
    </div>,
    document.body,
  );
}

function setDayTabStop(container: Element, day: SVGElement) {
  for (const previous of container.querySelectorAll('rect[tabindex="0"]')) {
    if (previous !== day) previous.setAttribute("tabindex", "-1");
  }
  day.setAttribute("tabindex", "0");
}

export function ContributionCalendarDetails({
  activities,
  children,
}: {
  activities: ContributionActivity[];
  children: ReactNode;
}) {
  const [anchor, setAnchor] = useState<SVGElement | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const tabStopDate = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const container = containerRef.current;
    const date = tabStopDate.current;
    if (!container || !date) return;
    const day = container.querySelector<SVGElement>(
      `rect[data-date="${date}"]`,
    );
    if (day) setDayTabStop(container, day);
  }, [activities]);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const id = useId();
  const cancelClose = useCallback(() => clearTimeout(closeTimer.current), []);
  const close = useCallback(() => {
    cancelClose();
    setAnchor(null);
  }, [cancelClose]);
  useEffect(() => cancelClose, [cancelClose]);

  const dayFrom = (target: EventTarget | null) =>
    target instanceof SVGElement
      ? target.closest<SVGElement>("rect[data-date]")
      : null;
  const show = (day: SVGElement | null) => {
    if (!day) return;
    cancelClose();
    setAnchor(day);
  };
  const scheduleClose = () => {
    cancelClose();
    // Leave time to cross the gap into the hoverable tooltip. Focused days keep
    // their description until blur, Escape, or an outside press.
    closeTimer.current = setTimeout(() => {
      if (document.activeElement !== anchor) setAnchor(null);
    }, 100);
  };
  const activity = activities.find((day) => day.date === anchor?.dataset.date);

  return (
    <div
      ref={containerRef}
      // Boundary events also fire when a dismissed portal exposes a different
      // cell under a stationary pointer. Only real movement starts hover again.
      onPointerMove={(event) => {
        if (event.pointerType !== "touch") show(dayFrom(event.target));
      }}
      onPointerLeave={scheduleClose}
      onFocus={(event) => {
        const day = dayFrom(event.target);
        if (!day) return;
        tabStopDate.current = day.dataset.date;
        setDayTabStop(event.currentTarget, day);
        show(day);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) close();
      }}
      onClick={(event) => {
        const day = dayFrom(event.target);
        day?.focus({ preventScroll: true });
        show(day);
      }}
      onKeyDown={(event) => {
        const day = dayFrom(event.target);
        if (!day) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          show(day);
          return;
        }
        const days = Array.from(
          event.currentTarget.querySelectorAll<SVGElement>("rect[data-date]"),
        );
        const index = days.indexOf(day);
        const destinations: Record<string, number> = {
          ArrowUp: index - 1,
          ArrowDown: index + 1,
          ArrowLeft: index - 7,
          ArrowRight: index + 7,
          Home: 0,
          End: days.length - 1,
        };
        const next = destinations[event.key];
        if (next === undefined) return;
        event.preventDefault();
        const nextDay = days[Math.max(0, Math.min(days.length - 1, next))];
        nextDay?.focus({ preventScroll: true });
        nextDay?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      }}
    >
      {children}
      {anchor?.isConnected && activity ? (
        <DayTooltip
          anchor={anchor}
          activity={activity}
          id={id}
          onClose={close}
          onPointerEnter={cancelClose}
          onPointerLeave={scheduleClose}
        />
      ) : null}
    </div>
  );
}
