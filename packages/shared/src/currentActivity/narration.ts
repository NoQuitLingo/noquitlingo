import { message, type MessageDescriptor } from "@lumoralingo/i18n";

import type {
  ActivityHubSnapshotV1,
  ActivityNarrationItemV1,
  ActivitySnapshotV1,
  LiveCaptionActivityStatus,
  RecentActivityItemV1,
} from "./types";

export interface ActivityNarrationProjectorOptions {
  minimumIntervalMs?: number;
  narrationLifetimeMs?: number;
  rememberedKeyLimit?: number;
}

export interface ActivityNarrationProjector {
  project: (
    snapshot: ActivityHubSnapshotV1,
    nowMs?: number,
  ) => ActivityNarrationItemV1 | undefined;
  reset: () => void;
}

interface Candidate {
  key: string;
  kind: ActivityNarrationItemV1["kind"];
  message: MessageDescriptor;
  priority: number;
  sourceRefs: string[];
}

function plainText(value: unknown, fallback = ""): string {
  if (typeof value !== "string") return fallback;
  const normalized = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/</g, "‹")
    .replace(/>/g, "›")
    .replace(/&/g, "＆")
    .replace(/\s+/g, " ")
    .trim();
  return normalized.length > 100 ? `${normalized.slice(0, 99)}…` : normalized;
}

function finiteInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function timeLabel(seconds: unknown): string | undefined {
  const value = finiteInteger(seconds);
  if (value === null) return undefined;
  const minutes = Math.floor(value / 60);
  return `${String(minutes).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

function genericData(snapshot: ActivitySnapshotV1): Record<string, unknown> {
  const state = snapshot.state;
  return state && "data" in state && state.data ? state.data : {};
}

function combineDetails(
  details: Array<MessageDescriptor | undefined>,
): MessageDescriptor | undefined {
  const present = details.filter(
    (detail): detail is MessageDescriptor => detail !== undefined,
  );
  if (present.length === 0) return undefined;
  if (present.length === 1) return present[0];
  if (present.length === 2) {
    return message("activity:details.two", {
      first: present[0],
      second: present[1],
    });
  }
  return message("activity:details.three", {
    first: present[0],
    second: present[1],
    third: present[2],
  });
}

function lookupSectionMessage(value: unknown): MessageDescriptor | undefined {
  switch (value) {
    case "dictionary":
      return message("activity:lookup.sections.dictionary");
    case "usages":
      return message("activity:lookup.sections.usages");
    case "history":
      return message("activity:lookup.sections.history");
    case "conversation":
      return message("activity:lookup.sections.conversation");
    default:
      return plainText(value)
        ? message("activity:lookup.sections.content")
        : undefined;
  }
}

function lookupStyleMessage(value: unknown): MessageDescriptor | undefined {
  switch (value) {
    case "default":
      return message("activity:lookup.styles.default");
    case "simple":
      return message("activity:lookup.styles.simple");
    case "deep":
      return message("activity:lookup.styles.deep");
    default:
      return plainText(value)
        ? message("activity:lookup.styles.explanation")
        : undefined;
  }
}

function lookupTargetMessage(
  payload: Record<string, unknown>,
  item?: RecentActivityItemV1,
): MessageDescriptor | undefined {
  const term = plainText(payload.term);
  if (term) return message("activity:entities.lookup.term", { term });
  const resource = item?.resource;
  const title = plainText(resource?.title);
  return resource &&
    (resource.type === "word" ||
      resource.type === "phrase" ||
      resource.type === "lookup_term") &&
    title
    ? message("activity:entities.lookup.term", { term: title })
    : undefined;
}

function resourceTitle(item: RecentActivityItemV1): string | undefined {
  const title = plainText(item.resource?.title);
  return title || undefined;
}

function podcastTargetMessage(item: RecentActivityItemV1): MessageDescriptor {
  const title = resourceTitle(item);
  return title
    ? message("activity:entities.podcast.titled", { title })
    : message("activity:entities.podcast.current");
}

function podcastChannelMessage(item: RecentActivityItemV1): MessageDescriptor {
  const title = resourceTitle(item);
  return title
    ? message("activity:entities.podcastChannel.titled", { title })
    : message("activity:entities.podcastChannel.current");
}

function playlistMessage(
  item: RecentActivityItemV1,
  payload?: Record<string, unknown>,
): MessageDescriptor {
  const title = plainText(payload?.playlistName) || resourceTitle(item);
  return title
    ? message("activity:entities.playlist.titled", { title })
    : message("activity:entities.playlist.current");
}

function visualTargetMessage(item: RecentActivityItemV1): MessageDescriptor {
  const title = resourceTitle(item);
  if (title) return message("activity:entities.visual.titled", { title });
  if (item.resource?.type === "comic") {
    return message("activity:entities.visual.comic");
  }
  if (item.resource?.type === "pdf") {
    return message("activity:entities.visual.pdf");
  }
  return message("activity:entities.visual.content");
}

function payloadPageNumber(
  payload: Record<string, unknown>,
): number | undefined {
  const pageNumber = finiteInteger(payload.pageNumber);
  if (pageNumber !== null) return pageNumber;
  const pageIndex = finiteInteger(payload.pageIndex);
  return pageIndex === null ? undefined : pageIndex + 1;
}

export function formatOngoingActivityMessage(
  primary: ActivitySnapshotV1,
): MessageDescriptor {
  const title = plainText(primary.resource?.title || primary.title);
  const data = genericData(primary);
  const view = plainText(data.view);

  if (primary.domain === "podcast") {
    if (primary.activity === "searching") {
      return message("activity:ongoing.podcast.searching");
    }
    if (view) {
      return message("activity:ongoing.podcast.browsingView", { view });
    }
    const source = plainText(data.sourceName) || title;
    return source
      ? message("activity:ongoing.podcast.browsingSource", { source })
      : message("activity:ongoing.podcast.browsing");
  }

  if (primary.domain === "lookup") {
    const target =
      lookupTargetMessage(data) ?? message("activity:entities.lookup.current");
    const details = combineDetails([
      lookupSectionMessage(data.activeSection),
      lookupStyleMessage(data.explanationStyle),
    ]);
    return details
      ? message("activity:ongoing.lookup.activeWithDetails", {
          target,
          details,
        })
      : message("activity:ongoing.lookup.active", { target });
  }

  if (primary.domain === "reading") {
    return title
      ? message("activity:ongoing.reading.withTitle", { title })
      : message("activity:ongoing.reading.active");
  }
  if (primary.domain === "review") {
    return primary.activity === "choosing_review"
      ? message("activity:ongoing.review.choosing")
      : message("activity:ongoing.review.active");
  }
  if (primary.domain === "sentence_study") {
    return message("activity:ongoing.sentenceStudy");
  }
  if (primary.domain === "audiobook") {
    if (primary.activity === "browsing") {
      return message("activity:ongoing.audiobook.browsing");
    }
    return title
      ? message("activity:ongoing.audiobook.withTitle", { title })
      : message("activity:ongoing.audiobook.listening");
  }
  if (primary.domain === "comic") {
    if (primary.activity === "browsing") {
      return message("activity:ongoing.comic.browsing");
    }
    return title
      ? message("activity:ongoing.comic.withTitle", { title })
      : message("activity:ongoing.comic.reading");
  }
  if (primary.domain === "pdf") {
    return title
      ? message("activity:ongoing.pdf.withTitle", { title })
      : message("activity:ongoing.pdf.reading");
  }
  if (primary.domain === "media") {
    const state = primary.state;
    if (
      state?.type === "media" &&
      (state.sourceType === "podcast" ||
        state.sourceType === "audiobook" ||
        primary.resource?.type === "podcast_episode" ||
        primary.resource?.type === "audiobook_chapter")
    ) {
      return title
        ? message("activity:ongoing.media.listeningWithTitle", { title })
        : message("activity:ongoing.media.listening");
    }
    if (state?.type === "media" && state.sourceType === "video") {
      return title
        ? message("activity:ongoing.media.watchingWithTitle", { title })
        : message("activity:ongoing.media.watching");
    }
    return title
      ? message("activity:ongoing.media.learningWithTitle", { title })
      : message("activity:ongoing.media.learning");
  }
  if (primary.domain === "library") {
    return title
      ? message("activity:ongoing.library.withTitle", { title })
      : message("activity:ongoing.library.browsing");
  }
  if (primary.domain === "settings") {
    return message("activity:ongoing.settings");
  }
  if (primary.domain === "insights") {
    return message("activity:ongoing.insights");
  }
  if (primary.domain === "account") {
    return message("activity:ongoing.account");
  }
  if (primary.domain === "navigation") {
    return message("activity:ongoing.navigation");
  }
  if (primary.domain === "voice") {
    return message("activity:ongoing.voice");
  }
  return title
    ? message("activity:ongoing.genericWithTitle", { title })
    : message("activity:ongoing.generic");
}

function liveCaptionDetail(
  status: LiveCaptionActivityStatus,
): MessageDescriptor {
  switch (status) {
    case "idle":
      return message("activity:details.liveCaptions.idle");
    case "connecting":
      return message("activity:details.liveCaptions.connecting");
    case "listening":
      return message("activity:details.liveCaptions.listening");
    case "synced":
      return message("activity:details.liveCaptions.synced");
    case "paused":
      return message("activity:details.liveCaptions.paused");
    case "stopping":
      return message("activity:details.liveCaptions.stopping");
    case "error":
      return message("activity:details.liveCaptions.error");
  }
}

function podcastCompanionMessage(
  snapshot: ActivitySnapshotV1,
): MessageDescriptor | undefined {
  const state = snapshot.state;
  if (state?.type !== "podcast_playback" || !state.currentEpisode) {
    return undefined;
  }

  const title = plainText(state.currentEpisode.title);
  const episode = title
    ? message("activity:entities.episode.titled", { title })
    : message("activity:entities.episode.current");
  const position = timeLabel(state.playback.positionSec);
  const duration = timeLabel(state.playback.durationSec);
  const rate = finiteNumber(state.playback.playbackRate);
  const details = combineDetails([
    position && duration
      ? message("activity:details.positionAndDuration", {
          position,
          duration,
        })
      : position
        ? message("activity:details.position", { position })
        : undefined,
    rate === null
      ? undefined
      : message("activity:details.playbackRate", { rate }),
    state.liveCaptions?.enabled
      ? liveCaptionDetail(state.liveCaptions.status)
      : undefined,
  ]);
  return details
    ? message("activity:companion.podcast.playingWithDetails", {
        episode,
        details,
      })
    : message("activity:companion.podcast.playing", { episode });
}

export function formatCompanionActivityMessage(
  snapshot: ActivitySnapshotV1,
): MessageDescriptor {
  return (
    podcastCompanionMessage(snapshot) ??
    message("activity:companion.generic", {
      activity: formatOngoingActivityMessage(snapshot),
    })
  );
}

function ongoingCandidate(
  snapshot: ActivityHubSnapshotV1,
): Candidate | undefined {
  const primary = snapshot.context.ongoing.primary;
  if (!primary) return undefined;
  const podcastCompanion = snapshot.context.ongoing.companions.find(
    (entry) => entry.state?.type === "podcast_playback",
  );
  const primaryMessage = formatOngoingActivityMessage(primary);
  const companionMessage = podcastCompanion
    ? formatCompanionActivityMessage(podcastCompanion)
    : undefined;
  const narrationMessage = companionMessage
    ? message("activity:narration.combined", {
        primary: primaryMessage,
        companion: companionMessage,
      })
    : primaryMessage;
  const signature = JSON.stringify({
    domain: primary.domain,
    activity: primary.activity,
    resource: primary.resource?.id,
    state: primary.state,
    companion: podcastCompanion?.state,
  }).slice(0, 1200);
  return {
    key: `ongoing:${primary.source.producerId}:${primary.source.sourceId}:${signature}`,
    kind: "ongoing_activity",
    message: narrationMessage,
    priority: 40,
    sourceRefs: [primary.source.producerId, primary.source.sourceId],
  };
}

export function formatRecentActivityItemMessage(
  item: RecentActivityItemV1,
): MessageDescriptor {
  const payload = item.payload || {};
  switch (item.type) {
    case "podcast.playback_rate_changed.v1":
      return message("activity:recent.podcast.playbackRateChanged", {
        rate: finiteNumber(payload.rate) ?? plainText(payload.rate, "—"),
      });
    case "podcast.live_captions_activated.v1":
      return message("activity:recent.podcast.liveCaptionsActivated");
    case "podcast.playback_started.v1":
      return message("activity:recent.podcast.playbackStarted");
    case "podcast.playback_paused.v1":
      return message("activity:recent.podcast.playbackPaused");
    case "podcast.playback_completed.v1":
      return message("activity:recent.podcast.playbackCompleted");
    case "podcast.live_captions_paused.v1":
      return message("activity:recent.podcast.liveCaptionsPaused");
    case "podcast.live_captions_deactivated.v1":
      return message("activity:recent.podcast.liveCaptionsDeactivated");
    case "podcast.favorite_added.v1":
      return message("activity:recent.podcast.favoriteAdded", {
        target: podcastTargetMessage(item),
      });
    case "podcast.favorite_removed.v1":
      return message("activity:recent.podcast.favoriteRemoved", {
        target: podcastTargetMessage(item),
      });
    case "podcast.episode_added_to_playlist.v1":
      return message("activity:recent.podcast.episodeAddedToPlaylist", {
        target: podcastTargetMessage(item),
        playlist: playlistMessage(item, payload),
      });
    case "podcast.episode_removed_from_playlist.v1":
      return message("activity:recent.podcast.episodeRemovedFromPlaylist", {
        target: podcastTargetMessage(item),
        playlist: playlistMessage(item, payload),
      });
    case "podcast.playlist_created.v1":
      return message("activity:recent.podcast.playlistCreated", {
        playlist: playlistMessage(item),
      });
    case "podcast.playlist_renamed.v1": {
      const previousName = plainText(payload.previousName);
      const name = plainText(payload.name) || resourceTitle(item);
      if (previousName && name) {
        return message("activity:recent.podcast.playlistRenamedFromTo", {
          previousName,
          name,
        });
      }
      return name
        ? message("activity:recent.podcast.playlistRenamedTo", { name })
        : message("activity:recent.podcast.playlistRenamed");
    }
    case "podcast.playlist_deleted.v1":
      return message("activity:recent.podcast.playlistDeleted", {
        playlist: playlistMessage(item),
      });
    case "podcast.playlist_reordered.v1": {
      const playlist = playlistMessage(item);
      const fromIndex = finiteInteger(payload.fromIndex);
      const toIndex = finiteInteger(payload.toIndex);
      return fromIndex !== null && toIndex !== null
        ? message("activity:recent.podcast.playlistReorderedPositions", {
            playlist,
            from: fromIndex + 1,
            to: toIndex + 1,
          })
        : message("activity:recent.podcast.playlistReordered", { playlist });
    }
    case "podcast.feed_subscribed.v1":
      return message("activity:recent.podcast.feedSubscribed", {
        channel: podcastChannelMessage(item),
      });
    case "podcast.feed_unsubscribed.v1":
      return message("activity:recent.podcast.feedUnsubscribed", {
        channel: podcastChannelMessage(item),
      });
    case "podcast.subscriptions_imported.v1": {
      const count = finiteInteger(payload.imported);
      return count === null
        ? message("activity:recent.podcast.subscriptionsImportedUnknown")
        : message("activity:recent.podcast.subscriptionsImported", { count });
    }
    case "podcast.download_started.v1":
      return message("activity:recent.podcast.downloadStarted", {
        target: podcastTargetMessage(item),
      });
    case "podcast.download_completed.v1":
      return message("activity:recent.podcast.downloadCompleted", {
        target: podcastTargetMessage(item),
      });
    case "podcast.download_cancelled.v1":
      return message("activity:recent.podcast.downloadCancelled", {
        target: podcastTargetMessage(item),
      });
    case "podcast.download_failed.v1":
      return message("activity:recent.podcast.downloadFailed", {
        target: podcastTargetMessage(item),
      });
    case "podcast.download_removed.v1":
      return message("activity:recent.podcast.downloadRemoved", {
        target: podcastTargetMessage(item),
      });
    case "podcast.downloads_cleared.v1": {
      const count = finiteInteger(payload.removedCount);
      return count === null
        ? message("activity:recent.podcast.downloadsClearedUnknown")
        : message("activity:recent.podcast.downloadsCleared", { count });
    }
    case "podcast.transcription_started.v1":
      return message(
        payload.operation === "retranscribe"
          ? "activity:recent.podcast.retranscriptionStarted"
          : "activity:recent.podcast.transcriptionStarted",
        { target: podcastTargetMessage(item) },
      );
    case "podcast.transcription_completed.v1":
      return message("activity:recent.podcast.transcriptionCompleted", {
        target: podcastTargetMessage(item),
      });
    case "podcast.transcription_failed.v1":
      return message("activity:recent.podcast.transcriptionFailed", {
        target: podcastTargetMessage(item),
      });
    case "pdf.highlight_created.v1": {
      const page = payloadPageNumber(payload);
      return page === undefined
        ? message("activity:recent.pdf.highlightCreated", {
            target: visualTargetMessage(item),
          })
        : message("activity:recent.pdf.highlightCreatedOnPage", {
            target: visualTargetMessage(item),
            page,
          });
    }
    case "pdf.highlight_removed.v1": {
      const page = payloadPageNumber(payload);
      return page === undefined
        ? message("activity:recent.pdf.highlightRemoved", {
            target: visualTargetMessage(item),
          })
        : message("activity:recent.pdf.highlightRemovedOnPage", {
            target: visualTargetMessage(item),
            page,
          });
    }
    case "visual.ocr_started.v1":
      return message("activity:recent.visual.ocrStarted", {
        target: visualTargetMessage(item),
      });
    case "visual.ocr_completed.v1": {
      const processed = finiteInteger(payload.processedCount);
      const total = finiteInteger(payload.totalCount);
      return processed !== null && total !== null
        ? message("activity:recent.visual.ocrCompletedWithProgress", {
            target: visualTargetMessage(item),
            processed,
            total,
          })
        : message("activity:recent.visual.ocrCompleted", {
            target: visualTargetMessage(item),
          });
    }
    case "visual.ocr_failed.v1":
      return message("activity:recent.visual.ocrFailed", {
        target: visualTargetMessage(item),
      });
    case "library.index_refresh_started.v1": {
      const title = resourceTitle(item);
      return title
        ? message("activity:recent.library.indexRefreshStartedFor", { title })
        : message("activity:recent.library.indexRefreshStarted");
    }
    case "library.index_refresh_completed.v1": {
      const title = resourceTitle(item);
      const count = finiteInteger(payload.indexedCount);
      if (title && count !== null) {
        return message(
          "activity:recent.library.indexRefreshCompletedForWithCount",
          { title, count },
        );
      }
      if (title) {
        return message("activity:recent.library.indexRefreshCompletedFor", {
          title,
        });
      }
      return count !== null
        ? message("activity:recent.library.indexRefreshCompletedWithCount", {
            count,
          })
        : message("activity:recent.library.indexRefreshCompleted");
    }
    case "library.index_refresh_failed.v1": {
      const title = resourceTitle(item);
      return title
        ? message("activity:recent.library.indexRefreshFailedFor", { title })
        : message("activity:recent.library.indexRefreshFailed");
    }
    case "media.subtitle_revealed.v1": {
      const segment = finiteInteger(payload.segmentNumber);
      return segment === null
        ? message("activity:recent.media.subtitleRevealed")
        : message("activity:recent.media.subtitleRevealedNumbered", {
            segment,
          });
    }
    case "media.segment_replayed.v1": {
      const segment = finiteInteger(payload.segmentNumber);
      return segment === null
        ? message("activity:recent.media.segmentReplayed")
        : message("activity:recent.media.segmentReplayedNumbered", { segment });
    }
    case "media.segment_repeated.v1":
      return message("activity:recent.media.segmentRepeated", {
        window: finiteNumber(payload.windowSeconds) ?? 40,
        count: finiteInteger(payload.count) ?? 3,
      });
    case "media.range_repeated.v1":
      return message("activity:recent.media.rangeRepeated", {
        window: finiteNumber(payload.windowSeconds) ?? 40,
        start: finiteNumber(payload.startSec) ?? 0,
        count: finiteInteger(payload.count) ?? 3,
      });
    case "media.playback_rewound.v1":
      return message("activity:recent.media.playbackRewound", {
        from: finiteInteger(payload.fromSec) ?? 0,
        to: finiteInteger(payload.toSec) ?? 0,
      });
    case "lookup.pronunciation_requested.v1": {
      const target = lookupTargetMessage(payload, item);
      return target
        ? message("activity:recent.lookup.pronunciationRequestedFor", {
            target,
          })
        : message("activity:recent.lookup.pronunciationRequested");
    }
    case "reading.lookup_opened.v1":
    case "sentence_study.lookup_opened.v1":
    case "review.lookup_opened.v1":
    case "media.lookup_opened.v1":
    case "pdf.lookup_opened.v1":
    case "comic.lookup_opened.v1": {
      const target = lookupTargetMessage(payload, item);
      return target
        ? message("activity:recent.lookup.openedFor", { target })
        : message("activity:recent.lookup.opened");
    }
    case "lookup.section_viewed.v1": {
      const target = lookupTargetMessage(payload, item);
      const section = lookupSectionMessage(payload.section);
      if (target && section) {
        return message("activity:recent.lookup.sectionViewedNamedFor", {
          target,
          section,
        });
      }
      if (section) {
        return message("activity:recent.lookup.sectionViewedNamed", {
          section,
        });
      }
      return target
        ? message("activity:recent.lookup.sectionViewedFor", { target })
        : message("activity:recent.lookup.sectionViewed");
    }
    case "lookup.explanation_style_selected.v1": {
      const target = lookupTargetMessage(payload, item);
      const style = lookupStyleMessage(payload.style);
      if (target && style) {
        return message("activity:recent.lookup.styleSelectedNamedFor", {
          target,
          style,
        });
      }
      if (style) {
        return message("activity:recent.lookup.styleSelectedNamed", { style });
      }
      return target
        ? message("activity:recent.lookup.styleSelectedFor", { target })
        : message("activity:recent.lookup.styleSelected");
    }
    case "lookup.related_term_selected.v1": {
      const target = lookupTargetMessage(payload, item);
      const selectedTerm = plainText(payload.selectedTerm);
      const selected = selectedTerm
        ? message("activity:entities.lookup.term", { term: selectedTerm })
        : undefined;
      if (target && selected) {
        return message("activity:recent.lookup.relatedTermSelectedFrom", {
          target,
          selected,
        });
      }
      return selected
        ? message("activity:recent.lookup.relatedTermSelectedNamed", {
            selected,
          })
        : message("activity:recent.lookup.relatedTermSelected");
    }
    case "lookup.visualization_requested.v1": {
      const target = lookupTargetMessage(payload, item);
      return target
        ? message("activity:recent.lookup.visualizationRequestedFor", {
            target,
          })
        : message("activity:recent.lookup.visualizationRequested");
    }
    case "lookup.visualization_completed.v1": {
      const target = lookupTargetMessage(payload, item);
      return target
        ? message("activity:recent.lookup.visualizationCompletedFor", {
            target,
          })
        : message("activity:recent.lookup.visualizationCompleted");
    }
    case "contextual_lookup.follow_up_submitted.v1": {
      const target = lookupTargetMessage(payload, item);
      return target
        ? message("activity:recent.lookup.followUpSubmittedFor", { target })
        : message("activity:recent.lookup.followUpSubmitted");
    }
    case "contextual_lookup.follow_up_completed.v1": {
      const target = lookupTargetMessage(payload, item);
      return target
        ? message("activity:recent.lookup.followUpCompletedFor", { target })
        : message("activity:recent.lookup.followUpCompleted");
    }
    case "review.help_requested.v1":
      return message("activity:recent.review.helpRequested");
    case "review.help_response.v1":
      return payload.response === "still_unclear"
        ? message("activity:recent.review.stillUnclear")
        : message("activity:recent.review.continuedAfterHelp");
    case "review.help_skipped.v1":
      return message("activity:recent.review.helpSkipped");
    case "review.context_revealed.v1":
    case "sentence_study.context_revealed.v1":
      return message("activity:recent.review.contextRevealed");
    case "review.audio_played.v1":
      return message("activity:recent.review.audioPlayed");
    case "review.response_recorded.v1":
      return message("activity:recent.review.responseRecorded");
    case "sentence_study.response_recorded.v1":
      return message("activity:recent.sentenceStudy.responseRecorded");
    case "review.item_advanced.v1":
      return message("activity:recent.review.itemAdvanced");
    case "sentence_study.item_advanced.v1":
      return message("activity:recent.sentenceStudy.itemAdvanced");
    case "sentence_study.item_revisited.v1":
      return message("activity:recent.sentenceStudy.itemRevisited");
    case "review.session_started.v1":
      return message("activity:recent.review.sessionStarted");
    case "sentence_study.session_started.v1":
      return message("activity:recent.sentenceStudy.sessionStarted");
    case "review.session_completed.v1":
      return message("activity:recent.review.sessionCompleted");
    case "sentence_study.session_completed.v1":
      return message("activity:recent.sentenceStudy.sessionCompleted");
    case "review.session_exited.v1":
      return message("activity:recent.review.sessionExited");
    case "sentence_study.session_exited.v1":
      return message("activity:recent.sentenceStudy.sessionExited");
    case "sentence_study.assistance_requested.v1":
      return message("activity:recent.sentenceStudy.assistanceRequested");
    case "reading.assistance_requested.v1":
      return message("activity:recent.reading.assistanceRequested");
    case "media.sentence_bookmarked.v1":
      return message("activity:recent.media.sentenceBookmarked");
    case "media.unclear_marked.v1":
      return message("activity:recent.media.unclearMarked");
    case "vocabulary.review_enrolled.v1":
      return message("activity:recent.vocabulary.reviewEnrolled");
    case "vocabulary.mastery_changed.v1":
      return message("activity:recent.vocabulary.masteryChanged");
    case "voice.practice_response_recorded.v1":
      return message("activity:recent.voice.practiceResponseRecorded");
    case "library.item_opened.v1": {
      const title = resourceTitle(item);
      return title
        ? message("activity:recent.library.itemOpenedWithTitle", { title })
        : message("activity:recent.library.itemOpened");
    }
    default:
      return item.kind === "pattern"
        ? message("activity:recent.fallback.pattern")
        : message("activity:recent.fallback.action");
  }
}

function recentItemCandidate(item: RecentActivityItemV1): Candidate {
  return {
    key: `recent:${item.id}:${item.updatedAt}`,
    kind: "recent_activity",
    message: formatRecentActivityItemMessage(item),
    priority: item.kind === "pattern" ? 80 : 60,
    sourceRefs: [item.id],
  };
}

export function createActivityNarrationProjector(
  options: ActivityNarrationProjectorOptions = {},
): ActivityNarrationProjector {
  const minimumIntervalMs = options.minimumIntervalMs ?? 800;
  const narrationLifetimeMs = options.narrationLifetimeMs ?? 6_000;
  const rememberedKeyLimit = Math.max(1, options.rememberedKeyLimit ?? 240);
  const seenKeys = new Set<string>();
  const seenKeyOrder: string[] = [];
  let lastNarratedAtMs = Number.NEGATIVE_INFINITY;
  let counter = 0;

  return {
    project(snapshot, nowMs = Date.now()) {
      const candidates: Candidate[] = [];
      if (snapshot.coverageGap.active) {
        candidates.push({
          key: `diagnostic:coverage:${snapshot.coverageGap.detectedAt || "unknown"}`,
          kind: "diagnostic",
          message: message("activity:diagnostics.coverageGap"),
          priority: 100,
          sourceRefs: snapshot.coverageGap.routePathname
            ? [snapshot.coverageGap.routePathname]
            : [],
        });
      }
      const staleProducer = snapshot.producers.find(
        (producer) => producer.health !== "active",
      );
      if (staleProducer) {
        candidates.push({
          key: `diagnostic:producer:${staleProducer.id}:${staleProducer.instanceId}:${staleProducer.health}`,
          kind: "diagnostic",
          message: message(
            staleProducer.health === "stale"
              ? "activity:diagnostics.producerStale"
              : "activity:diagnostics.producerDisconnected",
            { producer: plainText(staleProducer.id) },
          ),
          priority: 100,
          sourceRefs: [staleProducer.id, staleProducer.instanceId],
        });
      }
      if (snapshot.diagnostics.sequenceGapCount > 0) {
        candidates.push({
          key: `diagnostic:sequence-gap:${snapshot.diagnostics.sequenceGapCount}`,
          kind: "diagnostic",
          message: message("activity:diagnostics.sequenceGap", {
            count: snapshot.diagnostics.sequenceGapCount,
          }),
          priority: 100,
          sourceRefs: [],
        });
      }
      for (const item of snapshot.context.recent) {
        candidates.push(recentItemCandidate(item));
      }
      const ongoing = ongoingCandidate(snapshot);
      if (ongoing) candidates.push(ongoing);

      const candidate = candidates
        .filter((entry) => !seenKeys.has(entry.key))
        .sort((left, right) => right.priority - left.priority)[0];
      if (!candidate) return undefined;
      if (
        candidate.priority < 100 &&
        nowMs - lastNarratedAtMs < minimumIntervalMs
      ) {
        return undefined;
      }

      seenKeys.add(candidate.key);
      seenKeyOrder.push(candidate.key);
      while (seenKeyOrder.length > rememberedKeyLimit) {
        const oldest = seenKeyOrder.shift();
        if (oldest) seenKeys.delete(oldest);
      }
      lastNarratedAtMs = nowMs;
      counter += 1;
      return {
        id: `activity-narration-${nowMs}-${counter}`,
        kind: candidate.kind,
        message: candidate.message,
        priority: candidate.priority,
        createdAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + narrationLifetimeMs).toISOString(),
        sourceRefs: candidate.sourceRefs,
      };
    },
    reset() {
      seenKeys.clear();
      seenKeyOrder.splice(0);
      lastNarratedAtMs = Number.NEGATIVE_INFINITY;
      counter = 0;
    },
  };
}
