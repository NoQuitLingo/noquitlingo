import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { SourceSubscriptionItem } from "@lumoralingo/api";

const formatSourceTypeLabel = (
  sourceType: SourceSubscriptionItem["source_type"],
) => {
  if (sourceType === "reading") return "Reading";
  if (sourceType === "podcast") return "Podcast";
  return "Audiobook";
};

type ActiveSourceSelectorProps = {
  activeSubId: number | null;
  activeTitle: string;
  activeSummary: string;
  subscriptions: SourceSubscriptionItem[];
  onSelect: (subscriptionId: number) => void;
};

export default function ActiveSourceSelector({
  activeSubId,
  activeTitle,
  activeSummary,
  subscriptions,
  onSelect,
}: ActiveSourceSelectorProps) {
  const [isOpen, setIsOpen] = useState(false);
  const sourceMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!sourceMenuRef.current?.contains(target)) {
        setIsOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  return (
    <div ref={sourceMenuRef} className="relative z-40">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className="w-full rounded-xl border border-border bg-surface-raised px-3 py-2.5 pr-10 text-left shadow-sm transition-colors hover:border-border-hover focus:border-action-primary-bg/50 focus:outline-none focus:ring-2 focus:ring-action-primary-bg/20"
      >
        <p className="truncate text-sm font-semibold text-text-primary">
          {activeTitle}
        </p>
        <p className="mt-0.5 truncate text-xs text-text-muted">
          {activeSummary}
        </p>
      </button>
      <ChevronDown
        className={`pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted transition-transform ${
          isOpen ? "rotate-180" : ""
        }`}
      />

      {isOpen ? (
        <div className="absolute z-[120] mt-2 w-full overflow-hidden rounded-xl border border-border bg-surface-card shadow-2xl">
          <div className="max-h-72 overflow-y-auto p-1.5">
            {subscriptions.map((sub) => {
              const active = sub.subscription_id === activeSubId;
              return (
                <button
                  key={sub.subscription_id}
                  type="button"
                  onClick={() => {
                    onSelect(sub.subscription_id);
                    setIsOpen(false);
                  }}
                  className={`mb-1 w-full rounded-lg border px-3 py-2 text-left last:mb-0 ${
                    active
                      ? "border-action-primary-bg/40 bg-action-primary-bg/10"
                      : "border-transparent hover:border-border hover:bg-surface-raised"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate text-sm font-semibold text-text-primary">
                      {sub.title}
                    </p>
                    <span className="rounded-full border border-border-default bg-surface-canvas px-2 py-0.5 text-[10px] uppercase tracking-wide text-text-muted">
                      {formatSourceTypeLabel(sub.source_type)}
                    </span>
                  </div>
                  {sub.summary ? (
                    <p className="mt-0.5 truncate text-xs text-text-muted">
                      {sub.summary}
                    </p>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
