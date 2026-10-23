import React, { useEffect, useRef, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import confetti from "canvas-confetti";
import {
  BOOK_COPY,
  BOOK_TITLE,
  closeDuration,
  foldForPull,
  PALETTE,
  PULL_DEAD_ZONE,
  PULL_THRESHOLD,
} from "./motion";
import "./web.css";

function WebDemo() {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const controls = useRef({ close: () => {}, reopen: () => {} });
  const [phase, setPhase] = useState("reading");
  const [ready, setReady] = useState(false);
  const [systemReduced, setSystemReduced] = useState(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [forcedReduced, setForcedReduced] = useState(false);
  const reduced = systemReduced || forcedReduced;
  useEffect(() => {
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const changed = () => setSystemReduced(query.matches);
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, []);
  useEffect(() => {
    const host = stage.current!;
    const book = host.querySelector<HTMLElement>(".book")!;
    const page = host.querySelector<HTMLElement>(".page")!;
    const face = host.querySelector<HTMLElement>(".cover-face")!;
    const texture = host.querySelector<HTMLElement>(".cover")!;
    const cheer = host.querySelector<HTMLElement>(".celebration")!;
    const burst = confetti.create(canvas.current!, {
      resize: true,
      useWorker: true,
    });
    let fold = 0;
    let mode = "reading";
    let raf = 0;
    let dragging: { id: number; y: number; distance: number } | null = null;
    let size = { width: host.clientWidth, height: host.clientHeight };
    const markPhase = (next: string) => {
      mode = next;
      host.dataset.phase = next;
      setPhase(next);
      page.inert = next !== "reading";
      cheer.inert = next !== "celebrating";
    };
    const paint = (next: number) => {
      fold = next;
      host.dataset.fold = next.toFixed(5);
      const { width, height } = size;
      const cw = Math.min(190, width * 0.5, height * 0.25);
      const ch = cw * 1.5;
      const lift = -height * 0.07;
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
      texture.style.width = cw + "px";
      texture.style.height = ch + "px";
      texture.style.transform = reduced
        ? "none"
        : `scale(${width / cw}, ${height / ch})`;
      cheer.style.top = height / 2 + lift + ch / 2 + 18 + "px";
    };
    const animate = (target: number, duration: number, done: () => void) => {
      cancelAnimationFrame(raf);
      const from = fold;
      const start = performance.now();
      const tick = (now: number) => {
        const progress = Math.min(1, (now - start) / duration);
        paint(from + (target - from) * (1 - (1 - progress) ** 3));
        if (progress < 1) raf = requestAnimationFrame(tick);
        else done();
      };
      raf = requestAnimationFrame(tick);
    };
    const releasePointer = () => {
      if (dragging && host.hasPointerCapture(dragging.id))
        host.releasePointerCapture(dragging.id);
      dragging = null;
      setReady(false);
    };
    const reopen = () => {
      releasePointer();
      burst.reset();
      markPhase("opening");
      animate(0, reduced ? 120 : 360, () => markPhase("reading"));
    };
    const close = () => {
      if (mode !== "reading") return;
      releasePointer();
      markPhase("closing");
      animate(1, reduced ? 120 : closeDuration(fold), () => {
        markPhase("celebrating");
        if (reduced) return;
        const options = {
          particleCount: 30,
          spread: 55,
          startVelocity: 45,
          colors: PALETTE.confetti,
          ticks: 180,
          disableForReducedMotion: true,
        };
        // Fire both sides together. Never await particles before moving the book.
        void burst({ ...options, angle: 60, origin: { x: 0, y: 1 } });
        void burst({ ...options, angle: 120, origin: { x: 1, y: 1 } });
      });
    };
    const down = (event: PointerEvent) => {
      if (
        mode !== "reading" ||
        event.button !== 0 ||
        (event.target as HTMLElement).closest("button,input")
      )
        return;
      cancelAnimationFrame(raf);
      dragging = { id: event.pointerId, y: event.clientY, distance: 0 };
      host.setPointerCapture(event.pointerId);
    };
    const move = (event: PointerEvent) => {
      if (!dragging || dragging.id !== event.pointerId) return;
      dragging.distance = Math.max(
        0,
        dragging.y - event.clientY - PULL_DEAD_ZONE,
      );
      setReady(dragging.distance >= PULL_THRESHOLD);
      paint(reduced ? 0 : foldForPull(dragging.distance));
    };
    const up = (event: PointerEvent) => {
      if (!dragging || dragging.id !== event.pointerId) return;
      const commit = dragging.distance >= PULL_THRESHOLD;
      releasePointer();
      if (commit) close();
      else animate(0, reduced ? 120 : 180, () => {});
    };
    const cancel = () => {
      if (!dragging) return;
      releasePointer();
      animate(0, reduced ? 120 : 180, () => {});
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") reopen();
    };
    const resize = new ResizeObserver(() => {
      size = { width: host.clientWidth, height: host.clientHeight };
      if (dragging) cancel();
      paint(fold);
    });
    resize.observe(host);
    controls.current = { close, reopen };
    const events = {
      pointerdown: down,
      pointermove: move,
      pointerup: up,
      pointercancel: cancel,
      lostpointercapture: cancel,
    };
    for (const [name, handler] of Object.entries(events))
      host.addEventListener(name, handler as EventListener);
    window.addEventListener("keydown", key);
    markPhase("reading");
    paint(0);
    return () => {
      cancelAnimationFrame(raf);
      burst.reset();
      resize.disconnect();
      for (const [name, handler] of Object.entries(events))
        host.removeEventListener(name, handler as EventListener);
      window.removeEventListener("keydown", key);
      releasePointer();
      controls.current = { close: () => {}, reopen: () => {} };
    };
  }, [reduced]);
  const variables = Object.fromEntries(
    Object.entries(PALETTE)
      .filter(([, value]) => typeof value === "string")
      .map(([key, value]) => ["--" + key, value]),
  ) as CSSProperties;
  return (
    <main className="lab" style={variables}>
      <header className="toolbar">
        <div>
          <div className="kicker">MOTION STUDY 01</div>
          <h1>Book Finale Lab</h1>
        </div>
        <button className="reset" onClick={() => controls.current.reopen()}>
          Reset
        </button>
      </header>
      <div
        ref={stage}
        className="stage"
        data-testid="finale-stage"
        data-phase="reading"
      >
        <div className="book">
          <article className="page">
            <div className="chapter">THE LAST PAGE</div>
            <h2>A little further.</h2>
            <p className="prose">{BOOK_COPY}</p>
            <div className="pull-prompt">
              <div className="arrow">↑</div>
              <strong>
                {ready ? "Release to celebrate" : "Pull up to close the book"}
              </strong>
              <button
                onClick={() => controls.current.close()}
                aria-label="Play without pulling"
              >
                or click to play
              </button>
            </div>
          </article>
          <div className="cover-face" aria-hidden="true">
            <div className="cover">
              <span className="spine" />
              <small>A LITTLE EVERY DAY</small>
              <div className="cover-title">{BOOK_TITLE}</div>
              <div className="ornament">✦</div>
              <small>LUMORA · MOTION STUDY</small>
            </div>
          </div>
        </div>
        <canvas
          key={String(reduced)}
          ref={canvas}
          className="confetti"
          aria-hidden="true"
        />
        <section
          className={
            "celebration " + (phase === "celebrating" ? "visible" : "")
          }
          aria-hidden={phase !== "celebrating"}
        >
          <h2>You did it!</h2>
          <p role="status">
            {phase === "celebrating"
              ? "One book further. Keep that feeling."
              : ""}
          </p>
          <button onClick={() => controls.current.reopen()}>
            Open book again
          </button>
        </section>
      </div>
      <footer>
        <div>
          <label htmlFor="reduced">Reduced motion</label>
          <small>
            Standalone · Canvas Confetti · drag upward or use the play button
          </small>
        </div>
        <input
          id="reduced"
          type="checkbox"
          checked={reduced}
          disabled={systemReduced}
          onChange={(event) => setForcedReduced(event.target.checked)}
        />
      </footer>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<WebDemo />);
