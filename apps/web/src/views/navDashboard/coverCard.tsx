import { useI18n } from "@noquitlingo/i18n/react";
import { useEffect, useState, type SyntheticEvent } from "react";

import PodcastArtworkImage from "../../components/podcast/PodcastArtworkImage";
import CachedImage from "../../components/CachedImage";
import { CoverRevealPlaceholder } from "../../components/ui/CoverRevealPlaceholder";
import "./coverCard.css";

interface CoverCardItem {
  id?: string;
  itemId?: string;
  collectionId?: string;
  summary?: string;
  stat?: string;
  actionText?: string;
  path?: string;
  sourceCollectionId?: string;
  sourceId?: string;
  title: string;
  subtitle: string;
  coverGlyph: string;
  coverTone: string;
  coverImage?: string;
  type?: string;
  sourceType?: string;
  showTypeLabel?: boolean;
  modeBadge?: string;
  chapterBadge?: string;
  progress?: number;
  isProblem?: boolean;
  problemLabel?: string;
}

const colorTones = [
  "from-action-primary-bg/20 via-action-secondary-bg/20 to-status-info-fg/20",
  "from-status-warning-fg/25 via-action-primary-bg/12 to-status-info-fg/20",
  "from-status-success-fg/25 via-action-primary-bg/10 to-action-secondary-bg/18",
  "from-status-info-fg/24 via-action-secondary-bg/16 to-action-primary-bg/15",
  "from-action-secondary-bg/24 via-action-primary-bg/14 to-status-warning-fg/16",
];

const safeTitle = (value: unknown, fallback = "Untitled") => {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
};

