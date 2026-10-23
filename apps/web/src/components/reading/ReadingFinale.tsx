import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import confetti from "canvas-confetti";
import type { SourceShelfItem } from "@lumoralingo/api";
import {
  BOOK_FINALE_HOLD_MS,
  bookCloseDuration,
  bookFoldForPull,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { CoverArtwork } from "../../views/navDashboard/coverCard";
import { resolveListCoverImageUrl } from "../../utils/coverResource";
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
      <span aria-hidden="true">↑</span>
      {t(finale.ready ? "reading:finale.release" : "reading:finale.pull")}
    </button>
  );
}

export function ReadingFinale({
  item,
  enabled,
  children,
  onActiveChange,
}: {
  onActiveChange?: (active: boolean) => void;
  item: SourceShelfItem | null | undefined;
  enabled: boolean;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const controls = useRef({ close: () => {}, dismiss: () => {} });
  const [ready, setReady] = useState(false);
  const [phase, setPhase] = useState("reading");
  const [reduced, setReduced] = useState(false);
  const coverUrl = resolveListCoverImageUrl(item);
  const [failedCover, setFailedCover] = useState<string>();
  const available = enabled && Boolean(item);
  useEffect(() => {
    onActiveChange?.(phase !== "reading");
  }, [onActiveChange, phase]);
  useEffect(() => () => onActiveChange?.(false), [onActiveChange]);
  useEffect(() => {
    if (!available) return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const changed = () => setReduced(media.matches);
    changed();
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, [available]);
  useEffect(() => {
    if (!available) return;
    const host = hostRef.current!;
    const book = host.querySelector<HTMLElement>(".reader-finale-book")!;
    const page = host.querySelector<HTMLElement>(".reader-finale-page")!;
    const face = host.querySelector<HTMLElement>(".reader-finale-cover")!;
    const art = host.querySelector<HTMLElement>(".reader-finale-art")!;
    const title = host.querySelector<HTMLElement>(".reader-finale-title")!;
    const burst = available
      ? confetti.create(canvasRef.current!, { resize: true, useWorker: true })
      : null;
    let mode = "reading";
    let fold = 0;
    let raf = 0;
    let hold: ReturnType<typeof setTimeout> | undefined;
    let wheelEnd: ReturnType<typeof setTimeout> | undefined;
    let distance = 0;
    let wheelScroller: HTMLElement | null = null;
    let touch: {
      y: number;
      x: number;
      scroller: HTMLElement;
      dragging: boolean;
    } | null = null;
    let previousFocus: HTMLElement | null = null;
    const paint = (next: number) => {
      fold = next;
      host.dataset.fold = String(next);
      const width = Math.max(1, host.clientWidth),
        height = Math.max(1, host.clientHeight);
      const cw = Math.max(
        88,
        Math.min(220, (width - 48) * 0.52, height * 0.25),
      );
      const ch = cw * 1.5,
        lift = -Math.min(40, height * 0.06);
      book.style.transform = reduced
        ? "none"
        : `translateY(${lift * next}px) scale(${1 + (cw / width - 1) * next}, ${1 + (ch / height - 1) * next})`;
      page.style.transform = reduced
        ? "none"
        : `perspective(1400px) rotateY(${-78 * next}deg)`;
      page.style.opacity = String(
        reduced ? 1 - next : Math.max(0, Math.min(1, (0.95 - next) / 0.45)),
      );
      face.style.opacity = String(
        reduced ? next : Math.max(0, Math.min(1, (next - 0.12) / 0.26)),
      );
      face.style.transform = reduced
        ? `translateY(${lift}px)`
        : `perspective(1400px) rotateY(${-90 + 90 * Math.max(0, (next - 0.15) / 0.85)}deg)`;
      art.style.width = `${cw}px`;
      art.style.height = `${ch}px`;
      art.style.transform = reduced
        ? "none"
        : `scale(${width / cw}, ${height / ch})`;
      title.style.top = `${height / 2 + lift + ch / 2 + 24}px`;
    };
    const mark = (next: string) => {
      mode = next;
      setPhase(next);
      host.dataset.phase = next;
      page.inert = next !== "reading";
      if (next === "reading" && previousFocus?.isConnected)
        previousFocus.focus({ preventScroll: true });
    };
    const animate = (to: number, duration: number, done: () => void) => {
      cancelAnimationFrame(raf);
      const from = fold,
        start = performance.now();
      const tick = (now: number) => {
        const progress = Math.min(1, (now - start) / duration);
        paint(from + (to - from) * (1 - (1 - progress) ** 3));
        if (progress < 1) raf = requestAnimationFrame(tick);
        else done();
      };
      raf = requestAnimationFrame(tick);
    };
    const clearPull = () => {
      touch = null;
      wheelScroller = null;
      distance = 0;
      clearTimeout(wheelEnd);
      setReady(false);
    };
    const dismiss = () => {
      if (mode === "reading" || mode === "opening") return;
      clearTimeout(hold);
      clearPull();
      burst?.reset();
      mark("opening");
      animate(0, reduced ? 120 : 300, () => mark("reading"));
    };
    const close = () => {
      if (!available || mode !== "reading") return;
      previousFocus =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      clearPull();
      mark("closing");
      animate(1, reduced ? 120 : bookCloseDuration(fold), () => {
        mark("celebrating");
        title.focus({ preventScroll: true });
        hold = setTimeout(dismiss, BOOK_FINALE_HOLD_MS);
        if (reduced) return;
        const options = {
          particleCount: 30,
          spread: 55,
          startVelocity: 45,
          ticks: 180,
          disableForReducedMotion: true,
        };
        void burst?.({ ...options, angle: 60, origin: { x: 0, y: 1 } });
        void burst?.({ ...options, angle: 120, origin: { x: 1, y: 1 } });
      });
    };
    const cancel = () => {
      clearPull();
      if (mode === "reading") animate(0, reduced ? 120 : 180, () => {});
    };
    const release = () => {
      if (mode !== "reading") return;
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
      // Keep the stationary host in charge after the page moves away from
      // the pointer. Only the initial wheel event must hit the bottom scroller.
      const scroller = wheelScroller ?? findScroller(event.target);
      if (
        !available ||
        mode !== "reading" ||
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
      cancelAnimationFrame(raf);
      wheelScroller = scroller;
      distance +=
        event.deltaY *
        (event.deltaMode === 1
          ? 16
          : event.deltaMode === 2
            ? scroller.clientHeight
            : 1);
      setReady(distance >= 96);
      paint(reduced ? 0 : bookFoldForPull(distance));
      clearTimeout(wheelEnd);
      wheelEnd = setTimeout(release, 150);
    };
    const start = (event: TouchEvent) => {
      const scroller = findScroller(event.target),
        finger = event.touches[0];
      if (
        !available ||
        mode !== "reading" ||
        event.touches.length !== 1 ||
        !scroller ||
        !finger
      )
        return;
      cancelAnimationFrame(raf);
      distance = 0;
      touch = {
        y: finger.clientY,
        x: finger.clientX,
        scroller,
        dragging: atBottom(scroller),
      };
    };
    const move = (event: TouchEvent) => {
      if (!touch || mode !== "reading") return;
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
      setReady(distance >= 96);
      paint(reduced ? 0 : bookFoldForPull(distance));
    };
    const end = () => {
      if (touch) release();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    const hidden = () => {
      if (document.hidden) {
        if (mode === "reading") cancel();
        else dismiss();
      }
    };
    const resize = new ResizeObserver(() => {
      if (touch || distance) cancel();
      paint(fold);
    });
    resize.observe(host);
    host.addEventListener("wheel", wheel, { passive: false });
    host.addEventListener("touchstart", start, { passive: true });
    host.addEventListener("touchmove", move, { passive: false });
    host.addEventListener("touchend", end);
    host.addEventListener("touchcancel", cancel);
    window.addEventListener("keydown", key);
    document.addEventListener("visibilitychange", hidden);
    controls.current = { close, dismiss };
    mark("reading");
    paint(0);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(hold);
      clearTimeout(wheelEnd);
      burst?.reset();
      resize.disconnect();
      host.removeEventListener("wheel", wheel);
      host.removeEventListener("touchstart", start);
      host.removeEventListener("touchmove", move);
      host.removeEventListener("touchend", end);
      host.removeEventListener("touchcancel", cancel);
      window.removeEventListener("keydown", key);
      document.removeEventListener("visibilitychange", hidden);
      page.inert = false;
      paint(0);
      mark("reading");
      setReady(false);
      controls.current = { close: () => {}, dismiss: () => {} };
    };
  }, [available, reduced]);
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
        data-phase="reading"
      >
        {phase !== "reading" && (
          <button
            type="button"
            className="reader-finale-dismiss"
            data-testid="reading-finale-dismiss"
            aria-label={t("reading:finale.dismiss")}
            onClick={() => controls.current.dismiss()}
          />
        )}
        <div className="reader-finale-book">
          <div className="reader-finale-page">{children}</div>
          <div className="reader-finale-cover" aria-hidden="true">
            <div className="reader-finale-art">
              {coverUrl && coverUrl !== failedCover ? (
                <CoverArtwork
                  src={coverUrl}
                  className="h-full w-full object-cover"
                  loading="eager"
                  onUnavailable={() => setFailedCover(coverUrl)}
                />
              ) : (
                <span>{item?.title}</span>
              )}
            </div>
          </div>
        </div>
        {available && (
          <canvas
            key={String(reduced)}
            ref={canvasRef}
            className="reader-finale-confetti"
            aria-hidden="true"
          />
        )}
        <div
          className="reader-finale-title font-sans"
          tabIndex={-1}
          role={phase === "celebrating" ? "status" : undefined}
          aria-hidden={phase !== "celebrating"}
          data-testid="reading-finale-title"
        >
          {item?.title}
        </div>
      </div>
    </FinaleContext.Provider>
  );
}
