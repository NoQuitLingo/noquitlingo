import { useI18n } from "@lumoralingo/i18n/react";
import { useEffect, useState } from "react";

import { CoverCard } from "./coverCard";
import type { ContinueItem } from "./types";

interface StackedContinueCardProps {
  imagePriority?: "high";
  item: ContinueItem;
}

const visibleStackItems = (item: ContinueItem): ContinueItem[] =>
  item.stackedItems?.length ? item.stackedItems.slice(0, 3) : [item];

const NEXT_CHAPTER_HANDOFF_DELAY_MS = 650;

export function StackedContinueCard({
  imagePriority,
  item,
}: StackedContinueCardProps) {
  const { formatter, t } = useI18n();
  const items = visibleStackItems(item);
  const isStacked = (item.stackCount ?? 1) > 1 && items.length > 1;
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

  if (!isStacked) {
    return (
      <CoverCard
        item={item}
        showLoadingSkeleton
        forceAspectClass="aspect-[2/3]"
        imagePriority={imagePriority}
      />
    );
  }

  if (isNextChapterHandoff) {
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
            showLoadingSkeleton
            forceAspectClass="aspect-[2/3]"
          />
        </div>
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 z-20 origin-bottom transition-[transform,opacity] duration-500 ease-out motion-reduce:transition-none ${
            handoffStarted
              ? "-translate-x-10 -translate-y-5 -rotate-[12deg] opacity-0"
              : "-translate-x-1 -rotate-[5deg] opacity-100"
          }`}
          data-continue-handoff-role="completed"
          data-continue-stack-layer="front"
        >
          <CoverCard
            item={completed}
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
  const frontFanClass = back
    ? "-translate-x-2 -rotate-[8deg]"
    : "-translate-x-1 -rotate-[5deg]";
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
