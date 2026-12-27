import { useI18n } from "@noquitlingo/i18n/react";
import { useStagedPreview } from "@noquitlingo/shared";
import { useId } from "react";
import { getWebClientCache } from "../../lib/webClientCache";
import { CoverCard } from "./coverCard";
import type { SourceCard } from "./types";
import "./homePreviewCard.css";

const identity = (source: SourceCard) =>
  JSON.stringify([source.id, source.coverImage]);

export function HomePreviewCard({
  source,
  onOpen,
}: {
  source: SourceCard;
  onOpen: (source: SourceCard) => void;
}) {
  const { t } = useI18n();
  const authorId = useId();
  const podcastChannel = t("navigation:dashboard.source.podcastChannel");
  const { data, actions } = useStagedPreview(
    source,
    identity(source),
    getWebClientCache().getScope(),
  );
  const layers = data.pending ? [data.shown, data.pending] : [data.shown];
  return (
    <div className="relative w-[104px] shrink-0 sm:w-[128px]">
      {layers.map((item) => {
        const pending = identity(item) !== data.shownIdentity;
        const subtitle = item.subtitle?.trim();
        const isPodcast = item.sourceType === "podcast";
        const author =
          item.sourceType === "epub" ||
          item.sourceType === "pdf" ||
          item.sourceType === "audiobook" ||
          (isPodcast &&
            subtitle !== "Podcast channel" &&
            subtitle !== podcastChannel)
            ? subtitle
            : undefined;
        const descriptionId = pending ? `${authorId}-pending` : authorId;
        return (
          <button
            key={identity(item)}
            type="button"
            onClick={() => onOpen(item)}
            disabled={pending || data.transitioning || item.isProblem}
            aria-hidden={pending || undefined}
            tabIndex={pending ? -1 : undefined}
            className={`group/source block w-full text-start disabled:cursor-not-allowed ${pending ? "pointer-events-none absolute inset-0 opacity-0" : ""} ${item.isProblem ? "opacity-70" : ""} ${data.transitioning ? (pending ? "home-preview-enter" : "home-preview-leave") : ""}`}
            onAnimationEnd={
              pending && data.transitioning
                ? (event) => {
                    if (
                      event.target === event.currentTarget &&
                      event.animationName === "home-preview-enter"
                    ) {
                      actions.complete();
                    }
                  }
                : undefined
            }
            aria-label={item.title}
            aria-describedby={author ? descriptionId : undefined}
          >
            <CoverCard
              item={
                author
                  ? { ...item, subtitle: isPodcast ? podcastChannel : "" }
                  : item
              }
              showLoadingSkeleton
              hideIllustratedTypeBadge={
                (isPodcast && item.collectionId === "podcast") ||
                (item.sourceType === "comic" &&
                  item.collectionId === "visual-reading")
              }
              forceAspectClass="aspect-[2/3]"
              onCoverReady={pending ? actions.ready : actions.shownReady}
            />
            <p className="mt-2 truncate text-xs font-semibold text-text-primary">
              {item.title}
            </p>
            {author ? (
              <p
                id={descriptionId}
                className="mt-0.5 truncate text-[11px] text-text-muted"
              >
                {author}
              </p>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
