import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const routeRegistryPath = resolve(
  scriptDir,
  "..",
  "..",
  "web",
  "src",
  "currentActivity",
  "productActivityRoutes.json",
);

export const activityJourneyDomains = [
  "library",
  "lookup",
  "media",
  "podcast",
  "reading",
  "review",
  "sentence_study",
  "visual",
  "voice_practice",
];

const scenarioStatuses = new Set(["implemented", "planned", "blocked"]);
const scenarioRisks = new Set(["safe", "mutating", "destructive", "external"]);
const mutationKinds = new Set([
  "none",
  "ephemeral_session",
  "account_state",
  "external_side_effect",
]);
const resetPolicies = new Set([
  "isolated_client",
  "scenario_reset",
  "seeded_account",
  "manual",
]);

function control(stepId, routeId, name, options = {}) {
  return {
    stepId,
    routeId,
    role: options.role ?? "button",
    name,
    expectedCapture: options.expectedCapture ?? "required",
    ...(options.href ? { href: options.href } : {}),
  };
}

function state(id, routeId, stepId) {
  return { id, routeId, stepId };
}

function fixtureScenario({
  id,
  title,
  domain,
  module,
  routes,
  states = [],
  controls = [],
  primarySourceIds = [],
  factTypes = [],
  recentTypes = factTypes,
  capabilityIds = [],
  mutation = "ephemeral_session",
  tags = [],
}) {
  return {
    id,
    title,
    domain,
    status: "implemented",
    risk: "safe",
    mutation,
    resetPolicy: "isolated_client",
    module,
    routes,
    prerequisites: [
      {
        id: "deterministic_fixture",
        description:
          "The scenario intercepts every declared API request inside an isolated Electron profile.",
        onMissing: "blocked",
      },
    ],
    states,
    controls,
    expectedContext: { primarySourceIds, factTypes, recentTypes },
    capabilityIds,
    tags: ["deterministic-fixture", ...tags],
  };
}

