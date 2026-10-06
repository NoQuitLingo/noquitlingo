import React, { useCallback, useSyncExternalStore } from "react";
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
  if (reader.stateReady) return children(reader);
  return (
    <ReadingEntryState
      error={reader.errorDescriptor}
      isMigrationBlocked={reader.errorCode === "epub.migration.blocked"}
      onBack={onBack}
      onRetry={reader.refetch}
    />
  );
}
