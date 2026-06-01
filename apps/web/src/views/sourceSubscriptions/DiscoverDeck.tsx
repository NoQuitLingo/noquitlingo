import { BookOpen, Check, Loader2, Mic, Headphones } from "lucide-react";
import type {
  MouseEventHandler,
  RefObject,
  TouchEventHandler,
  UIEventHandler,
  WheelEventHandler,
} from "react";
import {
  type SourceDiscoverItem,
  type SourceSubscriptionItem,
} from "@lumoralingo/api";
import { resolveListCoverImageUrl } from "../../utils/coverResource";

const getBookAccent = (seed: string) => {
  const n = seed.split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const variants = [
    "from-action-primary-bg/90 to-action-secondary-bg/75",
    "from-action-secondary-bg/90 to-status-info-fg/75",
    "from-status-success-fg/90 to-action-primary-bg/70",
    "from-status-warning-fg/90 to-action-primary-bg/70",
    "from-status-info-fg/85 to-action-secondary-bg/80",
  ];
  return variants[n % variants.length];
};

const getBookMonogram = (title: string) => {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "BK";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] ?? "B"}${words[1][0] ?? "K"}`.toUpperCase();
};

const formatModeLabel = (mode: string) => {
  if (mode === "sentence_study") return "Sentence Study";
  return mode.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
};

const getModeIcon = (mode: string) => {
  const key = mode.toLowerCase();
  if (
    key.includes("listen") ||
    key.includes("audio") ||
    key.includes("podcast")
  ) {
    return Headphones;
  }
  if (
    key.includes("voice") ||
    key.includes("speak") ||
    key.includes("conversation") ||
    key.includes("roleplay")
  ) {
    return Mic;
  }
  return BookOpen;
};

const formatSourceTypeLabel = (
  sourceType: SourceDiscoverItem["source_type"],
) => {
  if (sourceType === "reading") return "Reading";
  if (sourceType === "podcast") return "Podcast";
  return "Audiobook";
};

interface DiscoverDeckProps {
  filteredDiscoverItems: SourceDiscoverItem[];
  loopedDiscoverItems: SourceDiscoverItem[];
  discoverDeckRef: RefObject<HTMLDivElement | null>;
  handleDiscoverDeckScroll: UIEventHandler<HTMLDivElement>;
  handleDiscoverDeckWheel: WheelEventHandler<HTMLDivElement>;
  handleDiscoverDeckMouseDown: MouseEventHandler<HTMLDivElement>;
  handleDiscoverDeckTouchStart: TouchEventHandler<HTMLDivElement>;
  isMobileDiscoverLayout: boolean;
  subscriptionBySourceId: Map<string, SourceSubscriptionItem>;
  subscribedSourceIds: Set<string>;
  pendingSubscribeSourceId: string | null;
  pendingUnsubscribeSubscriptionId: number | null;
  handleSubscribe: (sourceId: string) => void | Promise<void>;
  handleUnsubscribe: (subscriptionId: number) => void | Promise<void>;
  discoverItemCountBySourceId: Record<string, number | null>;
  discoverPreviewCoversBySourceId: Record<string, string[]>;
}

export default function DiscoverDeck({
  filteredDiscoverItems,
  loopedDiscoverItems,
  discoverDeckRef,
  handleDiscoverDeckScroll,
  handleDiscoverDeckWheel,
  handleDiscoverDeckMouseDown,
  handleDiscoverDeckTouchStart,
  isMobileDiscoverLayout,
  subscriptionBySourceId,
  subscribedSourceIds,
  pendingSubscribeSourceId,
  pendingUnsubscribeSubscriptionId,
  handleSubscribe,
  handleUnsubscribe,
  discoverItemCountBySourceId,
  discoverPreviewCoversBySourceId,
}: DiscoverDeckProps) {
  if (filteredDiscoverItems.length <= 0) {
    return (
      <div className="flex h-full min-h-0 items-center rounded-[1.2rem] border border-dashed border-border-default bg-surface-card/75 p-4 text-sm text-text-muted">
        No sources in this category.
      </div>
    );
  }

  return (
    <div className="relative h-full min-h-0">
      <div
        ref={discoverDeckRef}
        onScroll={handleDiscoverDeckScroll}
        onWheel={handleDiscoverDeckWheel}
        onMouseDown={handleDiscoverDeckMouseDown}
        onTouchStart={handleDiscoverDeckTouchStart}
        onDragStart={(event) => event.preventDefault()}
        className={`no-scrollbar flex h-full min-h-0 gap-4 ${
          isMobileDiscoverLayout
            ? "touch-pan-y flex-col overflow-y-auto overflow-x-hidden overscroll-y-contain px-1 py-1"
            : "scroll-auto items-center overflow-x-auto overflow-y-hidden overscroll-x-contain px-2 cursor-grab select-none"
        }`}
      >
        {loopedDiscoverItems.map((item, loopIndex) => {
          const linkedSubscription = subscriptionBySourceId.get(item.source_id);
          const subscribed = subscribedSourceIds.has(item.source_id);
          const canUnsubscribe = Boolean(linkedSubscription);
          const isSubscribePending =
            pendingSubscribeSourceId === item.source_id;
          const isUnsubscribePending =
            linkedSubscription !== undefined &&
            pendingUnsubscribeSubscriptionId !== null &&
            pendingUnsubscribeSubscriptionId ===
              linkedSubscription.subscription_id;
          const isActionBusy = isSubscribePending || isUnsubscribePending;
          const modeOptions = (item.supports || []).filter(
            (mode) => mode && mode !== item.source_type,
          );
          const displayModes = [item.source_type, ...modeOptions]
            .filter((mode, index, list) => list.indexOf(mode) === index)
            .slice(0, 3);
          const bookCount = discoverItemCountBySourceId[item.source_id];
          const bookCountLabel =
            typeof bookCount === "number"
              ? bookCount.toLocaleString()
              : bookCount === undefined
                ? "..."
                : "--";
          const stackCoverClasses = [
            "h-[4.5rem] w-[3.75rem] -translate-x-[120%] top-6 -rotate-[11deg]",
            "h-[5rem] w-[4.25rem] -translate-x-1/2 top-4 z-10",
            "h-[4.5rem] w-[3.75rem] translate-x-[20%] top-6 rotate-[11deg]",
          ] as const;
          const previewCovers =
            discoverPreviewCoversBySourceId[item.source_id] ?? [];
          const primaryCover = resolveListCoverImageUrl(item);
          const coverImages =
            previewCovers.length > 0
              ? previewCovers.slice(0, 3)
              : primaryCover
                ? [primaryCover]
                : [];
          const SourceTypeIcon = getModeIcon(item.source_type);
          const sourceTypeTone =
            item.source_type === "podcast"
              ? "from-action-secondary-bg/20 via-action-primary-bg/10 to-status-info-fg/20"
              : item.source_type === "audiobook"
                ? "from-status-warning-fg/25 via-action-primary-bg/10 to-action-secondary-bg/20"
                : "from-action-primary-bg/20 via-surface-card/20 to-status-success-fg/15";

          return (
            <article
              key={`${item.source_id}-${loopIndex}`}
              data-discover-loop-card="true"
              className={`shrink-0 ${
                isMobileDiscoverLayout
                  ? "h-[25.5rem] max-h-full w-[min(86vw,20rem)] self-center"
                  : "h-[min(100%,26.5rem)] w-[min(48vw,19.75rem)] max-w-[19.75rem]"
              }`}
            >
              <div className="relative flex h-full flex-col overflow-hidden rounded-[1.35rem] border border-border-default/70 bg-surface-raised/95 p-5 shadow-xl md:p-6">
                <div
                  className={`pointer-events-none absolute inset-x-0 top-0 h-24 bg-gradient-to-br ${sourceTypeTone}`}
                />

                <div className="relative z-10 flex items-center justify-between text-[11px] font-semibold text-text-muted">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-border-default bg-surface-canvas/90 px-2.5 py-1">
                    <SourceTypeIcon className="h-3.5 w-3.5" />
                    {formatSourceTypeLabel(item.source_type)}
                  </span>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-border-default bg-surface-canvas/92 px-2.5 py-1 tabular-nums text-text-secondary">
                    <BookOpen className="h-3.5 w-3.5" />
                    {bookCountLabel}
                  </span>
                </div>

                <div className="relative z-10 mt-4 text-center">
                  <h3 className="line-clamp-3 text-balance px-2 text-[1.2rem] font-semibold leading-snug text-text-primary md:text-[1.34rem]">
                    {item.title}
                  </h3>
                  <p className="mt-2 line-clamp-2 px-2 text-sm text-text-muted">
                    {item.summary || "No summary available."}
                  </p>
                </div>

                <div className="relative z-10 mt-5 flex items-start justify-center gap-5">
                  {displayModes.map((mode) => {
                    const ModeIcon = getModeIcon(mode);
                    return (
                      <div
                        key={`${item.source_id}-${mode}`}
                        className="flex min-w-[4.6rem] flex-col items-center gap-1 text-center"
                      >
                        <ModeIcon className="h-5 w-5 text-text-secondary" />
                        <span className="line-clamp-1 text-[11px] font-medium text-text-secondary">
                          {formatModeLabel(mode)}
                        </span>
                      </div>
                    );
                  })}
                </div>

                <div className="relative z-10 mt-5">
                  <button
                    type="button"
                    disabled={isActionBusy || (subscribed && !canUnsubscribe)}
                    onClick={() => {
                      if (subscribed) {
                        if (!canUnsubscribe) {
                          return;
                        }
                        void handleUnsubscribe(
                          linkedSubscription?.subscription_id ?? 0,
                        );
                        return;
                      }
                      void handleSubscribe(item.source_id);
                    }}
                    className={`inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                      subscribed
                        ? "border border-border-default bg-surface-canvas/85 text-text-secondary hover:bg-surface-card"
                        : "bg-action-primary-bg text-text-inverse hover:bg-action-primary-bg/90"
                    }`}
                    title={
                      subscribed && canUnsubscribe
                        ? "Click to unsubscribe"
                        : undefined
                    }
                  >
                    {isActionBusy ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : subscribed ? (
                      <Check className="h-4 w-4 text-action-primary-bg" />
                    ) : null}
                    {subscribed ? "Subscribed" : "Subscribe"}
                  </button>
                </div>

                <div className="relative z-10 mt-auto pt-4">
                  <div className="relative mx-auto h-[6.2rem] w-[15rem] overflow-hidden">
                    {stackCoverClasses.map((coverClass, coverIndex) => {
                      const coverTitle =
                        coverIndex === 0
                          ? item.title
                          : `${item.title} ${coverIndex + 1}`;
                      const tone = getBookAccent(
                        `${item.source_id}-${coverIndex}`,
                      );
                      const imageUrl = coverImages[coverIndex];
                      return (
                        <div
                          key={`${item.source_id}-stack-${coverIndex}`}
                          className={`absolute left-1/2 overflow-hidden rounded-lg border border-bg-surface/70 shadow-md ${coverClass} ${
                            imageUrl
                              ? "bg-surface-card"
                              : `bg-gradient-to-br ${tone}`
                          }`}
                          style={{
                            zIndex: coverIndex + 1,
                            opacity: coverIndex === 1 ? 1 : 0.92,
                          }}
                        >
                          {imageUrl ? (
                            <img
                              src={imageUrl}
                              alt=""
                              draggable={false}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <>
                              <div className="absolute inset-0 bg-[radial-gradient(circle_at_18%_14%,rgb(var(--color-surface-card-rgb)/0.5),transparent_48%),radial-gradient(circle_at_82%_82%,rgb(var(--color-surface-card-rgb)/0.28),transparent_45%)]" />
                              <div className="absolute inset-x-1.5 top-1.5 rounded border border-border-default/60 bg-surface-card/80 px-1 py-1">
                                <p className="line-clamp-2 text-[7px] font-bold leading-tight text-text-primary">
                                  {coverTitle}
                                </p>
                              </div>
                            </>
                          )}
                          <div className="absolute inset-0 bg-gradient-to-t from-surface-inverse/25 via-transparent to-transparent" />
                          <span className="absolute bottom-1.5 left-1.5 text-[10px] font-bold uppercase tracking-wide text-text-inverse/95">
                            {getBookMonogram(coverTitle)}
                          </span>
                        </div>
                      );
                    })}
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-surface-raised/95 to-transparent" />
                  </div>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