const activityJourneyScenarios = [
  fixtureScenario({
    id: "review.home-to-sentence",
    title: "Home to Sentence Review",
    domain: "review",
    module: "./activity-journeys/home-review-sentence.mjs",
    routes: [
      "account.login",
      "account.register",
      "navigation.home",
      "insights.performance",
      "settings.manage",
      "insights.weak_points",
      "review.hub",
      "review.sentences",
    ],
    states: [
      state("account.login", "account.login", "open-add-account-login"),
      state(
        "account.registration",
        "account.register",
        "open-registration-surface",
      ),
      state(
        "insights.performance",
        "insights.performance",
        "open-performance-insights",
      ),
      state("settings.manage", "settings.manage", "open-settings-surface"),
      state("insights.weak-points", "insights.weak_points", "open-weak-points"),
      state("home.authenticated", "navigation.home", "open-authenticated-home"),
      state("review.hub.sentence", "review.hub", "select-sentence-review"),
      state("review.hub.reading", "review.hub", "select-article-review"),
      state("review.hub.podcast", "review.hub", "select-podcast-review"),
      state(
        "review.sentence.answering",
        "review.sentences",
        "continue-sentence-review",
      ),
    ],
    controls: [
      control("open-review-hub", "navigation.home", "Review"),
      control("select-article-review", "review.hub", undefined, {
        role: "link",
        href: "/review?tab=reading",
      }),
      control("select-podcast-review", "review.hub", undefined, {
        role: "link",
        href: "/review?tab=podcast",
      }),
      control("select-sentence-review", "review.hub", undefined, {
        role: "link",
        href: "/review?tab=sentence",
      }),
      control(
        "continue-sentence-review",
        "review.hub",
        "Continue sentence review",
        {
          role: "link",
        },
      ),
    ],
    primarySourceIds: [
      "web:product-journey",
      "web:performance-insights",
      "web:settings",
      "web:weak-points",
      "web:nav-dashboard",
      "web:review-hub",
      "web:sentence-review",
    ],
    factTypes: ["review.session_started.v1"],
    capabilityIds: ["review.activeReview", "review.sessionLifecycle"],
    tags: ["navigation", "mode-selection"],
  }),
  ...["forgot", "remembered", "easy"].map((answer) =>
    fixtureScenario({
      id: `review.sentence-answer-${answer}`,
      title: `Sentence Review answer: ${answer}`,
      domain: "review",
      module: `./activity-journeys/sentence-review-${answer}.mjs`,
      routes: ["review.sentences"],
      states: [
        state(
          "review.sentence.answering",
          "review.sentences",
          "open-sentence-review",
        ),
        state(
          `review.sentence.answered-${answer}`,
          "review.sentences",
          `record-${answer}`,
        ),
      ],
      controls: [
        control(
          `record-${answer}`,
          "review.sentences",
          `${answer[0].toUpperCase()}${answer.slice(1)}`,
        ),
      ],
      primarySourceIds: ["web:sentence-review"],
      capabilityIds:
        answer === "forgot"
          ? ["review.answer", "review.assistance"]
          : ["review.answer"],
      factTypes:
        answer === "forgot"
          ? [
              "review.session_started.v1",
              "review.response_recorded.v1",
              "review.help_requested.v1",
              "review.help_response.v1",
              "review.item_advanced.v1",
            ]
          : [
              "review.session_started.v1",
              "review.response_recorded.v1",
              "review.item_advanced.v1",
            ],
      tags: ["answer", answer, "authoritative-mutation"],
    }),
  ),
  fixtureScenario({
    id: "review.sentence-assistance",
    title: "Sentence Review assistance and lookup",
    domain: "review",
    module: "./activity-journeys/sentence-review-assistance.mjs",
    routes: ["review.sentences"],
    states: [
      state(
        "review.sentence.context-visible",
        "review.sentences",
        "reveal-review-context",
      ),
      state(
        "review.sentence.lookup-open",
        "review.sentences",
        "open-review-lookup",
      ),
      state(
        "review.sentence.help-active",
        "review.sentences",
        "request-review-help",
      ),
    ],
    controls: [
      control("reveal-review-context", "review.sentences", "Context"),
      control("play-review-audio", "review.sentences", "Play Audio"),
      control("request-review-help", "review.sentences", "Forgot"),
      control("skip-review-help", "review.sentences", "Continue"),
    ],
    primarySourceIds: ["web:sentence-review"],
    capabilityIds: [
      "review.contextualLookup",
      "review.assistance",
      "review.contextReveal",
      "review.audioPlayback",
    ],
    factTypes: [
      "review.session_started.v1",
      "review.context_revealed.v1",
      "review.audio_played.v1",
      "review.response_recorded.v1",
      "review.lookup_opened.v1",
      "review.help_requested.v1",
      "review.help_skipped.v1",
      "review.item_advanced.v1",
    ],
    tags: ["assistance", "lookup", "privacy"],
  }),
  fixtureScenario({
    id: "review.sentence-exit",
    title: "Sentence Review unfinished exit",
    domain: "review",
    module: "./activity-journeys/sentence-review-exit.mjs",
    routes: ["review.sentences", "review.hub"],
    states: [
      state(
        "review.sentence.unfinished",
        "review.sentences",
        "start-exitable-sentence-review",
      ),
      state(
        "review.sentence.exited",
        "review.hub",
        "exit-unfinished-sentence-review",
      ),
    ],
    primarySourceIds: ["web:sentence-review", "web:review-hub"],
    capabilityIds: ["review.sessionLifecycle"],
    factTypes: ["review.session_started.v1", "review.session_exited.v1"],
    tags: ["terminal", "exit"],
  }),
  fixtureScenario({
    id: "review.article-session",
    title: "Article Review session",
    domain: "review",
    module: "./activity-journeys/article-review-session.mjs",
    routes: ["review.hub", "reading.article"],
    states: [
      state(
        "review.article.available",
        "review.hub",
        "open-article-review-hub",
      ),
      state("review.article.active", "reading.article", "start-article-review"),
    ],
    controls: [
      control("start-article-review", "review.hub", "Continue article review", {
        role: "link",
      }),
      control("complete-article-review", "reading.article", "Complete & Next"),
    ],
    primarySourceIds: ["web:review-hub", "web:reading-mode"],
    capabilityIds: ["review.activeReview", "review.sessionLifecycle"],
    factTypes: ["review.session_started.v1", "review.session_completed.v1"],
    tags: ["article", "terminal"],
  }),
  fixtureScenario({
    id: "review.podcast-session",
    title: "Podcast Review session",
    domain: "review",
    module: "./activity-journeys/podcast-review-session.mjs",
    routes: ["review.hub", "podcast.review"],
    states: [
      state(
        "review.podcast.available",
        "review.hub",
        "open-podcast-review-hub",
      ),
      state("review.podcast.active", "podcast.review", "start-podcast-review"),
    ],
    controls: [
      control("start-podcast-review", "review.hub", "Continue podcast review", {
        role: "link",
      }),
      control("mark-podcast-still-unclear", "podcast.review", "Still unclear"),
      control("complete-podcast-review", "podcast.review", "Complete Review"),
    ],
    primarySourceIds: ["web:review-hub", "web:podcast-review"],
    capabilityIds: [
      "review.activeReview",
      "review.answer",
      "review.contextReveal",
      "review.sessionLifecycle",
      "media.segmentReplay",
    ],
    factTypes: [
      "review.session_started.v1",
      "review.context_revealed.v1",
      "review.response_recorded.v1",
      "media.segment_replayed.v1",
      "review.item_advanced.v1",
      "review.session_completed.v1",
    ],
    tags: ["podcast", "replay", "terminal"],
  }),
  fixtureScenario({
    id: "lookup.reading-contextual",
    title: "Reading contextual lookup",
    domain: "lookup",
    module: "./activity-journeys/reading-contextual-lookup.mjs",
    routes: ["reading.article"],
    states: [
      state("reading.active", "reading.article", "open-reading-fixture"),
      state("lookup.open", "reading.article", "open-reading-lookup"),
      state(
        "lookup.follow-up-complete",
        "reading.article",
        "submit-lookup-follow-up",
      ),
    ],
    controls: [
      control(
        "select-related-lookup-term",
        "reading.article",
        "Look up nuanced",
      ),
      control("select-simple-explanation", "reading.article", "Simpler"),
      control(
        "generate-lookup-visualization",
        "reading.article",
        "Generate Visualization",
      ),
      control(
        "submit-lookup-follow-up",
        "reading.article",
        "Send follow-up question",
      ),
      control("mark-lookup-known", "reading.article", "Mark Known"),
      control("enroll-lookup-review", "reading.article", "Add to Review"),
    ],
    primarySourceIds: ["web:reading-mode"],
    capabilityIds: [
      "reading.activeReading",
      "reading.contextualLookup",
      "lookup.inspectTerm",
      "lookup.pronunciation",
      "lookup.navigation",
      "lookup.visualization",
      "lookup.followUp",
      "lookup.mastery",
      "lookup.reviewEnrollment",
    ],
    factTypes: [
      "reading.lookup_opened.v1",
      "lookup.pronunciation_requested.v1",
      "lookup.related_term_selected.v1",
      "lookup.section_viewed.v1",
      "lookup.explanation_style_selected.v1",
      "lookup.visualization_requested.v1",
      "lookup.visualization_completed.v1",
      "contextual_lookup.follow_up_submitted.v1",
      "contextual_lookup.follow_up_completed.v1",
      "vocabulary.mastery_changed.v1",
      "vocabulary.review_enrolled.v1",
    ],
    tags: ["lookup", "follow-up", "privacy", "authoritative-mutation"],
  }),
  fixtureScenario({
    id: "lookup.failure-boundaries",
    title: "Contextual lookup failure boundaries",
    domain: "lookup",
    module: "./activity-journeys/contextual-lookup-failures.mjs",
    routes: ["reading.article"],
    states: [
      state(
        "lookup.failure-ready",
        "reading.article",
        "open-failing-lookup-fixture",
      ),
      state(
        "lookup.visual-failed",
        "reading.article",
        "fail-lookup-visualization",
      ),
      state(
        "lookup.follow-up-failed",
        "reading.article",
        "fail-contextual-follow-up",
      ),
    ],
    controls: [
      control(
        "fail-lookup-visualization",
        "reading.article",
        "Generate Visualization",
      ),
      control(
        "fail-contextual-follow-up",
        "reading.article",
        "Send follow-up question",
      ),
    ],
    primarySourceIds: ["web:reading-mode"],
    capabilityIds: ["lookup.visualization", "lookup.followUp"],
    factTypes: [
      "reading.lookup_opened.v1",
      "lookup.visualization_requested.v1",
      "lookup.visualization_failed.v1",
      "contextual_lookup.follow_up_submitted.v1",
      "contextual_lookup.follow_up_failed.v1",
    ],
    recentTypes: [
      "reading.lookup_opened.v1",
      "lookup.visualization_requested.v1",
      "contextual_lookup.follow_up_submitted.v1",
    ],
    tags: ["failure", "diagnostic", "privacy"],
  }),
  fixtureScenario({
    id: "sentence-study.session",
    title: "Sentence Study complete session",
    domain: "sentence_study",
    module: "./activity-journeys/sentence-study-session.mjs",
    routes: ["sentence_study.session"],
    states: [
      state(
        "sentence-study.active",
        "sentence_study.session",
        "start-sentence-study-fixture",
      ),
      state(
        "sentence-study.help",
        "sentence_study.session",
        "request-sentence-study-help",
      ),
      state(
        "sentence-study.complete",
        "sentence_study.session",
        "complete-sentence-study-session",
      ),
    ],
    controls: [
      control(
        "reveal-sentence-study-context",
        "sentence_study.session",
        "Context",
      ),
      control(
        "advance-clear-study-sentence",
        "sentence_study.session",
        "Clear",
      ),
      control("undo-sentence-study-advance", "sentence_study.session", "Undo"),
      control(
        "request-sentence-study-help",
        "sentence_study.session",
        "Unclear",
      ),
      control(
        "deepen-sentence-study-help",
        "sentence_study.session",
        "Still Unclear",
      ),
      control("accept-sentence-study-help", "sentence_study.session", "Got it"),
    ],
    primarySourceIds: ["web:sentence-study"],
    capabilityIds: [
      "sentence_study.activeSession",
      "sentence_study.contextualLookup",
      "sentence_study.assistance",
      "sentence_study.response",
      "sentence_study.sessionLifecycle",
    ],
    factTypes: [
      "sentence_study.session_started.v1",
      "sentence_study.lookup_opened.v1",
      "sentence_study.context_revealed.v1",
      "sentence_study.response_recorded.v1",
      "sentence_study.item_advanced.v1",
      "sentence_study.item_revisited.v1",
      "sentence_study.assistance_requested.v1",
      "sentence_study.session_completed.v1",
    ],
    tags: ["help", "lookup", "undo", "terminal"],
  }),
  fixtureScenario({
    id: "sentence-study.exit",
    title: "Sentence Study unfinished exit",
    domain: "sentence_study",
    module: "./activity-journeys/sentence-study-exit.mjs",
    routes: ["sentence_study.session"],
    states: [
      state(
        "sentence-study.unfinished",
        "sentence_study.session",
        "start-exitable-sentence-study",
      ),
      state(
        "sentence-study.exited",
        "sentence_study.session",
        "exit-unfinished-sentence-study",
      ),
    ],
    controls: [
      control(
        "exit-unfinished-sentence-study",
        "sentence_study.session",
        "Exit",
      ),
    ],
    primarySourceIds: ["web:sentence-study"],
    capabilityIds: ["sentence_study.sessionLifecycle"],
    factTypes: [
      "sentence_study.session_started.v1",
      "sentence_study.session_exited.v1",
    ],
    tags: ["terminal", "exit"],
  }),
  fixtureScenario({
    id: "reading.assistance",
    title: "Reading sentence assistance",
    domain: "reading",
    module: "./activity-journeys/reading-assistance.mjs",
    routes: ["library.sources", "reading.article"],
    states: [
      state("library.sources", "library.sources", "open-source-library"),
      state(
        "reading.assistance-ready",
        "reading.article",
        "open-reading-assistance-fixture",
      ),
      state(
        "reading.assistance-open",
        "reading.article",
        "open-reading-sentence-assistance",
      ),
      state(
        "reading.assistance-stage-2",
        "reading.article",
        "select-reading-assistance-stage",
      ),
    ],
    controls: [
      control("select-reading-assistance-stage", "reading.article", "Stage 2"),
    ],
    primarySourceIds: ["web:source-library", "web:reading-mode"],
    capabilityIds: ["reading.activeReading", "reading.assistance"],
    factTypes: ["reading.assistance_requested.v1"],
    tags: ["assistance", "stages"],
  }),
  fixtureScenario({
    id: "media.intensive-listening",
    title: "Media intensive listening",
    domain: "media",
    module: "./activity-journeys/media-intensive-listening.mjs",
    routes: ["audiobook.library", "audiobook.player", "media.unified_player"],
    states: [
      state("audiobook.library", "audiobook.library", "open-audiobook-library"),
      state("audiobook.player", "audiobook.player", "open-audiobook-player"),
      state(
        "media.focused",
        "media.unified_player",
        "open-focused-podcast-player",
      ),
      state(
        "media.transcript",
        "media.unified_player",
        "show-intensive-transcript",
      ),
      state("media.lookup", "media.unified_player", "open-media-word-lookup"),
    ],
    controls: [
      control(
        "bookmark-focused-media-sentence",
        "media.unified_player",
        "Save sentence (B)",
      ),
      control(
        "mark-focused-media-unclear",
        "media.unified_player",
        "Mark unclear (M)",
      ),
      control("show-intensive-transcript", "media.unified_player", "Intensive"),
    ],
    primarySourceIds: [
      "web:audiobook-library",
      "web:audiobook-player",
      "web:unified-player",
    ],
    capabilityIds: [
      "media.focusedPlayback",
      "media.contextualLookup",
      "media.sentenceBookmark",
      "media.unclearMark",
      "media.segmentReplay",
    ],
    factTypes: [
      "media.sentence_bookmarked.v1",
      "media.unclear_marked.v1",
      "media.segment_replayed.v1",
      "media.lookup_opened.v1",
    ],
    tags: ["podcast", "transcript", "lookup", "evidence"],
  }),
  fixtureScenario({
    id: "podcast.playback",
    title: "Podcast playback and Live CC",
    domain: "podcast",
    module: "./activity-journeys/podcast-playback.mjs",
    routes: [
      "podcast.library",
      "podcast.search",
      "podcast.feed",
      "podcast.downloads",
      "podcast.favorites",
      "podcast.playlists",
      "podcast.playlist",
    ],
    states: [
      state("podcast.search", "podcast.search", "open-podcast-search"),
      state("podcast.feed", "podcast.feed", "open-podcast-feed"),
      state("podcast.downloads", "podcast.downloads", "open-podcast-downloads"),
      state("podcast.favorites", "podcast.favorites", "open-podcast-favorites"),
      state("podcast.playlists", "podcast.playlists", "open-podcast-playlists"),
      state("podcast.playlist", "podcast.playlist", "open-podcast-playlist"),
      state(
        "podcast.library",
        "podcast.library",
        "open-podcast-library-fixture",
      ),
      state("podcast.playing", "podcast.library", "start-podcast-playback"),
      state(
        "podcast.captioned",
        "podcast.library",
        "activate-podcast-live-captions",
      ),
      state(
        "podcast.completed",
        "podcast.library",
        "complete-podcast-playback",
      ),
    ],
    controls: [
      control("pause-podcast-playback", "podcast.library", "Pause podcast"),
      control(
        "change-podcast-rate",
        "podcast.library",
        "Increase playback speed",
      ),
      control("rewind-podcast-playback", "podcast.library", "Back 5s"),
      control("activate-podcast-live-captions", "podcast.library", "Live CC"),
    ],
    primarySourceIds: [
      "web:podcast-search",
      "web:podcast-feed",
      "web:podcast-downloads",
      "web:podcast-favorites",
      "web:podcast-playlists",
      "web:podcast-playlist",
      "web:podcast-library",
    ],
    capabilityIds: [
      "podcast.playbackLifecycle",
      "podcast.playbackRate",
      "podcast.liveCaptions",
      "media.playbackRewind",
    ],
    factTypes: [
      "podcast.playback_started.v1",
      "podcast.playback_paused.v1",
      "podcast.playback_rate_changed.v1",
      "media.playback_rewound.v1",
      "podcast.live_captions_activated.v1",
      "podcast.live_captions_paused.v1",
      "podcast.live_captions_deactivated.v1",
      "podcast.playback_completed.v1",
    ],
    tags: ["playback", "companion", "captions", "terminal"],
  }),
  fixtureScenario({
    id: "podcast.semantic-mutations",
    title: "Podcast accepted semantic mutations",
    domain: "podcast",
    module: "./activity-journeys/podcast-semantic-mutations.mjs",
    routes: [
      "podcast.feed",
      "podcast.library",
      "podcast.playlists",
      "podcast.playlist",
    ],
    states: [
      state(
        "podcast.feed-mutations",
        "podcast.feed",
        "open-podcast-feed-mutations",
      ),
      state(
        "podcast.playlist-mutations",
        "podcast.playlist",
        "open-podcast-playlist-mutations",
      ),
      state(
        "podcast.playlist-management",
        "podcast.playlists",
        "open-podcast-playlist-management",
      ),
      state(
        "podcast.library-unsubscribe",
        "podcast.library",
        "unsubscribe-podcast-feed",
      ),
    ],
    controls: [
      control("subscribe-podcast-feed", "podcast.feed", "Subscribe"),
      control("favorite-podcast-episode", "podcast.feed", "Add to favorites"),
      control(
        "unfavorite-podcast-episode",
        "podcast.feed",
        "Remove from favorites",
      ),
      control(
        "add-podcast-episode-to-playlist",
        "podcast.feed",
        "Add to playlist",
      ),
      control(
        "reorder-podcast-playlist",
        "podcast.playlist",
        "Reorder Current Activity Podcast Fixture",
      ),
      control(
        "remove-podcast-episode-from-playlist",
        "podcast.playlist",
        "Remove Current Activity Podcast Fixture",
      ),
      control(
        "rename-podcast-playlist",
        "podcast.playlists",
        "Rename playlist Fixture playlist",
      ),
      control("create-podcast-playlist", "podcast.playlists", "New Playlist"),
      control(
        "delete-podcast-playlist",
        "podcast.playlists",
        "Delete playlist Fixture playlist",
      ),
      control(
        "unsubscribe-podcast-feed",
        "podcast.library",
        "Unsubscribe from Current Activity Feed",
        { role: "menuitem" },
      ),
    ],
    primarySourceIds: [
      "web:podcast-feed",
      "web:podcast-playlist",
      "web:podcast-playlists",
      "web:podcast-library",
    ],
    capabilityIds: [
      "podcast.favorites",
      "podcast.playlistMembership",
      "podcast.playlistManagement",
      "podcast.subscriptions",
    ],
    factTypes: [
      "podcast.favorite_added.v1",
      "podcast.favorite_removed.v1",
      "podcast.episode_added_to_playlist.v1",
      "podcast.episode_removed_from_playlist.v1",
      "podcast.playlist_created.v1",
      "podcast.playlist_renamed.v1",
      "podcast.playlist_deleted.v1",
      "podcast.playlist_reordered.v1",
      "podcast.feed_subscribed.v1",
      "podcast.feed_unsubscribed.v1",
    ],
    tags: ["podcast", "mutations", "accepted-outcomes", "semantic-recall"],
  }),
  fixtureScenario({
    id: "podcast.caption-failure",
    title: "Podcast Live CC failure privacy",
    domain: "podcast",
    module: "./activity-journeys/podcast-caption-failure.mjs",
    routes: ["podcast.library"],
    states: [
      state(
        "podcast.caption-failure-ready",
        "podcast.library",
        "start-caption-failure-podcast",
      ),
      state(
        "podcast.caption-failed",
        "podcast.library",
        "fail-podcast-live-captions",
      ),
    ],
    controls: [
      control("fail-podcast-live-captions", "podcast.library", "Live CC"),
    ],
    primarySourceIds: ["web:podcast-library"],
    capabilityIds: ["podcast.liveCaptions"],
    factTypes: [
      "podcast.playback_started.v1",
      "podcast.live_captions_failed.v1",
    ],
    recentTypes: ["podcast.playback_started.v1"],
    tags: ["failure", "diagnostic", "privacy"],
  }),
  fixtureScenario({
    id: "library.comic-open",
    title: "Comic library open and OCR lookup",
    domain: "library",
    module: "./activity-journeys/comic-library-lookup.mjs",
    routes: ["comic.library", "comic.reader"],
    states: [
      state("comic.library", "comic.library", "open-comic-library"),
      state("comic.reader", "comic.reader", "open-comic-library-item"),
      state("comic.lookup", "comic.reader", "open-comic-ocr-lookup"),
    ],
    controls: [
      control("open-comic-library-item", "comic.library", undefined),
      control("open-comic-ocr-lookup", "comic.reader", "Context"),
    ],
    primarySourceIds: ["web:comic-library", "web:comic-reader"],
    capabilityIds: [
      "library.browseLibrary",
      "library.openItem",
      "visual.activeVisualReading",
      "visual.comicLookup",
    ],
    factTypes: ["library.item_opened.v1", "comic.lookup_opened.v1"],
    tags: ["library", "comic", "ocr", "lookup"],
  }),
  fixtureScenario({
    id: "visual.pdf-lookup",
    title: "PDF bounded text lookup",
    domain: "visual",
    module: "./activity-journeys/pdf-lookup.mjs",
    routes: ["pdf.reader", "pdf.mobile_reader"],
    states: [
      state(
        "pdf.mobile-reader",
        "pdf.mobile_reader",
        "open-mobile-pdf-reader-fixture",
      ),
      state("pdf.reader", "pdf.reader", "open-pdf-reader-fixture"),
      state("pdf.lookup", "pdf.reader", "open-pdf-text-lookup"),
      state("pdf.highlighted", "pdf.reader", "create-pdf-highlight"),
    ],
    controls: [
      control("open-pdf-text-lookup", "pdf.reader", "Lookup"),
      control("create-pdf-highlight", "pdf.reader", "Highlight Yellow"),
      control("remove-pdf-highlight", "pdf.reader", "Delete highlight 1"),
    ],
    primarySourceIds: ["web:mobile-pdf-reader", "web:pdf-reader"],
    capabilityIds: [
      "visual.activeVisualReading",
      "visual.pdfLookup",
      "visual.pdfAnnotations",
    ],
    factTypes: [
      "pdf.lookup_opened.v1",
      "pdf.highlight_created.v1",
      "pdf.highlight_removed.v1",
    ],
    tags: ["pdf", "text-layer", "lookup", "annotations"],
  }),
  fixtureScenario({
    id: "voice-practice.response",
    title: "Voice Practice accepted responses",
    domain: "voice_practice",
    module: "./activity-journeys/voice-practice-response.mjs",
    routes: ["voice.practice"],
    states: [
      state("voice.ready", "voice.practice", "open-voice-practice"),
      state("voice.session", "voice.practice", "start-voice-practice-session"),
      state("voice.help", "voice.practice", "request-voice-practice-help"),
    ],
    controls: [
      control(
        "start-voice-practice-session",
        "voice.practice",
        "START SESSION",
      ),
      control("request-voice-practice-help", "voice.practice", "HUH?"),
      control("continue-voice-practice", "voice.practice", "GOT IT"),
    ],
    primarySourceIds: ["web:voice-practice"],
    capabilityIds: ["voice.activePractice", "voice.acceptedResponse"],
    factTypes: ["voice.practice_response_recorded.v1"],
    tags: ["voice", "accepted-response"],
  }),
];

