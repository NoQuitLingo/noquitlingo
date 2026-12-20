import { useI18n } from "@lumoralingo/i18n/react";
import { X } from "lucide-react";
import { useEffect, useState } from "react";

import { CoverCard } from "./coverCard";
import { useContinueBookAction } from "./useContinueBookAction";
import type { ContinueItem } from "./types";

interface StackedContinueCardProps {
  imagePriority?: "high";
  item: ContinueItem;
  book?: { sourceId: string; title: string };
  disabled?: boolean;
  onOpen: () => void;
}

const continueItemSlotClass = (layers: number, handoff: boolean) => {
  if (layers === 1) {
    return "min-w-[132px] max-w-[132px] sm:min-w-[170px] sm:max-w-[170px]";
  }
  if (handoff) {
    return "min-w-[156px] max-w-[156px] sm:min-w-[194px] sm:max-w-[194px]";
  }

  return layers >= 3
    ? "min-w-[208px] max-w-[208px] sm:min-w-[264px] sm:max-w-[264px]"
    : "min-w-[180px] max-w-[180px] sm:min-w-[224px] sm:max-w-[224px]";
};

const NEXT_CHAPTER_HANDOFF_DELAY_MS = 650;

export function StackedContinueCard({
  imagePriority,
  item,
  book,
  disabled,
  onOpen,
}: StackedContinueCardProps) {
  const { t } = useI18n();
  const action = useContinueBookAction(book?.sourceId, onOpen);
  const items =
    (item.stackCount ?? 1) > 1 && item.stackedItems?.length
      ? item.stackedItems.slice(0, 3)
      : [item];
  const isStacked = items.length > 1;
  const isNextChapterHandoff =
    item.stackTransition === "completed_to_next" && items.length === 2;
  const [completedHandoffId, setCompletedHandoffId] = useState<string | null>(
    null,
  );
  const handoffStarted = completedHandoffId === item.id;

  useEffect(() => {
    if (!isNextChapterHandoff) return undefined;

    const timer = window.setTimeout(
      () => setCompletedHandoffId(item.id),
      NEXT_CHAPTER_HANDOFF_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [isNextChapterHandoff, item.id]);

  const frontFanClass =
    !isStacked || (isNextChapterHandoff && handoffStarted)
      ? ""
      : items.length === 3
        ? "-translate-x-2 -rotate-[8deg]"
        : "-translate-x-1 -rotate-[5deg]";
  const hideLabel =
    book && t("navigation:dashboard.continue.hideBook", { title: book.title });

  return (
    <div
      {...action.slotProps}
      className={`group relative isolate flex shrink-0 flex-col ${continueItemSlotClass(items.length, isNextChapterHandoff)}`}
      data-continue-card-layout={isStacked ? "stacked" : "single"}
    >
      <button
        type="button"
        {...action.openProps}
        disabled={disabled || action.saving}
        className="flex w-full flex-1 flex-col text-start disabled:opacity-70"
      >
        <ContinueArtwork
          item={item}
          items={items}
          imagePriority={imagePriority}
          frontFanClass={frontFanClass}
          handoffStarted={handoffStarted}
          hideRevealed={action.revealed}
        />
        <div
          className={`mt-2 min-h-[38px] sm:mt-3 sm:min-h-[44px] ${
            isStacked ? "w-[132px] self-center sm:w-[170px]" : ""
          }`}
          data-continue-card-copy="true"
        >
          <p className="truncate text-xs font-bold text-text-primary sm:text-sm">
            {item.title}
          </p>
          <p className="truncate text-[11px] text-text-muted sm:text-xs">
            {item.subtitle}
          </p>
        </div>
      </button>
      {hideLabel ? (
        // Mirror the front cover's transform, but keep the hit target
        // independent of the open button and its clipped artwork.
        <div
          className={`pointer-events-none absolute inset-x-0 top-0 z-40 mx-auto aspect-[2/3] w-[132px] origin-bottom sm:w-[170px] ${frontFanClass} ${isNextChapterHandoff ? "transition-transform duration-500 ease-out motion-reduce:transition-none" : ""}`}
        >
          <button
            type="button"
            aria-label={hideLabel}
            title={hideLabel}
            disabled={action.saving}
            onClick={action.hide}
            style={{
              opacity: action.revealed ? 1 : 0,
              pointerEvents: action.revealed ? "auto" : "none",
            }}
            className="group/hide absolute end-0 top-0 flex h-10 w-10 items-center justify-center rounded-full transition-[opacity,transform] duration-[150ms,300ms] group-hover:-translate-y-1 focus-visible:outline-none motion-reduce:transition-none"
          >
            <span className="flex size-[26px] items-center justify-center rounded-full border border-surface-card/[0.65] bg-surface-inverse text-text-inverse shadow-soft transition-colors group-hover/hide:bg-action-primary-bgHover group-focus-visible/hide:ring-2 group-focus-visible/hide:ring-focus-ring group-active/hide:opacity-[0.74]">
              <X size={16} strokeWidth={2.5} aria-hidden="true" />
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

function ContinueArtwork({
  item,
  items,
  imagePriority,
  frontFanClass,
  handoffStarted,
  hideRevealed,
}: {
  item: ContinueItem;
  items: ContinueItem[];
  imagePriority?: "high";
  frontFanClass: string;
  handoffStarted: boolean;
  hideRevealed: boolean;
}) {
  const { formatter, t } = useI18n();
  if (items.length === 1) {
    return (
      <CoverCard
        item={item}
        hideCornerBadges={hideRevealed}
        showLoadingSkeleton
        forceAspectClass="aspect-[2/3]"
        imagePriority={imagePriority}
      />
    );
  }

  if (item.stackTransition === "completed_to_next" && items.length === 2) {
    const [completed, next] = items;
    return (
      <div
        className="relative aspect-[2/3] w-[132px] self-center overflow-visible sm:w-[170px]"
        data-handoff-state={handoffStarted ? "next" : "completed"}
        data-testid="stacked-continue-card"
      >
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 z-10 origin-bottom transition-[transform,opacity] duration-500 ease-out motion-reduce:transition-none ${
            handoffStarted
              ? "translate-x-0 rotate-0"
              : "translate-x-1 rotate-[5deg]"
          }`}
          data-continue-handoff-role="next"
          data-continue-stack-layer="back"
        >
          <CoverCard
            item={next}
            hideCornerBadges={hideRevealed}
            showLoadingSkeleton
            forceAspectClass="aspect-[2/3]"
          />
        </div>
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 z-20 origin-bottom transition-[transform,opacity] duration-500 ease-out motion-reduce:transition-none ${
            handoffStarted
              ? "-translate-x-10 -translate-y-5 -rotate-[12deg] opacity-0"
              : `${frontFanClass} opacity-100`
          }`}
          data-continue-handoff-role="completed"
          data-continue-stack-layer="front"
        >
          <CoverCard
            item={completed}
            hideCornerBadges={hideRevealed}
            showLoadingSkeleton
            forceAspectClass="aspect-[2/3]"
            imagePriority={imagePriority}
          />
        </div>

        <span className="absolute bottom-3 left-3 z-30 rounded-full border border-surface-card/40 bg-surface-inverse/80 px-2 py-1 text-[10px] font-extrabold text-text-inverse shadow-soft backdrop-blur-sm">
          {t("navigation:dashboard.continue.nextBadge")}
        </span>
        <span className="sr-only">
          {t("navigation:dashboard.continue.handoff", {
            completed:
              completed.chapterBadge ||
              t("navigation:dashboard.continue.chapterFallback"),
            next:
              next.chapterBadge ||
              t("navigation:dashboard.continue.nextChapterFallback"),
          })}
        </span>
      </div>
    );
  }

  const [front, middle, back] = items;
  const middleFanClass = back ? "" : "translate-x-1 rotate-[5deg]";

  return (
    <div
      className="relative aspect-[2/3] w-[132px] self-center overflow-visible sm:w-[170px]"
      data-testid="stacked-continue-card"
    >
      {back ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 origin-bottom translate-x-2 rotate-[8deg]"
          data-continue-stack-layer="back"
        >
          <CoverCard
            item={back}
            showLoadingSkeleton
            forceAspectClass="aspect-[2/3]"
          />
        </div>
      ) : null}
      {middle ? (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 z-10 origin-bottom ${middleFanClass}`}
          data-continue-stack-layer={back ? "middle" : "back"}
        >
          <CoverCard
            item={middle}
            showLoadingSkeleton
            forceAspectClass="aspect-[2/3]"
          />
        </div>
      ) : null}
      <div
        className={`pointer-events-none absolute inset-0 z-20 origin-bottom ${frontFanClass}`}
        data-continue-stack-layer="front"
      >
        <CoverCard
          item={front}
          hideCornerBadges={hideRevealed}
          showLoadingSkeleton
          forceAspectClass="aspect-[2/3]"
          imagePriority={imagePriority}
        />
      </div>

      <span className="absolute bottom-3 left-3 z-30 rounded-full border border-surface-card/40 bg-surface-inverse/80 px-2 py-1 text-[10px] font-extrabold text-text-inverse shadow-soft backdrop-blur-sm">
        +{(item.stackCount ?? 1) - 1}
      </span>
      <span className="sr-only">
        {t("navigation:dashboard.continue.stackA11y", {
          count: item.stackCount ?? 1,
          formattedCount: formatter.formatNumber(item.stackCount ?? 1),
          title: item.title,
        })}
      </span>
    </div>
  );
}
