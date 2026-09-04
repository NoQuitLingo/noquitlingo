import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { getSourceSummary } from "../../api/navDashboard";
import { audiobookCollectionRenderer } from "./collectionRenderers";
import { CollectionSourceGrid } from "./CollectionSourceGrid";
import { buildSourceSummaryPreviewSources } from "./sourceCards";
import { findSourceCardById } from "./sourceLookup";
import { buildSourceModes } from "./sourceModes";
import { SourceDetailPanel } from "./SourceDetailPanel";
import type { SourceCard, SourceSummaryResponse } from "./types";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";

const COLLECTION_DETAIL_PREVIEW_LIMIT = 5000;

export function AudiobookCollectionPanel({
  collectionDescription,
  collectionTitle,
  onBack,
  onNavigateMode,
  onOpenSource,
  sourceId,
}: {
  collectionDescription?: string;
  collectionTitle: string;
  onBack: () => void;
  onNavigateMode: (path: string) => void;
  onOpenSource: (source: SourceCard) => void;
  sourceId: string | null;
}) {
  const { formatMessage, formatter, t } = useI18n();
  const [sourceSummary, setSourceSummary] =
    useState<SourceSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestVersionRef = useRef(0);

  const loadData = useCallback(
    async (options?: { force?: boolean }) => {
      const force = options?.force === true;
      if (loaded && !force) {
        return;
      }

      setLoading(true);
      setError(null);
      const requestVersion = ++requestVersionRef.current;

      try {
        const summaryResp = (await getSourceSummary({
          collection: "audiobook",
          previewLimit: COLLECTION_DETAIL_PREVIEW_LIMIT,
        })) as SourceSummaryResponse;
        if (requestVersion !== requestVersionRef.current) return;

        setSourceSummary(summaryResp);
        setLoaded(true);
      } catch (e: unknown) {
        if (requestVersion !== requestVersionRef.current) return;
        const feedback = resolveWebActionFailure(
          e,
          {
            titleDescriptor: describeMessage(
              "navigation:dashboard.errors.audiobooksTitle",
            ),
            messageDescriptor: describeMessage(
              "navigation:dashboard.errors.audiobooksMessage",
            ),
          },
          { operation: "home.audiobook_sources.load" },
        );
        setError(formatMessage(feedback.messageDescriptor));
      } finally {
        if (requestVersion === requestVersionRef.current) {
          setLoading(false);
        }
      }
    },
    [formatMessage, loaded],
  );

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const sources = useMemo(
    () =>
      buildSourceSummaryPreviewSources(sourceSummary, {
        formatNumber: formatter.formatNumber,
        t,
      }).audiobook,
    [formatter, sourceSummary, t],
  );
  const activeSource = useMemo(
    () => findSourceCardById(sources, sourceId),
    [sourceId, sources],
  );
  const sourceModes = useMemo(
    () => buildSourceModes({ activeSource, epubDetails: {}, t }),
    [activeSource, t],
  );

  if (sourceId) {
    return (
      <SourceDetailPanel
        activeSource={activeSource}
        collectionTitle={collectionTitle}
        error={error}
        LoadingSkeleton={audiobookCollectionRenderer.LoadingSkeleton}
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
      emptyAction={{
        label: t("navigation:dashboard.actions.openSources"),
        onClick: () => onNavigateMode("/sources"),
      }}
      error={error}
      loading={loading}
      onBack={onBack}
      onOpenSource={onOpenSource}
      onRetry={() => void loadData({ force: true })}
      renderer={audiobookCollectionRenderer}
      sources={sources}
      sourcesLoaded={loaded}
    />
  );
}
