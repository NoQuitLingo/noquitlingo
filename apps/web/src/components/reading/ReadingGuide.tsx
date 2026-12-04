import { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  BookOpen,
  Languages,
  List,
  MoreHorizontal,
  MousePointer2,
  Zap,
} from "lucide-react";
import { Dialog, DialogButton } from "../ui/Dialog";

// Same version and seen-on-presentation semantics as the native reader guide,
// persisted in the Electron profile rather than synced to the account.
const READING_GUIDE_SEEN_KEY = "lumoralingo:reading-guide:v1:dismissed";

export function ReadingGuide({
  autoOpenReady,
  hasToc,
}: {
  autoOpenReady: boolean;
  hasToc: boolean;
}) {
  const { t } = useI18n();
  const moreId = useId();
  const moreButton = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const title = t("reading:guide.title");

  useEffect(() => {
    if (autoOpenReady && !localStorage.getItem(READING_GUIDE_SEEN_KEY)) {
      setGuideOpen(true);
    }
  }, [autoOpenReady]);

  useEffect(() => {
    if (guideOpen) localStorage.setItem(READING_GUIDE_SEEN_KEY, "1");
  }, [guideOpen]);

  const closeMore = () => {
    setMoreOpen(false);
    moreButton.current?.focus();
  };
  const closeGuide = () => setGuideOpen(false);
  const topics = [
    { Icon: MousePointer2, label: t("dictionary:lookup.open") },
    { Icon: Zap, label: t("reading:actions.toggleWordbookHighlights") },
    { Icon: Languages, label: t("reading:wordWise.toggle") },
    ...(hasToc
      ? [{ Icon: List, label: t("reading:actions.tableOfContents") }]
      : []),
  ];

  return (
    <>
      <div
        className="relative"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setMoreOpen(false);
          }
        }}
        onKeyDown={(event) => {
          if (moreOpen && event.key === "Escape") {
            event.stopPropagation();
            closeMore();
          }
        }}
      >
        <button
          ref={moreButton}
          type="button"
          aria-label={t("reading:actions.readerActions")}
          title={t("reading:actions.readerActions")}
          aria-controls={moreId}
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((open) => !open)}
          className="flex items-center rounded-lg border border-border px-2 py-1.5 text-text-secondary transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <div
          id={moreId}
          hidden={!moreOpen}
          className="absolute end-0 top-full mt-2 w-max rounded-xl border border-border bg-surface-card p-1 shadow-lg"
        >
          <button
            type="button"
            onClick={() => {
              closeMore();
              setGuideOpen(true);
            }}
            className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-text-primary hover:bg-surface-raisedHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <BookOpen className="h-4 w-4" aria-hidden="true" />
            {title}
          </button>
        </div>
      </div>
      <Dialog
        isOpen={guideOpen}
        onClose={closeGuide}
        title={title}
        footer={
          <DialogButton onClick={closeGuide}>
            {t("common:actions.close")}
          </DialogButton>
        }
      >
        <ul className="space-y-3 text-sm">
          {topics.map(({ Icon, label }) => (
            <li key={label} className="flex items-center gap-3">
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              {label}
            </li>
          ))}
        </ul>
        <p className="mt-4 border-t border-border pt-4 text-sm">
          {t("reading:wordWise.shortcut")}
        </p>
      </Dialog>
    </>
  );
}
