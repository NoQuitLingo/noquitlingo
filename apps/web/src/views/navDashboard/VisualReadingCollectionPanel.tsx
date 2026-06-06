import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Images } from "lucide-react";

import { getComicCatalog } from "../../api/navDashboard";
import { visualReadingCollectionRenderer } from "./collectionRenderers";
import { CollectionSourceGrid } from "./CollectionSourceGrid";
import { elevatedCardClass } from "./coverCard";
import { buildComicSourceCards } from "./sourceCards";
import { findSourceCardById } from "./sourceLookup";
import { buildSourceModes } from "./sourceModes";
import { SourceDetailPanel } from "./SourceDetailPanel";
import type { ComicCatalogItem, SourceCard } from "./types";

export function VisualReadingCollectionPanel({
  collectionDescription,
  collectionTitle,
  onBack,
  onNavigateMode,
  onOpenSource,
  sourceId,
}: {
  collectionDescription: string;
  collectionTitle: string;
  onBack: () => void;
  onNavigateMode: (path: string) => void;
  onOpenSource: (source: SourceCard) => void;
  sourceId: string | null;
}) {
  const [comicCatalog, setComicCatalog] = useState<ComicCatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestVersionRef = useRef(0);

  const loadData = useCallback(async (options?: { force?: boolean }) => {
    if (loaded && options?.force !== true) {
      return;
    }

    setLoading(true);
    setError(null);
    const requestVersion = ++requestVersionRef.current;

    try {
      const catalogResp = await getComicCatalog();
      if (requestVersion !== requestVersionRef.current) return;
      setComicCatalog(
        Array.isArray(catalogResp?.items)
          ? (catalogResp.items as ComicCatalogItem[])
          : [],
      );
      setLoaded(true);
    } catch (e: unknown) {
      if (requestVersion !== requestVersionRef.current) return;
      setError(e instanceof Error ? e.message : "Failed to load sources");
    } finally {
      if (requestVersion === requestVersionRef.current) {
        setLoading(false);
      }
    }
  }, [loaded]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const sources = useMemo(
    () => buildComicSourceCards(comicCatalog),
    [comicCatalog],
  );
  const activeSource = useMemo(
    () => findSourceCardById(sources, sourceId),
    [sourceId, sources],
  );
  const sourceModes = useMemo(
    () => buildSourceModes({ activeSource, epubDetails: {} }),
    [activeSource],
  );

  if (sourceId) {
    return (
      <SourceDetailPanel
        activeSource={activeSource}
        collectionTitle={collectionTitle}
        error={error}
        LoadingSkeleton={visualReadingCollectionRenderer.LoadingSkeleton}
        loading={loading}
        onBack={onBack}
        onNavigateMode={onNavigateMode}
        onRetry={() => void loadData({ force: true })}
        sourceModes={sourceModes}
        sourcesLoaded={loaded}
      />
    );
  }

  return (
    <CollectionSourceGrid
      collectionDescription={collectionDescription}
      collectionTitle={collectionTitle}
      emptyContent={
        <div className={`${elevatedCardClass} max-w-xl rounded-[2rem] p-6`}>
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-action-primary-bg/10 text-action-primary-bg">
            <Images className="h-6 w-6" />
          </div>
          <p className="text-base font-bold text-text-primary">
            Add local comics to start visual reading.
          </p>
          <p className="mt-2 text-sm leading-relaxed text-text-muted">
            LumoraLingo scans your local Visual Reading library and saves page progress across Web and Mobile.
          </p>
          <p className="mt-4 text-xs font-semibold uppercase tracking-wider text-text-muted">
            Supported formats: .cbz, .zip, .cbr, .rar, image-page .epub
          </p>
        </div>
      }
      error={error}
      loading={loading}
      onBack={onBack}
      onOpenSource={onOpenSource}
      onRetry={() => void loadData({ force: true })}
      renderer={visualReadingCollectionRenderer}
      sources={sources}
      sourcesLoaded={loaded}
    />
  );
}
