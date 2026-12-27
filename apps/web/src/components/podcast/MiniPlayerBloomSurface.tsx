import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { MINI_PLAYER_BLOOM_INITIAL_TIME } from "@noquitlingo/shared/mini-player-bloom";
import { useWebTheme } from "../../theme/webThemeContext";
import { createBloomRenderer } from "./miniPlayerBloomRenderer";

/** A passive background below the existing controls; reuses their admitted cover.
 * Losing artwork admission clears the texture even if the source key is unchanged. */
export function MiniPlayerBloomSurface({
  artworkKey,
  playing,
  className,
  children,
}: {
  artworkKey?: string | null;
  playing: boolean;
  className?: string;
  children: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  const { themeId } = useWebTheme();
  const playback = useRef(playing);
  const refresh = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    playback.current = playing;
    refresh.current?.();
  }, [playing]);
  useEffect(() => {
    const root = host.current,
      element = canvas.current;
    if (!root || !element || !artworkKey) return;
    let renderer: ReturnType<typeof createBloomRenderer> = null;
    let currentImage: HTMLImageElement | null = null,
      currentUri = "";
    let frame = 0,
      previous = 0,
      time = MINI_PLAYER_BLOOM_INITIAL_TIME;
    let visible = false,
      disposed = false,
      lost = false;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      previous = 0;
    };
    const clear = () => {
      stop();
      element.style.visibility = "hidden";
      renderer?.dispose();
      renderer = null;
      currentImage = null;
      currentUri = "";
    };
    const running = () =>
      playback.current && !document.hidden && !reduced.matches && visible;
    const draw = (timestamp: number) => {
      frame = 0;
      if (!renderer || disposed || lost) return;
      if (running()) {
        if (previous) time += Math.min((timestamp - previous) / 1000, 0.05);
        previous = timestamp;
      } else previous = 0;
      renderer.draw(time);
      if (running()) frame = requestAnimationFrame(draw);
    };
    const requestDraw = () => {
      if (!running()) stop();
      if (renderer && !frame && !disposed && !lost)
        frame = requestAnimationFrame(draw);
    };
    const layout = () => {
      if (!renderer || !currentImage) return;
      const bounds = root.getBoundingClientRect(),
        imageBounds = currentImage.getBoundingClientRect();
      if (!bounds.width || !bounds.height || !imageBounds.width) {
        visible = false;
        stop();
        return;
      }
      const surface = getComputedStyle(root)
        .getPropertyValue("--color-surface-canvas-rgb")
        .trim()
        .split(/[\s,]+/)
        .map(Number);
      if (surface.length !== 3 || surface.some((v) => !Number.isFinite(v)))
        return;
      renderer.layout(
        bounds.width,
        bounds.height,
        [
          imageBounds.left - bounds.left,
          imageBounds.top - bounds.top,
          imageBounds.width,
          imageBounds.height,
        ],
        surface.map((v) => v / 255),
      );
      element.style.visibility = "visible";
      requestDraw();
    };
    const syncArtwork = () => {
      if (disposed || lost) return;
      const image = root.querySelector<HTMLImageElement>(
        "img[data-mini-player-artwork]",
      );
      if (
        !image ||
        !image.complete ||
        !image.naturalWidth ||
        image.dataset.clientMediaState !== "ready"
      ) {
        clear();
        return;
      }
      const uri = image.currentSrc || image.src;
      if (currentImage === image && currentUri === uri) return;
      clear();
      currentImage = image;
      currentUri = uri;
      renderer = createBloomRenderer(element, image);
      layout();
    };
    const mutation = new MutationObserver(syncArtwork);
    mutation.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src", "data-client-media-state"],
    });
    const resize = new ResizeObserver(() => {
      syncArtwork();
      layout();
    });
    resize.observe(root);
    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      layout();
      requestDraw();
    });
    intersection.observe(root);
    const contextLost = (event: Event) => {
      event.preventDefault();
      lost = true;
      clear();
    };
    const contextRestored = () => {
      lost = false;
      syncArtwork();
    };
    root.addEventListener("load", syncArtwork, true);
    element.addEventListener("webglcontextlost", contextLost);
    element.addEventListener("webglcontextrestored", contextRestored);
    document.addEventListener("visibilitychange", requestDraw);
    reduced.addEventListener("change", requestDraw);
    refresh.current = requestDraw;
    syncArtwork();
    return () => {
      disposed = true;
      refresh.current = null;
      clear();
      mutation.disconnect();
      resize.disconnect();
      intersection.disconnect();
      root.removeEventListener("load", syncArtwork, true);
      element.removeEventListener("webglcontextlost", contextLost);
      element.removeEventListener("webglcontextrestored", contextRestored);
      document.removeEventListener("visibilitychange", requestDraw);
      reduced.removeEventListener("change", requestDraw);
    };
  }, [artworkKey, themeId]);
  return (
    <div
      ref={host}
      className={`relative isolate bg-surface-canvas ${className ?? ""}`}
    >
      <canvas
        ref={canvas}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 h-full w-full rounded-[inherit]"
        style={{ visibility: "hidden" }}
      />
      {children}
    </div>
  );
}
