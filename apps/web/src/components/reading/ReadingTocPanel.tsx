import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import {
  countNavigableEpubTocItems,
  findActiveEpubTocItem,
  flattenEpubToc,
  type EpubTocItem,
} from "@lumoralingo/shared";

export type ReadingTocItemAction =
  | { type: "current"; sourceId: string; fragment?: string | null; depth?: number }
  | { type: "navigate"; sourceId: string; fragment?: string | null; depth?: number };

interface ReadingTocPanelProps {
  toc: EpubTocItem[];
  currentSourceId: string;
  onClose: () => void;
  onSelectSourceId: (action: ReadingTocItemAction) => void;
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
  onClose,
  onSelectSourceId,
}: ReadingTocPanelProps) => {
  const activeItemRef = useRef<HTMLButtonElement | null>(null);
  const flatItems = flattenEpubToc(toc);
  const activeItem = findActiveEpubTocItem(toc, currentSourceId);
  const navigableCount = countNavigableEpubTocItems(toc);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      activeItemRef.current?.scrollIntoView({ block: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeItem?.id]);

  return (
    <aside
      data-testid="reading-toc-panel"
      aria-label="Table of contents"
      className="absolute inset-y-3 left-3 z-50 flex w-[min(22rem,calc(100%-1.5rem))] flex-col overflow-hidden rounded-2xl border border-border bg-surface-card/95 shadow-2xl backdrop-blur-xl"
    >
      <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div>
          <div className="text-[10px] font-bold uppercase tracking-[0.24em] text-text-muted">
            Contents
          </div>
          <div className="mt-1 text-sm font-semibold text-text-primary">
            {navigableCount} navigable entries
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border text-text-muted transition-colors hover:bg-surface-raised hover:text-text-primary"
          aria-label="Close table of contents"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2 custom-scrollbar">
        {flatItems.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border px-3 py-6 text-center text-sm text-text-muted">
            No table of contents available.
          </div>
        ) : (
          <div className="space-y-1">
            {flatItems.map(({ item, depth }) => {
              const action = resolveReadingTocItemAction(item, currentSourceId);
              const isCurrent = activeItem?.id === item.id;
              return (
                <button
                  key={item.id}
                  ref={isCurrent ? activeItemRef : undefined}
                  type="button"
                  data-depth={depth}
                  disabled={!action}
                  aria-current={isCurrent ? "page" : undefined}
                  onClick={() => {
                    if (action) {
                      onSelectSourceId({ ...action, depth });
                    }
                  }}
                  className={`group flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left transition-colors ${
                    isCurrent
                      ? "border-action-primary-bg/50 bg-action-primary-bg/12 text-action-primary-bg"
                      : action
                        ? "border-transparent text-text-secondary hover:border-border hover:bg-surface-raised hover:text-text-primary"
                        : "cursor-not-allowed border-transparent text-text-muted/60"
                  }`}
                  style={{ paddingLeft: `${0.75 + depth * 1}rem` }}
                >
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">
                    {item.title}
                  </span>
                  {isCurrent ? (
                    <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider">
                      Current
                    </span>
                  ) : !action ? (
                    <span className="shrink-0 text-[10px] uppercase tracking-wider">
                      Unavailable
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