export const titleGlyph = (value: unknown) => {
  const trimmed = safeTitle(value, "EN");
  if (!trimmed) return "EN";
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0] || "E"}${parts[1][0] || "N"}`.toUpperCase();
};

export const withTone = (index: number) =>
  colorTones[index % colorTones.length];

const isAudiobookItem = (item: CoverCardItem) => {
  if (item.sourceType) {
    return item.sourceType === "audiobook";
  }
  return item.type?.toLowerCase() === "audiobook";
};

export const backButtonClass =
  "inline-flex items-center gap-2 rounded-full border border-border bg-surface-card px-4 py-2 text-sm font-semibold text-text-primary shadow-soft backdrop-blur-xl transition hover:bg-surface-raisedHover";

export const elevatedCardClass =
  "rounded-2xl border border-border bg-surface-card/95 shadow-card backdrop-blur-xl";

const normalCoverBadgeClass =
  "inline-flex items-center rounded-full border border-border-default/70 bg-surface-card/85 px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-text-primary backdrop-blur-sm";

const sanitizeCoverUrl = (src: string) => src.replaceAll('"', "%22");

export const CoverArtwork = ({
  src,
  alt = "",
  className,
  loading = "lazy",
  fetchPriority,
  queued = false,
  onReady,
  onUnavailable,
  onRevisionChanged,
}: {
  src: string;
  alt?: string;
  className: string;
  loading?: "eager" | "lazy";
  fetchPriority?: "auto" | "high" | "low";
  queued?: boolean;
  onReady?: () => void;
  onUnavailable?: () => void;
  onRevisionChanged?: () => void;
}) => {
  const imageProps = {
    src: sanitizeCoverUrl(src),
    alt,
    loading,
    fetchPriority,
    decoding: "async" as const,
    referrerPolicy: "no-referrer" as const,
    draggable: false,
    className,
    onUnavailable,
    onLoad: onReady
      ? (event: SyntheticEvent<HTMLImageElement>) => {
          const image = event.currentTarget;
          // A completed download may still be waiting for async decoding.
          // Keep the old card through that final gap too.
          if (typeof image.decode === "function") {
            void image.decode().then(onReady, () => undefined);
          } else {
            onReady();
          }
        }
      : undefined,
  };

  return queued ? (
    <PodcastArtworkImage {...imageProps} />
  ) : (
    <CachedImage {...imageProps} onRevisionChanged={onRevisionChanged} />
  );
};

export const CoverCard = ({
  item,
  forceAspectClass,
  imagePriority,
  onCoverReady,
  onCoverRevisionChanged,
  showLoadingSkeleton = false,
  revealOnLoad = false,
  hideIllustratedTypeBadge = false,
  hideCornerBadges = false,
}: {
  item: CoverCardItem;
  forceAspectClass?: string;
  imagePriority?: "high";
  onCoverReady?: () => void;
  onCoverRevisionChanged?: () => void;
  showLoadingSkeleton?: boolean;
  revealOnLoad?: boolean;
  hideIllustratedTypeBadge?: boolean;
  hideCornerBadges?: boolean;
}) => {
  const { formatter, t } = useI18n();
  const isPodcast =
    item.sourceType === "podcast" || item.sourceCollectionId === "podcast";
  const label =
    item.type ||
    item.sourceType?.toUpperCase() ||
    t("navigation:dashboard.source.generic");
  const coverImage = item.coverImage;
  const coverIdentity = JSON.stringify([item.id, item.itemId, coverImage]);
  const [unavailableCover, setUnavailableCover] = useState<string | null>(null);
  const coverUnavailable = unavailableCover === coverIdentity;
  useEffect(() => {
    if (!coverImage || coverUnavailable) onCoverReady?.();
  }, [coverImage, coverUnavailable, onCoverReady]);
  const isAudiobook = isAudiobookItem(item);
  const useAudiobookMockCover =
    (!coverImage || coverUnavailable) && isAudiobook;
  const itemTitle = safeTitle(
    item.title,
    t("navigation:dashboard.source.untitled"),
  );
  const itemSubtitle = safeTitle(
    item.subtitle,
    t("navigation:dashboard.source.learningSource"),
  );
  const aspectClass =
    forceAspectClass || (isPodcast ? "aspect-square" : "aspect-[2/3]");
  const progressLabel =
    typeof item.progress === "number"
      ? formatter.formatNumber(item.progress, {
          maximumFractionDigits: Number.isInteger(item.progress) ? 0 : 1,
        })
      : null;
  const problemLabel = item.isProblem
    ? item.problemLabel || t("navigation:dashboard.source.failed")
    : null;

  return (
    <div
      className={`${revealOnLoad ? "cover-reveal-boundary" : showLoadingSkeleton ? "cover-loading-boundary" : ""} relative w-full ${aspectClass} overflow-hidden rounded-xl border border-border-default bg-gradient-to-br ${item.coverTone} shadow-soft transition-all duration-300 group-hover:-translate-y-1 group-hover:shadow-card`}
    >
      {showLoadingSkeleton &&
      !revealOnLoad &&
      coverImage &&
      !coverUnavailable ? (
        <div
          data-cover-loading-skeleton="true"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10 overflow-hidden bg-surface-card"
        >
          <div
            className={`absolute inset-0 bg-gradient-to-br ${item.coverTone}`}
          />
          <div className="absolute inset-0 -translate-x-full animate-skeleton-shimmer bg-gradient-to-r from-transparent via-surface-raised/80 to-transparent" />
          <div className="absolute left-2 top-2 h-4 w-12 animate-pulse rounded-full bg-surface-raised" />
        </div>
      ) : null}
      {coverImage ? (
        <CoverArtwork
          key={coverIdentity}
          src={coverImage}
          className="absolute inset-0 h-full w-full object-cover"
          loading={imagePriority === "high" ? "eager" : "lazy"}
          fetchPriority={imagePriority}
          queued={isPodcast}
          onReady={() => {
            setUnavailableCover(null);
            onCoverReady?.();
          }}
          onUnavailable={() => setUnavailableCover(coverIdentity)}
          onRevisionChanged={onCoverRevisionChanged}
        />
      ) : null}
      {useAudiobookMockCover ? (
        <>
          <div className="absolute inset-0 bg-[linear-gradient(145deg,rgb(var(--color-status-warning-fg-rgb)/0.26)_0%,rgb(var(--color-surface-card-rgb)/0.94)_42%,rgb(var(--color-action-primary-bg-rgb)/0.22)_100%)]" />
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_24%_16%,rgb(var(--color-surface-card-rgb)/0.34),transparent_44%),linear-gradient(180deg,rgb(var(--color-status-warning-fg-rgb)/0.15)_0%,rgb(var(--color-surface-card-rgb)/0.01)_46%,rgb(var(--color-action-primary-bg-rgb)/0.13)_100%)]" />
          <div className="absolute inset-x-[11%] top-[17%] bottom-[13%] flex flex-col items-center justify-center overflow-hidden text-center">
            <div className="w-full max-w-full">
              <p className="line-clamp-3 break-words [overflow-wrap:anywhere] font-serif text-[14px] font-semibold leading-[1.2] tracking-[0.02em] text-text-primary drop-shadow-[0_1px_0_rgb(var(--color-surface-card-rgb)/0.3)]">
                {itemTitle}
              </p>
              <p className="mt-2 line-clamp-1 break-words [overflow-wrap:anywhere] text-[8px] font-medium uppercase tracking-[0.14em] text-text-secondary/90">
                {itemSubtitle}
              </p>
            </div>
          </div>
        </>
      ) : !coverImage || coverUnavailable ? (
        <>
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_18%_14%,rgb(var(--color-surface-card-rgb)/0.52),transparent_45%),radial-gradient(circle_at_82%_82%,rgb(var(--color-surface-card-rgb)/0.32),transparent_42%)]" />
          <div className="absolute inset-x-2 top-8 rounded-lg border border-border-default/55 bg-surface-card/82 p-2.5 backdrop-blur-sm">
            <p className="line-clamp-2 text-[11px] font-bold leading-tight text-text-primary">
              {itemTitle}
            </p>
            <p className="mt-1 line-clamp-1 text-[9px] font-medium uppercase tracking-wide text-text-muted">
              {itemSubtitle}
            </p>
          </div>
        </>
      ) : null}
      {revealOnLoad ? <CoverRevealPlaceholder /> : null}
      <div className="absolute inset-0 bg-gradient-to-t from-surface-inverse/35 via-transparent to-surface-raised/35" />
      <div className="absolute inset-x-2 top-2 flex items-start justify-between gap-2">
        {item.showTypeLabel === false ||
        (item.collectionId === "audiobook" && isAudiobook) ||
        (hideIllustratedTypeBadge && coverImage && !coverUnavailable) ? (
          <span />
        ) : (
          <div className={normalCoverBadgeClass}>{label}</div>
        )}
        {problemLabel || item.modeBadge || item.chapterBadge ? (
          <div
            className={
              hideCornerBadges
                ? "sr-only"
                : "flex flex-wrap items-center justify-end gap-1"
            }
          >
            {problemLabel ? (
              <span className="inline-flex items-center rounded-full border border-status-warning-fg/55 bg-status-warning-fg px-2 py-0.5 text-[9px] font-black uppercase tracking-wider text-text-inverse shadow-soft backdrop-blur-sm">
                FAILED
              </span>
            ) : null}
            {item.modeBadge ? (
              <span className={normalCoverBadgeClass}>{item.modeBadge}</span>
            ) : null}
            {item.chapterBadge ? (
              <span className={normalCoverBadgeClass}>{item.chapterBadge}</span>
            ) : null}
          </div>
        ) : null}
      </div>
      {typeof item.progress === "number" ? (
        <div className="absolute inset-x-3 bottom-3 flex justify-end">
          <span className="rounded-full bg-surface-card/85 px-2 py-1 text-[10px] font-semibold text-text-primary backdrop-blur-sm">
            {`${progressLabel}%`}
          </span>
        </div>
      ) : null}
      {typeof item.progress === "number" ? (
        <div className="absolute bottom-0 left-0 h-1.5 w-full bg-surface-raised/70">
          <div
            className="h-full bg-action-primary-bg"
            style={{ width: `${item.progress}%` }}
          />
        </div>
      ) : null}
    </div>
  );
};
