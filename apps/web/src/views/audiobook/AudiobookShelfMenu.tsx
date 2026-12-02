import { useEffect, useRef, useState } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { Heart, MoreHorizontal, Trash2 } from "lucide-react";
import { coverOverlayActionMenuButtonClass } from "../shared/coverActionStyles";

export function AudiobookShelfMenu({
  title,
  favorite,
  canUnsubscribe,
  onToggleFavorite,
  onRemove,
}: {
  title: string;
  favorite: boolean;
  canUnsubscribe: boolean;
  onToggleFavorite: () => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: MouseEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    // Activation outside the card (including from the keyboard) dismisses it.
    // Opening another card therefore doesn't require a shelf-wide state update.
    document.addEventListener("click", dismissOutside, true);
    return () => document.removeEventListener("click", dismissOutside, true);
  }, [open]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <div
      ref={menu}
      role={open ? "menu" : undefined}
      className={`absolute end-2 top-2 ${open ? "z-30 flex w-8 flex-col items-center gap-1 bg-transparent" : "z-20"}`}
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape") return;
        event.stopPropagation();
        close();
      }}
    >
      <button
        ref={trigger}
        type="button"
        role={open ? "menuitem" : undefined}
        aria-label={t(
          open
            ? "content:audiobook.closeOptionsA11y"
            : "content:audiobook.openOptionsA11y",
          { title },
        )}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen(!open)}
        className={coverOverlayActionMenuButtonClass}
      >
        <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
      </button>
      {open ? (
        <>
          <button
            type="button"
            role="menuitem"
            aria-label={t(
              favorite
                ? "content:audiobook.removeFavoriteA11y"
                : "content:audiobook.addFavoriteA11y",
              { title },
            )}
            aria-pressed={favorite}
            onClick={() => {
              close();
              onToggleFavorite();
            }}
            className={`${coverOverlayActionMenuButtonClass} ${favorite ? "text-status-error-fg" : ""}`}
          >
            <Heart
              className="h-3.5 w-3.5"
              fill={favorite ? "currentColor" : "none"}
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            role="menuitem"
            aria-label={t(
              canUnsubscribe
                ? "content:audiobook.unsubscribeA11y"
                : "content:libraryRemoval.a11y",
              { title },
            )}
            onClick={() => {
              close();
              onRemove();
            }}
            className={`${coverOverlayActionMenuButtonClass} text-status-error-fg hover:text-status-error-fg`}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </>
      ) : null}
    </div>
  );
}
