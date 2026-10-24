import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { SourceShelfItem } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { useBookFinale } from "./bookFinaleContext";
import { BookFinaleOverlay } from "./BookFinaleOverlay";
import "./readingFinale.css";

const FinaleContext = createContext<{
  close: () => void;
  ready: boolean;
} | null>(null);
export function ReadingFinaleFooter() {
  const finale = useContext(FinaleContext);
  const { t } = useI18n();
  if (!finale) return null;
  return (
    <button
      type="button"
      className="reader-finale-trigger"
      data-testid="reading-finale-trigger"
      onClick={finale.close}
      aria-label={t("reading:finale.close")}
    >
      <span className="reader-finale-pull" aria-hidden="true">
        <svg viewBox="0 0 46 46" className="reader-finale-pull-ring">
          <circle cx="23" cy="23" r="19" className="reader-finale-pull-track" />
          <circle
            cx="23"
            cy="23"
            r="19"
            pathLength="100"
            strokeDasharray="100"
            transform="rotate(-90 23 23)"
            className="reader-finale-pull-progress"
            data-testid="reading-finale-pull-progress-ring"
          />
        </svg>
        <span className="reader-finale-pull-arrow">↑</span>
      </span>
      {t(finale.ready ? "reading:finale.release" : "reading:finale.pull")}
    </button>
  );
}

/** The reader owns only pull admission; the app shell owns the committed overlay. */
export function ReadingFinale({
  item,
  enabled,
  children,
  onActiveChange,
  onExit,
}: {
  onExit: () => void | Promise<void>;
  onActiveChange?: (active: boolean) => void;
  item: SourceShelfItem | null | undefined;
  enabled: boolean;
  children: ReactNode;
}) {
  const present = useBookFinale();
  const hostRef = useRef<HTMLDivElement>(null);
  const controls = useRef({ close: () => {} });
  const exitRef = useRef(onExit);
  useLayoutEffect(() => {
    exitRef.current = onExit;
  }, [onExit]);
  const [ready, setReady] = useState(false);
  const [closing, setClosing] = useState(false);
  const available = enabled && Boolean(item) && Boolean(present);
  useEffect(() => {
    onActiveChange?.(closing);
  }, [closing, onActiveChange]);
  useEffect(() => () => onActiveChange?.(false), [onActiveChange]);
  useEffect(() => {
    if (!available || !item || !present) return;
    const host = hostRef.current!;
    let committed = false;
    let wheelEnd: ReturnType<typeof setTimeout> | undefined;
    let distance = 0;
    let wheelScroller: HTMLElement | null = null;
    let touch: {
      y: number;
      x: number;
      scroller: HTMLElement;
      dragging: boolean;
    } | null = null;
    const showPull = (progress: number) => {
      const value = Math.max(0, Math.min(1, progress));
      host.style.setProperty("--finale-pull-progress", String(value));
      setReady(value >= 1);
    };
    const clearPull = (progress = 0) => {
      touch = null;
      wheelScroller = null;
      distance = 0;
      clearTimeout(wheelEnd);
      showPull(progress);
    };
    const close = () => {
      if (committed) return;
      committed = true;
      clearPull(1);
      setClosing(true);
      // This element is mounted by the route-independent provider. It does not
      // retain the reader; its onReady callback exits only after it is mounted.
      const exit = exitRef.current;
      present((dismiss, isCurrent) => (
        <BookFinaleOverlay
          item={item}
          onReady={exit}
          onDismiss={dismiss}
          isCurrent={isCurrent}
        />
      ));
    };
    const cancel = () => clearPull();
    const release = () => {
      if (committed) return;
      if (distance >= 96) close();
      else cancel();
    };
    const atBottom = (scroller: HTMLElement) =>
      scroller.clientHeight > 0 &&
      scroller.scrollHeight > 0 &&
      scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 4;
    const findScroller = (target: EventTarget | null) =>
      target instanceof Element
        ? target.closest<HTMLElement>("[data-reading-scroll-root]")
        : null;
    const wheel = (event: WheelEvent) => {
      const scroller = wheelScroller ?? findScroller(event.target);
      if (
        committed ||
        event.ctrlKey ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY) ||
        !scroller ||
        !atBottom(scroller)
      )
        return;
      if (event.deltaY <= 0) {
        cancel();
        return;
      }
      event.preventDefault();
      wheelScroller = scroller;
      distance +=
        event.deltaY *
        (event.deltaMode === 1
          ? 16
          : event.deltaMode === 2
            ? scroller.clientHeight
            : 1);
      showPull(distance / 96);
      clearTimeout(wheelEnd);
      wheelEnd = setTimeout(release, 150);
    };
    const start = (event: TouchEvent) => {
      const scroller = findScroller(event.target),
        finger = event.touches[0];
      if (committed || event.touches.length !== 1 || !scroller || !finger)
        return;
      distance = 0;
      touch = {
        y: finger.clientY,
        x: finger.clientX,
        scroller,
        dragging: atBottom(scroller),
      };
    };
    const move = (event: TouchEvent) => {
      if (!touch || committed) return;
      const finger = event.touches[0];
      if (event.touches.length !== 1 || !finger || !atBottom(touch.scroller)) {
        cancel();
        return;
      }
      if (!touch.dragging) {
        touch.dragging = true;
        touch.y = finger.clientY;
        return;
      }
      const vertical = touch.y - finger.clientY;
      if (Math.abs(finger.clientX - touch.x) > Math.max(10, vertical)) {
        cancel();
        return;
      }
      distance = Math.max(0, vertical - 8);
      if (distance > 0) event.preventDefault();
      showPull(distance / 96);
    };
    const end = () => {
      if (touch) release();
    };
    const hidden = () => {
      if (document.hidden && !committed) cancel();
    };
    const resize = new ResizeObserver(() => {
      if (!committed) cancel();
    });
    resize.observe(host);
    host.addEventListener("wheel", wheel, { passive: false });
    host.addEventListener("touchstart", start, { passive: true });
    host.addEventListener("touchmove", move, { passive: false });
    host.addEventListener("touchend", end);
    host.addEventListener("touchcancel", cancel);
    document.addEventListener("visibilitychange", hidden);
    controls.current = { close };
    showPull(0);
    return () => {
      clearTimeout(wheelEnd);
      resize.disconnect();
      host.removeEventListener("wheel", wheel);
      host.removeEventListener("touchstart", start);
      host.removeEventListener("touchmove", move);
      host.removeEventListener("touchend", end);
      host.removeEventListener("touchcancel", cancel);
      document.removeEventListener("visibilitychange", hidden);
      controls.current = { close: () => {} };
    };
  }, [available, item, present]);
  return (
    <FinaleContext.Provider
      value={
        available ? { ready, close: () => controls.current.close() } : null
      }
    >
      <div
        ref={hostRef}
        className="reader-finale-stage"
        data-testid="reading-finale-stage"
        data-phase={closing ? "closing" : "reading"}
        data-fold="0"
      >
        <div className="reader-finale-page">{children}</div>
      </div>
    </FinaleContext.Provider>
  );
}
