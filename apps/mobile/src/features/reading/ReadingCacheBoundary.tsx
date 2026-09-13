import React, { useCallback, useSyncExternalStore } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { authFetch } from "@lumoralingo/api";
import {
  useCachedArticleReader,
  type ArticleReaderTrackingOwner,
} from "@lumoralingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { ReadingEntryState } from "./ReadingEntryState";

export type CachedMobileReader = ReturnType<typeof useCachedArticleReader>;
type Props = {
  sourceId: string;
  trackingOwner: ArticleReaderTrackingOwner;
  includeCollocationBootstrap: boolean;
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
  includeCollocationBootstrap,
  onBack,
  children,
}: Props) {
  const { locale } = useI18n();
  const reader = useCachedArticleReader(sourceId, {
    cache: getMobileClientCache(),
    request: authFetch,
    locale,
    trackingOwner,
    includeCollocationBootstrap,
    includeSentences: false,
  });
  if (reader.stateReady) return children(reader);
  return (
    <ReadingEntryState
      title={reader.article?.title}
      error={reader.errorDescriptor}
      isMigrationBlocked={reader.errorCode === "epub.migration.blocked"}
      conflict={reader.progressConflict}
      onBack={onBack}
      onRetry={reader.refetch}
    />
  );
}
