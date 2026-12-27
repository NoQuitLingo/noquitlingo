import React, {
  useCallback,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Platform, StyleSheet, View } from "react-native";
import { useI18n } from "@noquitlingo/i18n/react";
import type { ReviewWorkspaceEntry } from "@noquitlingo/api";
import { materialLanguage } from "@noquitlingo/language-core";
import { getReadingArticleSentences } from "./collocationBootstrap";
import {
  useCachedArticleReader,
  type ArticleReaderTrackingOwner,
} from "@noquitlingo/shared";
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
  browseEntry?: ReviewWorkspaceEntry;
  reviewSelectionPending?: boolean;
  preloadOnly?: boolean;
  includeCollocationBootstrap: boolean;
  isResumeEntry?: boolean;
  onBack: () => void;
  children: (
    reader: CachedMobileReader,
    onEntryReadyChange: ((ready: boolean) => void) | undefined,
    visible: boolean,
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
  browseEntry,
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
  // Browse-only Review needs the exact retained passage, not a live Reading
  // cursor. Never promote this to stateReady or to an active target attempt.
  const article = reader.article;
  const browseReady = Boolean(
    retainReview &&
    reader.canBrowseRetainedReview &&
    browseEntry?.material_status === "canonical" &&
    browseEntry.task.kind === "reading_target" &&
    !browseEntry.task.eligible &&
    browseEntry.task.unit_id === sourceId &&
    article?.source_id === sourceId &&
    browseEntry.revision &&
    browseEntry.revision ===
      (article.metadata.artifact_key ?? article.metadata.document_revision) &&
    browseEntry.task.learning_language ===
      materialLanguage(article.metadata).learningLanguage &&
    browseEntry.sentence_index != null &&
    getReadingArticleSentences(article)[browseEntry.sentence_index] ===
      browseEntry.context,
  );
  const displayReady = reader.stateReady || browseReady;
  if (reader.stateReady) readyRevision.current = revision;
  const entryState = (
    <ReadingEntryState
      error={
        displayReady || reviewSelectionPending ? null : reader.errorDescriptor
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
    return reader.stateReady
      ? children(reader, undefined, !preloadOnly && !reviewSelectionPending)
      : entryState;
  }

  // Keep the entry indicator mounted through native layout. After entry,
  // Review retains its canonical reader while preparing new evidence.
  const mountReader = retainReview
    ? browseReady || (revision != null && readyRevision.current === revision)
    : reader.stateReady;
  // Let the next chapter measure its real cells at full size without
  // occupying space, intercepting input or painting another entry cover.
  const visible =
    !preloadOnly && displayReady && !reviewSelectionPending && entryReady;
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
          ? children(reader, setEntryReady, visible)
          : null}
      </View>
      {!visible && !preloadOnly ? (
        <View style={StyleSheet.absoluteFill}>{entryState}</View>
      ) : null}
    </View>
  );
}
