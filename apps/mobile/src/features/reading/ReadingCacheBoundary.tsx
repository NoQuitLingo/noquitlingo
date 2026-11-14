import React, { useCallback, useRef, useSyncExternalStore } from "react";
import { View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  useCachedArticleReader,
  type ArticleReaderTrackingOwner,
} from "@lumoralingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import {
  mobileChapterDelivery,
  mobileReadingRequest,
} from "../../lib/mobileChapterDelivery";
import { ReadingEntryState } from "./ReadingEntryState";
import { useReadingNavigationIntent } from "./ReadingNavigationFlow";

export type CachedMobileReader = ReturnType<typeof useCachedArticleReader>;
type Props = {
  sourceId: string;
  trackingOwner: ArticleReaderTrackingOwner;
  reviewItemId?: string | number;
  preserveReviewReader?: boolean;
  includeCollocationBootstrap: boolean;
  isResumeEntry?: boolean;
  onBack: () => void;
  children: (reader: CachedMobileReader) => React.ReactNode;
};

/** Account/source changes retire interactive state, including batched A→B→A.
 * Optional cache work never mounts an intermediate text renderer. */
export function ReadingCacheBoundary(props: Props) {
  const cache = getMobileClientCache();
  const admission = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    () => cache.getAdmission(),
    () => cache.getAdmission(),
  );
  return (
    <ScopedReadingCacheBoundary
      key={JSON.stringify([admission, props.sourceId, props.trackingOwner])}
      {...props}
    />
  );
}

function ScopedReadingCacheBoundary({
  sourceId,
  trackingOwner,
  reviewItemId,
  preserveReviewReader = false,
  includeCollocationBootstrap,
  isResumeEntry = false,
  onBack,
  children,
}: Props) {
  const { locale } = useI18n();
  const navigationIntent = useReadingNavigationIntent(
    sourceId,
    trackingOwner === "reading" && !isResumeEntry,
  );
  const reader = useCachedArticleReader(sourceId, {
    cache: getMobileClientCache(),
    request: mobileReadingRequest,
    delivery: mobileChapterDelivery,
    locale,
    trackingOwner,
    reviewItemId,
    includeCollocationBootstrap,
    includeSentences: false,
    navigationIntent,
  });
  const readyRevision = useRef<string | null>(null);
  const revision = reader.article
    ? JSON.stringify([
        reader.article.id,
        reader.article.metadata.artifact_key ??
          reader.article.metadata.document_revision,
      ])
    : null;
  if (reader.stateReady) readyRevision.current = revision;
  const entryState = (
    <ReadingEntryState
      error={reader.errorDescriptor}
      isMigrationBlocked={reader.errorCode === "epub.migration.blocked"}
      onBack={onBack}
      onRetry={reader.refetch}
    />
  );
  if (preserveReviewReader && trackingOwner === "review") {
    // Changing the Article owner prepares its evidence while retaining the same
    // canonical reader. Admission/source boundaries still retire this component.
    const retained = revision != null && readyRevision.current === revision;
    return (
      <View style={{ flex: 1 }}>
        <View
          style={{ flex: 1, opacity: reader.stateReady ? 1 : 0 }}
          pointerEvents={reader.stateReady ? "auto" : "none"}
        >
          {retained ? children(reader) : null}
        </View>
        {!reader.stateReady ? (
          <View style={{ position: "absolute", inset: 0 }}>{entryState}</View>
        ) : null}
      </View>
    );
  }
  return reader.stateReady ? children(reader) : entryState;
}
