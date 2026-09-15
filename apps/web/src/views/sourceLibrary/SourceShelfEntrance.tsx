import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { SourceShelfSkeleton } from "./SourceShelfSkeleton";
import "../../components/ui/navigationEntrance.css";
import "./sourceShelfEntrance.css";

const MAX_COVER_WAIT_MS = 2000;

/** Stage only the visible cover cohort. Opacity keeps layout and lazy image
 * admission intact; promoting the shelf never replaces its loaded image nodes. */
export function SourceShelfEntrance({
  children,
  count,
}: {
  children: ReactNode;
  count: number;
}) {
  const { t } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const [revealed, setRevealed] = useState(false);

  useLayoutEffect(() => {
    const container = root.current;
    if (!container || revealed) return;
    let cancelled = false;
    let revision = 0;
    let checkFrame = 0;
    let revealFrame = 0;

    const reveal = () => {
      if (!cancelled) setRevealed(true);
    };
    const check = () => {
      checkFrame = 0;
      const currentRevision = revision;
      const scrollBounds = container
        .closest("[data-source-library-scroll]")
        ?.getBoundingClientRect();
      const top = Math.max(0, scrollBounds?.top ?? 0);
      const bottom = Math.min(
        window.innerHeight,
        scrollBounds?.bottom ?? window.innerHeight,
      );
      const left = Math.max(0, scrollBounds?.left ?? 0);
      const right = Math.min(
        window.innerWidth,
        scrollBounds?.right ?? window.innerWidth,
      );
      const visible = Array.from(
        container.querySelectorAll<HTMLImageElement>("img[data-shelf-cover]"),
      ).filter((image) => {
        const rect = image.getBoundingClientRect();
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          rect.bottom > top &&
          rect.top < bottom &&
          rect.right > left &&
          rect.left < right
        );
      });
      if (
        visible.some(
          (image) =>
            !["ready", "unavailable"].includes(
              image.dataset.clientMediaState ?? "loading",
            ),
        )
      )
        return;

      void Promise.all(
        visible.map((image) =>
          image.dataset.clientMediaState === "ready" &&
          typeof image.decode === "function"
            ? image.decode().catch(() => undefined)
            : Promise.resolve(),
        ),
      ).then(() => {
        if (cancelled || currentRevision !== revision) return;
        // Image visibility state has committed before this frame. The skeleton
        // remains visible until the decoded cohort can enter together.
        revealFrame = requestAnimationFrame(reveal);
      });
    };
    const scheduleCheck = () => {
      revision++;
      cancelAnimationFrame(revealFrame);
      if (!checkFrame) checkFrame = requestAnimationFrame(check);
    };
    const observer = new MutationObserver(scheduleCheck);
    observer.observe(container, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["src", "data-client-media-state"],
    });
    window.addEventListener("resize", scheduleCheck);
    window.addEventListener("scroll", scheduleCheck, true);
    const deadline = window.setTimeout(reveal, MAX_COVER_WAIT_MS);
    scheduleCheck();
    return () => {
      cancelled = true;
      observer.disconnect();
      window.removeEventListener("resize", scheduleCheck);
      window.removeEventListener("scroll", scheduleCheck, true);
      window.clearTimeout(deadline);
      cancelAnimationFrame(checkFrame);
      cancelAnimationFrame(revealFrame);
    };
  }, [revealed]);

  return (
    <div
      ref={root}
      className="source-shelf-entrance relative"
      data-state={revealed ? "ready" : "loading"}
      aria-busy={!revealed}
    >
      <div
        className={revealed ? "navigation-content-entrance" : "opacity-0"}
        aria-hidden={!revealed || undefined}
        inert={!revealed}
      >
        {children}
      </div>
      {!revealed ? (
        <div
          className="pointer-events-none absolute inset-0 overflow-hidden"
          role="status"
          aria-label={t("sources:library.loading.shelfItems")}
        >
          <SourceShelfSkeleton count={count} />
        </div>
      ) : null}
    </div>
  );
}
