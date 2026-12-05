import { useI18n } from "@lumoralingo/i18n/react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { X } from "lucide-react";
import {
  countNavigableEpubTocItems,
  findActiveEpubTocItem,
  flattenEpubToc,
  type EpubTocItem,
} from "@lumoralingo/shared";

export type ReadingTocItemAction =
  | {
      type: "current";
      sourceId: string;
      fragment?: string | null;
      depth?: number;
    }
  | {
      type: "navigate";
      sourceId: string;
      fragment?: string | null;
      depth?: number;
    };

export type ReadingTocProgress = {
  status?: "not_started" | "in_progress" | "completed" | null;
  progressPercent?: number | null;
};

interface ReadingTocPanelProps {
  toc: EpubTocItem[];
  currentSourceId: string;
  tocProgressBySourceId?: Record<string, ReadingTocProgress>;
  onClose: () => void;
  onSelectSourceId: (action: ReadingTocItemAction) => void;
  practiceTarget?: { sourceId: string; promptId: string };
}

function getTocProgressLabel(
  progress: ReadingTocProgress | null | undefined,
  doneLabel: string,
  formatPercent: (value: number) => string,
) {
  if (!progress) return null;
  if (progress.status === "completed") return doneLabel;
  const percent = Math.round(Number(progress.progressPercent) || 0);
  if (progress.status === "in_progress" || percent > 0) {
    return formatPercent(Math.max(1, Math.min(99, percent)) / 100);
  }
  return null;
}

export function resolveReadingTocItemAction(
  item: EpubTocItem,
  currentSourceId: string,
): ReadingTocItemAction | null {
  if (!item.source_id) {
    return null;
  }
  const fragment = item.fragment?.trim() || null;
  return item.source_id === currentSourceId
    ? { type: "current", sourceId: item.source_id, fragment }
    : { type: "navigate", sourceId: item.source_id, fragment };
}

const ReadingTocPanel = ({
  toc,
  currentSourceId,
  tocProgressBySourceId = {},
  onClose,
  onSelectSourceId,
  practiceTarget,
}: ReadingTocPanelProps) => {
  const { t, formatter } = useI18n();
  const activeItemRef = useRef<HTMLButtonElement | null>(null);
  const practiceItemRef = useRef<HTMLButtonElement>(null);
  const practiceSourceId = practiceTarget?.sourceId;
  const flatItems = flattenEpubToc(toc);
  const activeItem = findActiveEpubTocItem(toc, currentSourceId);
  const navigableCount = countNavigableEpubTocItems(toc);

  useLayoutEffect(() => {
    if (practiceSourceId)
      practiceItemRef.current?.focus({ preventScroll: true });
  }, [practiceSourceId]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      activeItemRef.current?.scrollIntoView({ block: "center" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeItem?.id]);

  return (
    <aside
      data-testid="reading-toc-panel"
      aria-label={t("reading:toc.title")}
      className="absolute bottom-3 start-3 z-50 flex w-[min(22rem,calc(100%-1.5rem))] flex-col overflow-hidden rounded-xl border border-border bg-surface-card shadow-lg"
      style={{ top: "calc(var(--reader-chrome-height, 0px) + 0.75rem)" }}
    >
      <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div>
          <div className="text-[10px] font-bold uppercase tracking-[0.24em] text-text-muted">
            {t("reading:toc.contents")}
          </div>
          <div className="mt-1 text-sm font-semibold text-text-primary">
            {t("reading:toc.entryCount", {
              count: navigableCount,
              formattedCount: formatter.formatNumber(navigableCount),
            })}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary"
          aria-label={t("reading:toc.close")}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2 custom-scrollbar">
        {flatItems.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border px-3 py-6 text-center text-sm text-text-muted">
            {t("reading:toc.empty")}
          </div>
        ) : (
          <div className="space-y-1">
            {flatItems.map(({ item, depth }) => {
              const action = resolveReadingTocItemAction(item, currentSourceId);
              const isCurrent = activeItem?.id === item.id;
              const isPracticeTarget =
                action && action.sourceId === practiceSourceId;
              const progressLabel = item.source_id
                ? getTocProgressLabel(
                    tocProgressBySourceId[item.source_id],
                    t("reading:toc.done"),
                    (value) =>
                      formatter.formatNumber(value, {
                        style: "percent",
                        maximumFractionDigits: 0,
                      }),
                  )
                : null;
              return (
                <button
                  key={item.id}
                  ref={
                    isPracticeTarget
                      ? practiceItemRef
                      : isCurrent
                        ? activeItemRef
                        : undefined
                  }
                  type="button"
                  data-depth={depth}
                  disabled={!action}
                  aria-current={isCurrent ? "page" : undefined}
                  aria-describedby={
                    isPracticeTarget ? practiceTarget?.promptId : undefined
                  }
                  onClick={() => {
                    if (action) {
                      onSelectSourceId({ ...action, depth });
                    }
                  }}
                  className={`group flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-start transition-colors ${
                    isCurrent
                      ? "border-action-primary-bg/50 bg-action-primary-bg/12 text-action-primary-bg"
                      : action
                        ? "border-transparent text-text-secondary hover:border-border hover:bg-surface-raisedHover hover:text-text-primary"
                        : "cursor-not-allowed border-transparent text-text-muted/60"
                  } ${isPracticeTarget ? "ring-2 ring-category-reading-border ring-inset" : ""}`}
                  style={{ paddingInlineStart: `${0.75 + depth * 1}rem` }}
                >
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">
                    {item.title}
                  </span>
                  {isCurrent ? (
                    <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider">
                      {t("reading:toc.current")}
                    </span>
                  ) : progressLabel ? (
                    <span className="shrink-0 rounded-full border border-border bg-surface-raised px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-text-muted">
                      {progressLabel}
                    </span>
                  ) : !action ? (
                    <span className="shrink-0 text-[10px] uppercase tracking-wider">
                      {t("reading:toc.unavailable")}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
};

export default ReadingTocPanel;
