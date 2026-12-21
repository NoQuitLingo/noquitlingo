import { DEFAULT_LEARNING_LANGUAGE } from "@lumoralingo/language-core";
import {
  getCurrentActivityContext,
  serializeCurrentActivityContext,
  type ActivitySnapshotV1,
  type LookupSelectionActivityState,
  type SentenceSnippetActivityState,
  type TranscriptSegmentActivityState,
} from "../currentActivity";
import {
  playbackTools,
  serverTools,
  type ContextWindow,
  type Name,
  type Segment,
} from "./domain";

const identifier = (value: string | undefined) =>
  value && value.length <= 256 && !/^(?:[a-z]+:\/\/|[a-z]:\\)/i.test(value)
    ? value
    : undefined;
const quote = (value: string | undefined) =>
  value?.trim().slice(0, 768) || undefined;
const seconds = (value: number | undefined) =>
  value != null && Number.isFinite(value) && value >= 0 && value <= 604800
    ? value
    : undefined;

function resourceId(activity?: ActivitySnapshotV1) {
  const { resource, state } = activity ?? {};
  if (resource?.type === "podcast_episode") {
    const episode =
      resource.id ??
      (state?.type === "podcast_playback"
        ? state.currentEpisode?.id
        : undefined);
    return identifier(
      episode?.startsWith("podcast:")
        ? episode
        : episode
          ? `podcast:${episode}`
          : undefined,
    );
  }
  return identifier(resource?.id ?? resource?.sourceId);
}

function playback(activity?: ActivitySnapshotV1) {
  const state = activity?.state;
  return state?.type === "media" || state?.type === "podcast_playback"
    ? state.playback
    : undefined;
}

const position = (value: number | undefined) => {
  const valid = seconds(value);
  return valid === undefined ? undefined : Math.floor(valid / 2) * 2;
};

