import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { BookOpen, GraduationCap, MoreHorizontal } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";

const focusClass =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring";
const rowClass = `flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-start text-sm text-text-primary hover:bg-surface-raisedHover ${focusClass}`;

export function ReadingMoreMenu({
  triggerRef,
  chromeHidden,
  guidePromptId,
  onShowMenu,
  onOpenGuide,
  onOpenStudy,
}: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  chromeHidden: boolean;
  guidePromptId?: string;
  onShowMenu?: () => void;
  onOpenGuide?: () => void;
  onOpenStudy?: () => void;
}) {
  const { t } = useI18n();
  const panelId = useId();
  const container = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  if (chromeHidden && open) setOpen(false);

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !container.current?.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    return () =>
      document.removeEventListener("pointerdown", dismissOutside, true);
  }, [open]);

  if (!onOpenStudy && !onOpenGuide) return null;
  const label = t("reading:actions.readerActions");
  const guideTarget = Boolean(guidePromptId);
  const close = () => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  return (
    <div
      ref={container}
      className="relative z-20 shrink-0"
      onBlur={(event) => {
        if (open && !event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
        }
      }}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.stopPropagation();
          close();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        title={label}
        aria-controls={panelId}
        aria-expanded={open}
        aria-describedby={guidePromptId}
        data-reading-guide-target={guideTarget || undefined}
        onClick={() => {
          if (!open) onShowMenu?.();
          setOpen(!open);
        }}
        className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface-card text-text-secondary transition-colors hover:bg-surface-raisedHover hover:text-text-primary ${focusClass} ${guideTarget ? "ring-2 ring-category-reading-border ring-offset-2 ring-offset-surface-canvas" : ""}`}
      >
        <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
      </button>
      <div
        id={panelId}
        hidden={!open}
        className="absolute end-0 top-full mt-2 w-[var(--reading-more-width)] max-w-[calc(100vw-1rem)] rounded-xl border border-border bg-surface-card p-1.5 font-sans shadow-soft"
      >
        {onOpenStudy && (
          <button
            type="button"
            onClick={() => {
              close();
              onOpenStudy();
            }}
            className={rowClass}
          >
            <GraduationCap
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-text-secondary"
            />
            {t("learning:sentenceStudy.title")}
          </button>
        )}
        {onOpenGuide && (
          <button
            type="button"
            onClick={() => {
              close();
              onOpenGuide();
            }}
            className={rowClass}
          >
            <BookOpen
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-text-secondary"
            />
            {t("reading:guide.title")}
          </button>
        )}
      </div>
    </div>
  );
}
