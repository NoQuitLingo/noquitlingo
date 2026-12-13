import React, {
  useCallback,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { StyleSheet, View } from "react-native";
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
  reviewSelectionPending?: boolean;
  includeCollocationBootstrap: boolean;
  isResumeEntry?: boolean;
  onBack: () => void;
  children: (
    reader: CachedMobileReader,
    onEntryReadyChange?: (ready: boolean) => void,
  ) => React.ReactNode;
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
  reviewSelectionPending = false,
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
    prepareOnOpen: !reviewSelectionPending,
  });
  const [entryReady, setEntryReady] = useState(false);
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
      error={
        reader.stateReady || reviewSelectionPending
          ? null
          : reader.errorDescriptor
      }
      isMigrationBlocked={reader.errorCode === "epub.migration.blocked"}
      onBack={onBack}
      onRetry={reader.refetch}
    />
  );
  const resume = isResumeEntry && trackingOwner === "reading";
  const retainReview = preserveReviewReader && trackingOwner === "review";
  if (!resume && !retainReview) {
    return reader.stateReady ? children(reader) : entryState;
  }

  // Keep the entry indicator mounted through native layout. After entry,
  // Review retains its canonical reader while preparing new evidence.
  const mountReader = retainReview
    ? revision != null && readyRevision.current === revision
    : reader.stateReady;
  const visible = reader.stateReady && !reviewSelectionPending && entryReady;
  return (
    <View style={{ flex: 1 }}>
      <View
        style={{ flex: 1, opacity: visible ? 1 : 0 }}
        pointerEvents={visible ? "auto" : "none"}
        accessibilityElementsHidden={!visible}
        importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
      >
        {mountReader && !reviewSelectionPending
          ? children(reader, setEntryReady)
          : null}
      </View>
      {!visible ? (
        <View style={StyleSheet.absoluteFill}>{entryState}</View>
      ) : null}
    </View>
  );
}
