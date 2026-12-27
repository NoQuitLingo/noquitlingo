import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { useI18n } from "@noquitlingo/i18n/react";

const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ#"];
const wheelStep = 40;
const dragSlop = 4;
type Point = { clientX: number; clientY: number };
type Held = Point & { id: number; moved: boolean; last?: string };

function letterAt(rail: HTMLElement, { clientX, clientY }: Point) {
  const { top, bottom, left, right, height } = rail.getBoundingClientRect();
  if (
    !height ||
    clientX < left ||
    clientX >= right ||
    clientY < top ||
    clientY >= bottom
  ) {
    return undefined;
  }
  return letters[Math.floor(((clientY - top) / height) * letters.length)];
}

function crossedDragSlop(start: Point, end: Point) {
  return (
    Math.hypot(end.clientX - start.clientX, end.clientY - start.clientY) >=
    dragSlop
  );
}

export function ReviewSourceRail({
  selected,
  available,
  onSelect,
}: {
  selected?: string;
  available?: readonly string[];
  onSelect: (letter?: string) => void;
}) {
  const { t } = useI18n();
  const rail = useRef<HTMLDivElement>(null);
  const held = useRef<Held | null>(null);
  const suppressPointerClick = useRef(false);
  const wheelDelta = useRef(0);
  const [hovered, setHovered] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const choices = available
    ? letters.filter(
        (letter) => letter === selected || available.includes(letter),
      )
    : letters;
  const tabStop = [focused, selected, choices[0]].find(
    (letter) => letter && choices.includes(letter),
  );
  const emphasized = letters.indexOf(hovered ?? "");

  const handleWheel = useEffectEvent((event: WheelEvent) => {
    if (
      !rail.current ||
      held.current ||
      !choices.length ||
      event.ctrlKey ||
      event.metaKey ||
      !event.deltaY ||
      Math.abs(event.deltaX) > Math.abs(event.deltaY)
    )
      return;

    event.preventDefault();
    const direction = event.deltaY > 0 ? 1 : -1;
    const unit =
      event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? wheelStep : 1;
    if (Math.sign(wheelDelta.current) !== direction) wheelDelta.current = 0;
    wheelDelta.current += event.deltaY * unit;
    if (Math.abs(wheelDelta.current) < wheelStep) return;
    wheelDelta.current = 0;

    const current =
      selected && choices.includes(selected) ? selected : undefined;
    const ordered = direction === 1 ? choices : [...choices].reverse();
    const from = current
      ? letters.indexOf(current) + direction
      : letters.indexOf(letterAt(rail.current, event) ?? ordered[0]);
    const next =
      ordered.find(
        (letter) => direction * (letters.indexOf(letter) - from) >= 0,
      ) ?? (current ? undefined : ordered.at(-1));
    if (!next) return;
    setHovered(next);
    onSelect(next);
  });
  useEffect(() => {
    const node = rail.current;
    if (!node) return;
    // React's delegated wheel listener is passive. Only the rail owns this wheel.
    const listen = (event: WheelEvent) => handleWheel(event);
    node.addEventListener("wheel", listen, { passive: false });
    return () => node.removeEventListener("wheel", listen);
  }, []);

  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || held.current) return;
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>(
      "button[data-source-letter]",
    );
    if (!button) return;
    held.current = {
      id: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      moved: false,
      last: selected,
    };
    suppressPointerClick.current = false;
    wheelDelta.current = 0;
    button.setPointerCapture?.(event.pointerId);
  };
  const scrubTo = (drag: Held, letter?: string) => {
    if (!letter || letter === drag.last || !choices.includes(letter)) return;
    drag.last = letter;
    onSelect(letter);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const drag = held.current;
    if (drag ? drag.id !== event.pointerId : event.pointerType === "touch")
      return;
    const letter = letterAt(event.currentTarget, event);
    if (drag) {
      drag.moved ||= crossedDragSlop(drag, event);
      if (drag.moved) scrubTo(drag, letter);
    }
    setHovered(letter);
  };
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    const drag = held.current;
    if (!drag || drag.id !== event.pointerId) return;
    held.current = null;
    const slot = letterAt(event.currentTarget, event);
    setHovered(event.pointerType === "touch" ? undefined : slot);
    if (!drag.moved && !crossedDragSlop(drag, event)) return;
    suppressPointerClick.current = true;
    scrubTo(drag, slot);
  };
  const cancel = (event: PointerEvent<HTMLDivElement>) => {
    if (held.current?.id !== event.pointerId) return;
    held.current = null;
    suppressPointerClick.current = true;
    setHovered(undefined);
  };
  const moveFocus = (
    event: KeyboardEvent<HTMLButtonElement>,
    letter: string,
  ) => {
    const index = choices.indexOf(letter);
    const next =
      event.key === "ArrowDown"
        ? choices[index + 1]
        : event.key === "ArrowUp"
          ? choices[index - 1]
          : event.key === "Home"
            ? choices[0]
            : event.key === "End"
              ? choices.at(-1)
              : undefined;
    if (!next) return;
    event.preventDefault();
    setHovered(undefined);
    event.currentTarget.parentElement
      ?.querySelector<HTMLButtonElement>(`[data-source-letter="${next}"]`)
      ?.focus();
  };

  return (
    <div
      ref={rail}
      role="toolbar"
      aria-label={t("learning:reviewWorkspace.chooseSource")}
      aria-orientation="vertical"
      className="flex max-h-[34rem] w-9 shrink-0 touch-none select-none flex-col [container-type:size]"
      onPointerEnter={move}
      onPointerMove={move}
      onPointerLeave={() => {
        wheelDelta.current = 0;
        setHovered(undefined);
      }}
      onPointerDown={start}
      onPointerUp={finish}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
    >
      {letters.map((letter, index) => {
        const enabled = choices.includes(letter);
        const relative = index - emphasized;
        const distance = emphasized === -1 ? Infinity : Math.abs(relative);
        const scale = distance === 0 ? 1.5 : distance === 1 ? 1.18 : 1;
        // Move the glyphs, not the hit targets, so the bulge can't move the hovered slot.
        const shift =
          Math.sign(relative) * ([0, 0.6, 0.95, 0.4][distance] ?? 0);
        return (
          <button
            key={letter}
            type="button"
            data-source-letter={letter}
            tabIndex={letter === tabStop ? 0 : -1}
            aria-pressed={selected === letter}
            aria-disabled={!enabled || undefined}
            onFocus={() => setFocused(letter)}
            onBlur={() => setFocused(undefined)}
            onKeyDown={(event) => moveFocus(event, letter)}
            onClick={(event) => {
              if (
                !enabled ||
                (event.detail > 0 && suppressPointerClick.current)
              )
                return;
              wheelDelta.current = 0;
              onSelect(selected === letter ? undefined : letter);
            }}
            className={`flex min-h-0 flex-1 items-center justify-center rounded-sm text-[length:min(11px,2.5cqh)] font-semibold leading-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-border-focus ${selected === letter ? "text-text-primary" : enabled ? "text-text-secondary" : "cursor-default text-text-muted opacity-40"}`}
          >
            <span
              className="pointer-events-none motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out"
              style={{ transform: `translateY(${shift}cqh) scale(${scale})` }}
            >
              {letter}
            </span>
          </button>
        );
      })}
    </div>
  );
}
