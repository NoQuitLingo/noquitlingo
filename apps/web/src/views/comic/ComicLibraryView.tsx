import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronLeft, Images, Loader2 } from "lucide-react";

import { listComics, type ComicCatalogItem } from "../../api/comic";
import AppTopNav from "../../components/layout/AppTopNav";
import { navigateBackOr } from "../../utils/navigation";
import { resolveCoverImageUrl } from "../../utils/mediaUrl";
import {
  backButtonClass,
  CoverArtwork,
  elevatedCardClass,
  titleGlyph,
  withTone,
} from "../navDashboard/coverCard";

const isProblemComic = (item: ComicCatalogItem) => {
  const metadata = item.metadata && typeof item.metadata === "object" ? item.metadata : {};
  return Boolean(metadata.error) || !item.page_count || item.page_count <= 0;
};

export default function ComicLibraryView() {
  const navigate = useNavigate();
  const [items, setItems] = useState<ComicCatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void listComics()
      .then((payload) => {
        if (cancelled) return;
        setItems(Array.isArray(payload.items) ? payload.items : []);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load comics");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const readableCount = useMemo(
    () => items.filter((item) => !isProblemComic(item)).length,
    [items],
  );

  return (
    <div className="h-safe-viewport overflow-hidden bg-bg-base text-text-primary flex flex-col">
      <AppTopNav activeTab="home" onHomeClick={() => navigate("/nav")} />
      <main className="relative flex-1 min-h-0 overflow-y-auto overscroll-y-contain">
        <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-bg-elevated via-bg-surface to-bg-base" />
        <div className="relative z-10 mx-auto w-full max-w-6xl px-5 py-8 lg:px-10">
          <button
            type="button"
            onClick={() => navigateBackOr(navigate, "/nav?collection=visual-reading")}
            className={`${backButtonClass} mb-6`}
          >
            <ChevronLeft className="h-4 w-4" />
            <span>Back</span>
          </button>

          <div className="mb-8">
            <p className="mb-3 inline-flex items-center gap-2 rounded-full border border-border-default bg-bg-elevated px-3 py-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
              <Images className="h-3.5 w-3.5" />
              Visual Reading
            </p>
            <h1 className="text-3xl font-bold tracking-tight text-text-primary lg:text-5xl">
              Local comics
            </h1>
            <p className="mt-2 max-w-2xl text-text-muted">
              Image-based stories and comics with saved page progress.
            </p>
          </div>

          {loading ? (
            <div className="flex items-center gap-3 rounded-2xl border border-border-default bg-bg-surface/95 p-4 text-sm text-text-muted shadow-xl backdrop-blur-xl">
              <Loader2 className="h-4 w-4 animate-spin text-accent-primary" />
              Loading comics...
            </div>
          ) : error ? (
            <div className={`${elevatedCardClass} max-w-lg p-5`}>
              <p className="text-sm font-semibold text-text-primary">
                Comic catalog unavailable
              </p>
              <p className="mt-1 text-sm text-text-muted">{error}</p>
            </div>
          ) : items.length === 0 ? (
            <div className={`${elevatedCardClass} max-w-xl rounded-[2rem] p-6`}>
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-primary/10 text-accent-primary">
                <Images className="h-6 w-6" />
              </div>
              <p className="text-base font-bold text-text-primary">
                Add local ZIP or CBZ comics to start visual reading.
              </p>
              <p className="mt-2 text-sm leading-relaxed text-text-muted">
                LumoraLingo will save your page progress across sessions.
              </p>
            </div>
          ) : (
            <>
              <p className="mb-4 text-sm font-semibold text-text-muted">
                {readableCount} readable, {items.length - readableCount} needing attention
              </p>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                {items.map((item, index) => {
                  const id = item.id || item.filename || `comic-${index}`;
                  const title = item.title || item.filename || "Untitled comic";
                  const problem = isProblemComic(item);
                  const metadata = item.metadata && typeof item.metadata === "object" ? item.metadata : {};
                  const coverUrl = resolveCoverImageUrl(item.thumbnail_url);
                  const content = (
                    <>
                      <div className={`relative aspect-[2/3] overflow-hidden rounded-xl border border-border-default bg-gradient-to-br ${withTone(index)} shadow-sm transition-all duration-300 group-hover:-translate-y-1 group-hover:shadow-lg`}>
                        {coverUrl ? (
                          <CoverArtwork
                            src={coverUrl}
                            className="absolute inset-0 h-full w-full object-cover"
                          />
                        ) : (
                          <div className="absolute inset-0 bg-[radial-gradient(circle_at_18%_14%,rgb(var(--color-bg-surface-rgb)/0.52),transparent_45%),radial-gradient(circle_at_82%_82%,rgb(var(--color-bg-surface-rgb)/0.32),transparent_42%)]" />
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-bg-overlay/30 via-transparent to-bg-elevated/35" />
                        <div className="absolute left-2 top-2 rounded-full border border-border-default bg-bg-surface/95 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-text-primary">
                          {problem ? "Unreadable" : item.format || "Comic"}
                        </div>
                        <div className="absolute inset-x-3 bottom-3 flex items-end justify-between text-text-inverse">
                          <span className="text-2xl font-bold tracking-tight">
                            {titleGlyph(title)}
                          </span>
                          {!problem ? (
                            <span className="rounded-full bg-accent-primary/35 px-2 py-1 text-[10px] font-semibold backdrop-blur-sm">
                              {item.page_count} pages
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="mt-3 min-h-[60px]">
                        <p className="line-clamp-2 text-xs font-bold leading-snug text-text-primary sm:text-sm">
                          {title}
                        </p>
                        <p className="line-clamp-2 text-[11px] text-text-muted sm:text-xs">
                          {problem
                            ? String(metadata.error || "Unreadable archive")
                            : `${(item.format || "comic").toUpperCase()} comic`}
                        </p>
                      </div>
                    </>
                  );

                  return problem ? (
                    <div key={id} className="group text-left opacity-90">
                      {content}
                    </div>
                  ) : (
                    <button
                      key={id}
                      type="button"
                      onClick={() => navigate(`/comic/${encodeURIComponent(id)}`)}
                      className="group text-left"
                    >
                      {content}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
