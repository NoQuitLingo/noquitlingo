import { useStagedPreview } from "@lumoralingo/shared";
import { getWebClientCache } from "../../lib/webClientCache";
import { CoverCard } from "./coverCard";
import type { SourceCard } from "./types";

const identity = (source: SourceCard) =>
  JSON.stringify([source.id, source.coverImage]);

export function HomePreviewCard({
  source,
  onOpen,
}: {
  source: SourceCard;
  onOpen: (source: SourceCard) => void;
}) {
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
        return (
          <button
            key={identity(item)}
            type="button"
            onClick={() => onOpen(item)}
            disabled={pending || item.isProblem}
            aria-hidden={pending || undefined}
            tabIndex={pending ? -1 : undefined}
            className={`group/source w-full text-start disabled:cursor-not-allowed ${pending ? "pointer-events-none absolute inset-0 opacity-0" : "disabled:opacity-70"}`}
            aria-label={item.title}
          >
            <CoverCard
              item={item}
              forceAspectClass="aspect-[2/3]"
              onCoverReady={pending ? actions.ready : undefined}
            />
            <p className="mt-2 truncate text-xs font-semibold text-text-primary">
              {item.title}
            </p>
          </button>
        );
      })}
    </div>
  );
}
