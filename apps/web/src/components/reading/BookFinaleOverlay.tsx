import { useCallback, useLayoutEffect, useRef, useState } from "react";
import confetti from "canvas-confetti";
import type { SourceShelfItem } from "@lumoralingo/api";
import { BOOK_FINALE_HOLD_MS, bookCloseDuration } from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { CoverArtwork } from "../../views/navDashboard/coverCard";
import { resolveListCoverImageUrl } from "../../utils/coverResource";
import { useModalFocus } from "../../hooks/useModalFocus";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import "./readingFinale.css";

export function BookFinaleOverlay({
  item,
  onReady,
  onDismiss,
  isCurrent,
}: {
  item: SourceShelfItem;
  onReady: () => void | Promise<void>;
  onDismiss: () => void;
  isCurrent: () => boolean;
}) {
  const { t } = useI18n();
  const readyToDismiss = useRef(false);
  const dismissalRequested = useRef(false);
  const dismiss = useCallback(() => {
    if (!readyToDismiss.current) {
      dismissalRequested.current = true;
      return;
    }
    onDismiss();
  }, [onDismiss]);
  const hostRef = useModalFocus<HTMLDivElement>({
    open: true,
    onClose: dismiss,
    focusContainerOnOpen: true,
  });
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const exitPromise = useRef<Promise<void> | null>(null);
  const [phase, setPhase] = useState("closing");
  const [failedCover, setFailedCover] = useState<string>();
  const coverUrl = resolveListCoverImageUrl(item);
  useLayoutEffect(() => {
    const host = hostRef.current!;
    const book = host.querySelector<HTMLElement>(".reader-finale-book")!;
    const face = host.querySelector<HTMLElement>(".reader-finale-cover")!;
    const art = host.querySelector<HTMLElement>(".reader-finale-art")!;
    const title = host.querySelector<HTMLElement>(".reader-finale-title")!;
    const backdrop = host.querySelector<HTMLElement>(
      ".reader-finale-backdrop",
    )!;
    const sheet = host.querySelector<HTMLElement>(".reader-finale-sheet")!;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const burst = confetti.create(canvasRef.current!, {
      resize: true,
      useWorker: true,
    });
    let alive = true;
    let reduced = media.matches;
    let fold = 0;
    let raf = 0;
    let hold: ReturnType<typeof setTimeout> | undefined;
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
        centerY = height * 0.6;
      book.style.width = `${cw}px`;
      book.style.height = `${ch}px`;
      book.style.left = `${(width - cw) / 2}px`;
      book.style.top = `${(height - ch) / 2}px`;
      book.style.transform = reduced
        ? `translateY(${height * 0.1}px)`
        : `translateY(${height * 0.1 * next}px) scale(${1 + (height / ch - 1) * (1 - next)})`;
      backdrop.style.opacity = String(next);
      const panelProgress = Math.max(0, Math.min(1, (next - 0.5) / 0.5));
      sheet.style.top = `${centerY}px`;
      sheet.style.opacity = String(reduced ? next : panelProgress);
      sheet.style.transform = reduced
        ? "none"
        : `translateY(${(height - centerY) * (1 - panelProgress)}px)`;
      face.style.opacity = String(
        reduced ? next : Math.max(0, Math.min(1, (next - 0.12) / 0.26)),
      );
      face.style.transform = reduced
        ? "none"
        : `perspective(1400px) rotateY(${-90 + 90 * Math.max(0, (next - 0.15) / 0.85)}deg)`;
      art.style.width = `${cw}px`;
      art.style.height = `${ch}px`;
      title.style.top = `${centerY + ch / 2 + 24}px`;
    };
    const changed = () => {
      reduced = media.matches;
      if (reduced) burst.reset();
      paint(fold);
    };
    const hidden = () => {
      if (document.hidden) dismiss();
    };
    const resize = new ResizeObserver(() => paint(fold));
    resize.observe(host);
    media.addEventListener("change", changed);
    document.addEventListener("visibilitychange", hidden);
    paint(0);
    // The app-lived overlay is committed before Reading flushes/exits. Strict
    // Mode may replay effects, but must never navigate back a second time.
    exitPromise.current ??= Promise.resolve().then(() => {
      if (isCurrent()) return onReady();
    });
    void exitPromise.current
      .then(() => {
        if (!alive || !isCurrent()) return;
        readyToDismiss.current = true;
        if (dismissalRequested.current) {
          onDismiss();
          return;
        }
        const start = performance.now(),
          duration = reduced ? 120 : bookCloseDuration(0);
        const tick = (now: number) => {
          if (!isCurrent()) return;
          const progress = Math.min(1, (now - start) / duration);
          paint(1 - (1 - progress) ** 3);
          if (progress < 1) {
            raf = requestAnimationFrame(tick);
            return;
          }
          host.dataset.phase = "celebrating";
          setPhase("celebrating");
          title.focus({ preventScroll: true });
          hold = setTimeout(onDismiss, BOOK_FINALE_HOLD_MS);
          if (reduced) return;
          const options = {
            particleCount: 30,
            spread: 55,
            startVelocity: 45,
            ticks: 180,
            disableForReducedMotion: true,
          };
          void burst({ ...options, angle: 60, origin: { x: 0, y: 1 } });
          void burst({ ...options, angle: 120, origin: { x: 1, y: 1 } });
        };
        raf = requestAnimationFrame(tick);
      })
      .catch((error: unknown) => {
        if (!alive || !isCurrent()) return;
        reportWebActionFailure(error, {
          operation: "reading.finale.exit",
          severity: "warning",
        });
        onDismiss();
      });
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      clearTimeout(hold);
      burst.reset();
      resize.disconnect();
      media.removeEventListener("change", changed);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [dismiss, hostRef, isCurrent, onDismiss, onReady]);
  return (
    <div
      ref={hostRef}
      className="book-finale-overlay"
      data-testid="book-finale-overlay"
      data-phase={phase}
      role="dialog"
      aria-modal="true"
      aria-label={item.title}
      tabIndex={-1}
    >
      <div className="reader-finale-backdrop" aria-hidden="true" />
      <div
        className="reader-finale-sheet"
        data-testid="reading-finale-sheet"
        aria-hidden="true"
      >
        <svg viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">
          <path d="M 0 0 Q 50 24 100 0 L 100 32 L 0 32 Z" />
        </svg>
        <div className="reader-finale-sheet-fill" />
      </div>
      <button
        type="button"
        className="reader-finale-dismiss"
        data-testid="reading-finale-dismiss"
        aria-label={t("reading:finale.dismiss")}
        onClick={dismiss}
      />
      <div className="reader-finale-book">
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
              <span>{item.title}</span>
            )}
          </div>
        </div>
      </div>
      <canvas
        ref={canvasRef}
        className="reader-finale-confetti"
        aria-hidden="true"
      />
      <div
        className="reader-finale-title font-sans"
        tabIndex={-1}
        role={phase === "celebrating" ? "status" : undefined}
        data-testid="reading-finale-title"
      >
        {item.title}
      </div>
    </div>
  );
}
