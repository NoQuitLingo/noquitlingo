import React, {
  useCallback,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Platform, StyleSheet, View } from "react-native";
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
import { getResumeAnchor } from "./resume";
import { ReadingEntryState } from "./ReadingEntryState";
import { useReadingNavigationIntent } from "./ReadingNavigationFlow";

export type CachedMobileReader = ReturnType<typeof useCachedArticleReader>;
type Props = {
  sourceId: string;
  trackingOwner: ArticleReaderTrackingOwner;
  reviewItemId?: string | number;
  preserveReviewReader?: boolean;
  reviewSelectionPending?: boolean;
  preloadOnly?: boolean;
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
  preloadOnly = false,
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
  const [entryReady, setEntryReady] = useState(false);
  const retainReview = preserveReviewReader && trackingOwner === "review";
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
    // Don't compete with target.start for storage while promoting a chapter.
    prepareOnOpen:
      !preloadOnly && !reviewSelectionPending && (!retainReview || entryReady),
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
  // TOC navigation can also open a saved sentence. Keep the same skeleton
  // until that cell has been laid out, not just until its data has arrived.
  const resume =
    trackingOwner === "reading" &&
    (isResumeEntry ||
      (Platform.OS === "ios" &&
        getResumeAnchor(reader.article)?.kind === "sentence"));
  if (!resume && !retainReview) {
    return reader.stateReady ? children(reader) : entryState;
  }

  // Keep the entry indicator mounted through native layout. After entry,
  // Review retains its canonical reader while preparing new evidence.
  const mountReader = retainReview
    ? revision != null && readyRevision.current === revision
    : reader.stateReady;
  // Let the next chapter measure its real cells at full size without
  // occupying space, intercepting input or painting another entry cover.
  const visible =
    !preloadOnly && reader.stateReady && !reviewSelectionPending && entryReady;
  return (
    <View
      style={preloadOnly ? StyleSheet.absoluteFill : { flex: 1 }}
      pointerEvents={preloadOnly ? "none" : "auto"}
    >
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
      {!visible && !preloadOnly ? (
        <View style={StyleSheet.absoluteFill}>{entryState}</View>
      ) : null}
    </View>
  );
}