export function activityContext(
  route: string,
  controls: readonly Name[] = [],
): ContextWindow {
  const current = serializeCurrentActivityContext(getCurrentActivityContext(), {
    companions: 4,
    recentItems: 4,
    textFieldChars: 768,
    consumerTextChars: 18_000,
  });
  const { primary, companions } = current.ongoing;
  const source = resourceId(primary);
  const revision = identifier(primary?.resource?.revision);
  const state = primary?.state;
  const media = state?.type === "media" ? state : undefined;
  const visual =
    state?.type === "pdf" || state?.type === "comic" ? state : undefined;
  const embeddedPdf =
    state?.type === "generic" && state.kind === "reading_pdf"
      ? state.data
      : undefined;
  const pdfPage =
    typeof embeddedPdf?.pageIndex === "number"
      ? embeddedPdf.pageIndex
      : undefined;
  let regionText = visual?.region?.text;
  const overview =
    state?.type === "navigation"
      ? (state.activeSource ?? state.activeCollection)
      : undefined;
  const playingSource = companions.find(
    (item) => resourceId(item) === source && playback(item),
  );
  const transport = playback(primary) ?? playback(playingSource);
  const mediaVisible = (entry: TranscriptSegmentActivityState | undefined) =>
    Boolean(entry?.textVisible ?? media?.transcriptVisibility !== "mask");
  const visibleInMedia = (entry: TranscriptSegmentActivityState) =>
    mediaVisible(entry) &&
    (!media?.transcriptVisibleRange ||
      (media.transcriptVisibleRange.start <= entry.index &&
        entry.index <= media.transcriptVisibleRange.end));
  const mediaSegment =
    media?.activeSegment && visibleInMedia(media.activeSegment)
      ? media.activeSegment
      : undefined;
  const reviewState = state?.type === "review" ? state : undefined;
  const maskedReview =
    reviewState?.contextVisible === false ||
    reviewState?.review?.contextVisible === false;
  const reviewing =
    !!reviewState || (state?.type === "reading" && state.mode === "review");
  let visibleSentences: SentenceSnippetActivityState[] = [];
  let selected: LookupSelectionActivityState | undefined;
  let sentence: SentenceSnippetActivityState | undefined;
  if (state?.type === "reading") {
    const range = state.visibleRange;
    visibleSentences = range
      ? state.sentences.filter(
          (s) => range.start <= s.index && s.index <= range.end,
        )
      : [];
    selected = state.selectedLookup;
    sentence = state.currentSentence ?? visibleSentences[0];
  } else if (state?.type === "review" || state?.type === "sentence_study") {
    if (!maskedReview) {
      selected = state.selectedLookup;
      sentence = state.currentSentence;
      visibleSentences =
        state.type === "sentence_study"
          ? state.sentences.filter(
              (row) =>
                row.index === sentence?.index ||
                (state.contextVisible &&
                  row.index === (sentence?.index ?? 0) - 1),
            )
          : state.sentences;
    }
  } else if (state?.type === "generic" && primary?.domain === "lookup") {
    const term = state.data?.term;
    if (typeof term === "string") selected = { term };
  } else if (media) {
    const visible = media.surroundingSegments.filter(visibleInMedia);
    selected = media.selectedLookup;
    if (
      selected &&
      !visible.some((segment) => segment.index === selected?.sentenceIndex)
    )
      selected = undefined;
    sentence = mediaSegment;
    visibleSentences = visible;
  } else if (visual) {
    selected = visual.selectedLookup;
  } else if (
    embeddedPdf?.selection &&
    typeof embeddedPdf.selection === "object" &&
    pdfPage !== undefined
  ) {
    const area = embeddedPdf.selection as {
      pageNumber?: unknown;
      text?: unknown;
      context?: unknown;
    };
    if (area.pageNumber === pdfPage + 1 && typeof area.text === "string") {
      selected = { term: area.text };
      regionText = typeof area.context === "string" ? area.context : area.text;
    }
  }
  // The inspector can be a companion to a page without a local lookup producer.
  if (!selected && !media && !maskedReview && !visual && !embeddedPdf) {
    const inspector = companions.find(
      (item) =>
        item.domain === "lookup" &&
        item.state?.type === "generic" &&
        resourceId(item) === source,
    );
    const data =
      inspector?.state?.type === "generic" ? inspector.state.data : undefined;
    if (typeof data?.term === "string") selected = { term: data.term };
  }
  const asSegment = (entry: TranscriptSegmentActivityState): Segment[] => {
    const text = quote(entry.text),
      start = seconds(entry.startSec),
      end = seconds(entry.endSec);
    return source &&
      revision &&
      text === entry.text &&
      start !== undefined &&
      end !== undefined &&
      end > start
      ? [
          {
            source_id: source,
            revision,
            index: entry.index,
            text,
            start_sec: start,
            end_sec: end,
          },
        ]
      : [];
  };
  const active = mediaSegment && asSegment(mediaSegment)[0];
  const speed = transport?.playbackRate;
  const p = position(transport?.positionSec);
  const actions: Name[] = [
    "device_context",
    "read_context",
    ...serverTools,
    ...controls,
  ];
  if (source && (selected?.term || sentence?.text || regionText))
    actions.push("lookup_word");
  const player =
    source &&
    transport &&
    p !== undefined &&
    speed !== undefined &&
    speed >= 0.5 &&
    speed <= 2
      ? {
          source_id: source,
          playing: transport.isPlaying,
          position_sec: p,
          speed,
          segment: active ?? null,
        }
      : null;
  return {
    name: "read_context",
    segments:
      media?.surroundingSegments
        .filter(visibleInMedia)
        .slice(0, 5)
        .flatMap(asSegment) ?? [],
    snapshot: {
      revision: 0,
      observed_ms: Date.now(),
      learning_language:
        primary?.resource?.learningLanguage === undefined
          ? DEFAULT_LEARNING_LANGUAGE
          : primary.resource.learningLanguage,
      scene: reviewing ? "reviewing" : primary?.activity || "navigation",
      source_id: source ?? null,
      sentence:
        quote(selected?.sentenceText ?? sentence?.text ?? regionText) ?? null,
      selection: quote(selected?.term) ?? null,
      player,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      actions: [...new Set(actions)],
      page: {
        route,
        domain: reviewing ? "review" : primary?.domain || "navigation",
        activity: reviewing ? "reviewing" : primary?.activity || "navigating",
        resource_id: source ?? identifier(overview?.id),
        title: quote(
          primary?.resource?.title ?? overview?.title ?? primary?.title,
        ),
        source_title: quote(primary?.resource?.sourceTitle),
        source_revision: revision,
        sentence_index: selected?.sentenceIndex ?? sentence?.index,
        visible_sentences: visibleSentences
          .slice(0, 5)
          .flatMap(({ index, text }) => {
            const bounded = quote(text);
            return bounded ? [{ index, text: bounded }] : [];
          }),
        page_index: visual?.pageIndex ?? pdfPage,
        item_index:
          state?.type === "review" || state?.type === "sentence_study"
            ? state.session?.current
            : undefined,
        position_sec: p,
        playing: transport?.isPlaying,
        transcript_visible: media
          ? Boolean(mediaSegment)
          : reviewState?.contextVisible,
        looping: media?.intensiveListening?.loopMode,
        study_basket_count: media?.studyBasket?.count,
        companions: companions
          .filter(
            (item) =>
              item !== playingSource && item.source.attention !== "stale",
          )
          .slice(0, 3)
          .map((item) => ({
            domain: item.domain,
            activity: item.activity,
            title: quote(item.resource?.title ?? item.title),
            resource_id: resourceId(item),
            position_sec: position(playback(item)?.positionSec),
            playing: playback(item)?.isPlaying,
          })),
        recent: current.recent
          .filter((item) => item.kind === "action")
          .map((item) => ({
            kind: item.type,
            resource_id: identifier(item.resource?.id),
            occurred_at: item.updatedAt,
          })),
      },
    },
  };
}

export const livePlaybackTools = playbackTools.filter(
  (name) => name !== "repeat_segment",
);