function loadProductRoutes() {
  const registry = JSON.parse(readFileSync(routeRegistryPath, "utf8"));
  assert.equal(registry.schemaVersion, 1, "Unsupported product route registry");
  assert(Array.isArray(registry.routes), "Product routes must be an array");
  return registry.routes;
}

function assertUnique(items, select, label) {
  const seen = new Set();
  for (const item of items) {
    const value = select(item);
    assert(!seen.has(value), `Duplicate ${label}: ${value}`);
    seen.add(value);
  }
}

export function validateActivityJourneyCatalog(catalog) {
  assert.equal(catalog.schemaVersion, 1, "Unsupported journey catalog");
  assertUnique(catalog.routes, (route) => route.id, "route id");
  assertUnique(catalog.scenarios, (scenario) => scenario.id, "scenario id");
  const routeIds = new Set(catalog.routes.map((route) => route.id));

  for (const scenario of catalog.scenarios) {
    assert(
      activityJourneyDomains.includes(scenario.domain),
      `${scenario.id}: unknown Current Activity domain ${scenario.domain}`,
    );
    assert(
      scenarioStatuses.has(scenario.status),
      `${scenario.id}: invalid status ${scenario.status}`,
    );
    assert(
      scenarioRisks.has(scenario.risk),
      `${scenario.id}: invalid risk ${scenario.risk}`,
    );
    assert(
      mutationKinds.has(scenario.mutation),
      `${scenario.id}: invalid mutation ${scenario.mutation}`,
    );
    assert(
      resetPolicies.has(scenario.resetPolicy),
      `${scenario.id}: invalid reset policy ${scenario.resetPolicy}`,
    );
    assert(
      scenario.status !== "implemented" || typeof scenario.module === "string",
      `${scenario.id}: implemented scenarios require a module`,
    );
    for (const routeId of scenario.routes) {
      assert(routeIds.has(routeId), `${scenario.id}: unknown route ${routeId}`);
    }
    assertUnique(
      scenario.states ?? [],
      (scenarioState) => scenarioState.id,
      `${scenario.id} state id`,
    );
    assertUnique(
      scenario.controls ?? [],
      (scenarioControl) => scenarioControl.stepId,
      `${scenario.id} control step id`,
    );
    assertUnique(
      scenario.capabilityIds ?? [],
      (capabilityId) => capabilityId,
      `${scenario.id} capability id`,
    );
    for (const capabilityId of scenario.capabilityIds ?? []) {
      assert(
        typeof capabilityId === "string" &&
          /^[a-z_]+\.[A-Za-z0-9]+$/.test(capabilityId),
        `${scenario.id}: invalid capability id ${capabilityId}`,
      );
    }
    for (const scenarioState of scenario.states ?? []) {
      assert(
        routeIds.has(scenarioState.routeId),
        `${scenario.id}: unknown state route ${scenarioState.routeId}`,
      );
    }
    for (const scenarioControl of scenario.controls ?? []) {
      assert(
        routeIds.has(scenarioControl.routeId),
        `${scenario.id}: unknown control route ${scenarioControl.routeId}`,
      );
    }
  }
  return catalog;
}

export function loadActivityJourneyCatalog() {
  return validateActivityJourneyCatalog({
    schemaVersion: 1,
    revision: 4,
    domains: activityJourneyDomains,
    routes: loadProductRoutes(),
    scenarios: activityJourneyScenarios,
  });
}

export function resolveActivityJourneyScenarioModule(scenario) {
  assert.equal(
    scenario.status,
    "implemented",
    `${scenario.id} is not implemented`,
  );
  return pathToFileURL(resolve(scriptDir, scenario.module)).href;
}
