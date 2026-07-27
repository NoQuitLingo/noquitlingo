import { expect, test, type Page, type Route } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillDictionaryRoute,
  fulfillJson,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installDeterministicAudio,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";

const readingSourceId = "epub:critical-book:0";
const readingSentence =
  "The precise learner checked every clue before answering.";
const sentenceStudyItemId = "critical-study-book";
const sentenceStudySourceId = `epub:${sentenceStudyItemId}:0`;
const sentenceStudySentences = [
  "Context clues guide careful readers through unfamiliar phrasing.",
  "A final sentence confirms the learner can move forward.",
];

const podcastFeed = {
  id: 7,
  title: "Critical Feed",
  author: "Lumora Team",
  description: "A feed used by critical E2E playback coverage.",
  rss_url: "https://example.com/critical.xml",
  website_url: "https://example.com/critical",
  image_url: null,
};

const podcastEpisode = {
  id: 701,
  title: "Critical Podcast Episode",
  audio_url: "/api/podcast/episode/701/audio",
  published_at: "2026-06-28T00:00:00.000Z",
  duration_seconds: 180,
  position_seconds: 0,
  progress_percent: 0,
  is_finished: false,
  transcript_status: "completed",
  file_size: 2048,
  image_url: null,
};

const audiobookId = "critical-audio";
const comicItemId = "critical-comic";
const comicSourceId = `comic:${comicItemId}:0`;
const pdfItemId = "critical-pdf";
const pdfSourceId = `pdf:${pdfItemId}:0`;

const transparentPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lpT0VQAAAABJRU5ErkJggg==",
  "base64",
);

async function fulfillEmptyTranscriptionJobsBatch(route: Route) {
  if (
    route.request().method() === "POST" &&
    new URL(route.request().url()).pathname ===
      "/api/podcast/transcription-jobs/batch"
  ) {
    await fulfillJson(route, { jobs: {} });
    return true;
  }
  return false;
}

function buildLocalSourceLibrary() {
  return {
    schema_version: "1",
    sources: [
      {
        source_db_id: 1,
        source_id: "builtin:reading:local",
        source_type: "reading",
        title: "Books",
        summary: "Local reading books",
        items: [
          {
            item_db_id: 11,
            item_id: "critical-book",
            title: "Critical Reading Book",
            item_type: "book",
            summary: "A short book fixture for end-to-end reading coverage.",
            mode_capabilities: {
              reading: "native",
              sentence_study: "native",
            },
            index_status: "indexed",
            indexed_units: 1,
            source_format: "epub",
          },
        ],
        item_count: 1,
        items_limit: 36,
        items_offset: 0,
        has_more_items: false,
      },
      {
        source_db_id: 2,
        source_id: "builtin:visual-reading:local",
        source_type: "visual-reading",
        title: "Comics",
        summary: "Local comics",
        items: [],
        item_count: 0,
        items_limit: 36,
        items_offset: 0,
        has_more_items: false,
      },
      {
        source_db_id: 3,
        source_id: "builtin:audiobook:local",
        source_type: "audiobook",
        title: "Audiobooks",
        summary: "Local audiobooks",
        items: [],
        item_count: 0,
        items_limit: 36,
        items_offset: 0,
        has_more_items: false,
      },
    ],
  };
}

function buildBlockedSourceLibrary() {
  return {
    schema_version: "1",
    sources: [
      {
        source_db_id: 1,
        source_id: "builtin:reading:local",
        source_type: "reading",
        title: "Books",
        summary: "Local reading books",
        items: [
          {
            item_db_id: 21,
            item_id: "blocked-book",
            title: "Blocked Reading Book",
            item_type: "book",
            summary: "A local book that cannot enter reading until indexing is fixed.",
            mode_capabilities: {
              reading: "native",
              sentence_study: "native",
            },
            index_status: "failed",
            index_error: "EPUB DRM prevented indexing",
            indexed_units: 0,
            source_format: "epub",
          },
        ],
        item_count: 1,
        items_limit: 36,
        items_offset: 0,
        has_more_items: false,
      },
      {
        source_db_id: 2,
        source_id: "builtin:visual-reading:local",
        source_type: "visual-reading",
        title: "Comics",
        summary: "Local comics",
        items: [],
        item_count: 0,
        items_limit: 36,
        items_offset: 0,
        has_more_items: false,
      },
      {
        source_db_id: 3,
        source_id: "builtin:audiobook:local",
        source_type: "audiobook",
        title: "Audiobooks",
        summary: "Local audiobooks",
        items: [],
        item_count: 0,
        items_limit: 36,
        items_offset: 0,
        has_more_items: false,
      },
    ],
  };
}

function buildReadingBundle() {
  return {
    id: readingSourceId,
    source_type: "epub",
    title: "Critical Reading Book",
    sentence_count: 2,
    full_text: `${readingSentence} A second sentence keeps context nearby.`,
    metadata: {
      filename: "critical-book.epub",
      source_item_id: "critical-book",
      content_profile: "prose",
      progress_unit: "sentence",
      capabilities: { supports_sentence_study: true },
      toc: [],
    },
    blocks: [
      {
        type: "paragraph",
        text: `${readingSentence} A second sentence keeps context nearby.`,
        sentences: [
          readingSentence,
          "A second sentence keeps context nearby.",
        ],
      },
    ],
    highlights: [],
    study_highlights: [],
    unclear_sentences: [],
  };
}

function buildSentenceStudyBundle() {
  return {
    id: sentenceStudySourceId,
    source_type: "epub",
    title: "Critical Sentence Study Article",
    sentence_count: sentenceStudySentences.length,
    full_text: sentenceStudySentences.join(" "),
    metadata: {
      filename: `${sentenceStudyItemId}.epub`,
      source_item_id: sentenceStudyItemId,
      content_profile: "prose",
      progress_unit: "sentence",
      capabilities: { supports_sentence_study: true },
    },
    sentences: sentenceStudySentences,
    blocks: [
      {
        type: "paragraph",
        text: sentenceStudySentences.join(" "),
        sentences: sentenceStudySentences,
      },
    ],
  };
}

function buildAudiobookBundle(track = 0) {
  const chapterTitle = track === 0 ? "Chapter 1" : "Chapter 2";
  const firstLine =
    track === 0
      ? "First chapter audio context appears in the transcript."
      : "Second chapter line confirms the track switch.";

  return {
    id: `audiobook:${audiobookId}:${track}`,
    source_type: "audiobook",
    title: "Critical Audio Book",
    audio_url: `/api/content/audiobook/${audiobookId}/audio?track=${track}`,
    metadata: {
      track_count: 2,
      tracks: [
        { index: 0, title: "Chapter 1", start_time: 0 },
        { index: 1, title: "Chapter 2", start_time: 120 },
      ],
    },
    blocks: [
      {
        type: "audio_segment",
        text: firstLine,
        sentences: [firstLine],
        start_time: 0,
        end_time: 6,
      },
      {
        type: "audio_segment",
        text: `${chapterTitle} keeps another sentence close by.`,
        sentences: [`${chapterTitle} keeps another sentence close by.`],
        start_time: 6,
        end_time: 12,
      },
    ],
  };
}

function buildPdfBundle() {
  return {
    id: pdfSourceId,
    source_type: "pdf",
    title: "Critical PDF",
    blocks: [0, 1, 2].map((index) => ({
      type: "image",
      page_index: index,
      image_path: `pages/${index}.png`,
      image_width: 800,
      image_height: 1000,
      alt: `Critical PDF Page ${index + 1}`,
    })),
    metadata: {
      page_count: 3,
      capabilities: {
        pdf_text_layer: { available: true },
      },
      text_layer: {
        pages: [
          {
            page_index: 1,
            coordinate_space: { width: 800, height: 1000 },
            spans: [
              {
                id: "pdf-span-1",
                text: "PDF context highlight",
                bbox: { x: 100, y: 140, width: 280, height: 40 },
                tokens: [
                  {
                    id: "pdf-token-context",
                    text: "context",
                    normalized: "context",
                    bbox: { x: 100, y: 140, width: 90, height: 40 },
                  },
                ],
              },
            ],
          },
        ],
      },
    },
  };
}

async function fulfillReadingRuntimeRoute(route: Route, url: URL) {
  const request = route.request();

  switch (url.pathname) {
    case "/api/content/catalog/epub":
      await fulfillJson(route, {
        items: [
          {
            id: "critical-book",
            filename: "critical-book.epub",
            title: "Critical Reading Book",
            size_bytes: 4096,
          },
        ],
      });
      return true;
    case "/api/content/catalog/plain_text":
      await fulfillJson(route, { items: [] });
      return true;
    case "/api/content/units/epub":
      await fulfillJson(route, {
        units: [
          {
            id: readingSourceId,
            source_id: readingSourceId,
            title: "Critical Chapter",
            sentence_count: 2,
            status: "not_started",
          },
        ],
      });
      return true;
    case "/api/content/bundle":
      await fulfillJson(route, buildReadingBundle());
      return true;
    case "/api/vocabulary/logs":
      await fulfillJson(route, []);
      return true;
    case "/api/sentence-study/detect-collocations-batch": {
      const body = await readJsonBody<{ sentences: string[] }>(route);
      await fulfillJson(route, {
        results: Object.fromEntries((body.sentences || []).map((s) => [s, []])),
      });
      return true;
    }
    case "/api/sentence-study/prefetch-collocations":
    case "/api/content/activity":
      await fulfillJson(route, {});
      return true;
    case "/api/review/create":
      await fulfillJson(route, {
        id: 9901,
        status: "created",
      });
      return true;
    case "/api/content/progress":
      await fulfillJson(route, {
        source_type: "epub",
        source_id: readingSourceId,
        anchor: { kind: "sentence", index: 0 },
      });
      return true;
    default:
      if (request.method() === "OPTIONS") {
        await route.fulfill({ status: 204 });
        return true;
      }
      return false;
  }
}

async function mockLoginFlowApis(page: Page) {
  const loginRequests: Array<Record<string, unknown>> = [];

  await installStrictApiMock(page, "critical login", async (route, url) => {
    if (url.pathname === "/api/auth/registration-status") {
      await fulfillJson(route, { registration_allowed: true });
      return true;
    }

    if (url.pathname === "/api/auth/login") {
      loginRequests.push(await readJsonBody(route));
      await fulfillJson(route, {
        access_token: "critical-login-token",
        refresh_token: "critical-refresh-token",
        expires_in: 3600,
      });
      return true;
    }

    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (await fulfillNavBootstrapRoute(route, url)) return true;

    return false;
  });

  return { loginRequests };
}

async function mockLoginFailureApis(page: Page) {
  const loginRequests: Array<Record<string, unknown>> = [];

  await installStrictApiMock(page, "critical login failure", async (route, url) => {
    if (url.pathname === "/api/auth/registration-status") {
      await fulfillJson(route, { registration_allowed: true });
      return true;
    }

    if (url.pathname === "/api/auth/login") {
      loginRequests.push(await readJsonBody(route));
      await fulfillJson(route, { detail: "Invalid credentials" }, 401);
      return true;
    }

    if (url.pathname === "/api/logs") {
      await route.fulfill({ status: 204 });
      return true;
    }

    if (url.pathname === "/api/settings/wordbooks/active-entries") {
      await fulfillJson(route, { words: [] });
      return true;
    }

    return false;
  });

  return { loginRequests };
}

async function mockRegisterFlowApis(page: Page) {
  const registerRequests: Array<Record<string, unknown>> = [];
  const loginRequests: Array<Record<string, unknown>> = [];

  await installStrictApiMock(page, "critical register", async (route, url) => {
    if (url.pathname === "/api/auth/registration-status") {
      await fulfillJson(route, { registration_allowed: true });
      return true;
    }

    if (url.pathname === "/api/auth/register") {
      registerRequests.push(await readJsonBody(route));
      await fulfillJson(route, {
        id: "registered-e2e-user",
        email: "new-reader@example.com",
        username: "new-reader",
        role: "user",
        is_active: true,
      });
      return true;
    }

    if (url.pathname === "/api/auth/login") {
      loginRequests.push(await readJsonBody(route));
      await fulfillJson(route, {
        access_token: "critical-register-token",
        refresh_token: "critical-register-refresh-token",
        expires_in: 3600,
      });
      return true;
    }

    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (await fulfillNavBootstrapRoute(route, url)) return true;

    return false;
  });

  return { loginRequests, registerRequests };
}

async function mockSourceToReadingApis(page: Page) {
  const lookupTerms: string[] = [];
  const openedModes: Array<Record<string, unknown>> = [];
  const activityRequests: Array<Record<string, unknown>> = [];

  await installAuthenticatedSession(page);
  await installStrictApiMock(page, "critical source reading", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (await fulfillDictionaryRoute(route, url)) {
      if (url.pathname.startsWith("/api/dictionary/sources/lookup/")) {
        lookupTerms.push(decodeURIComponent(url.pathname.split("/").pop() || ""));
      }
      return true;
    }

    switch (url.pathname) {
      case "/api/content/local-source-library":
        await fulfillJson(route, buildLocalSourceLibrary());
        return true;
      case "/api/downloads":
        await fulfillJson(route, { schema_version: "1", items: [] });
        return true;
      case "/api/content/index/status":
        await fulfillJson(route, {
          status: "idle",
          rerun_requested: false,
          generation: 1,
          stats: {},
        });
        return true;
      case "/api/shelf/items/11/open": {
        const body = await readJsonBody(route);
        openedModes.push(body);
        await fulfillJson(route, {
          path: "/reading",
          query: { source_id: readingSourceId },
        });
        return true;
      }
      case "/api/content/activity":
        activityRequests.push(await readJsonBody(route));
        await fulfillJson(route, {});
        return true;
      default:
        if (await fulfillReadingRuntimeRoute(route, url)) return true;
        return false;
    }
  });

  return { activityRequests, lookupTerms, openedModes };
}

async function mockBlockedSourceLibraryApis(page: Page) {
  const refreshRequests: Array<Record<string, unknown>> = [];
  const openRequests: Array<Record<string, unknown>> = [];

  await installAuthenticatedSession(page);
  await installStrictApiMock(page, "critical blocked source library", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;

    switch (url.pathname) {
      case "/api/content/local-source-library":
        await fulfillJson(route, buildBlockedSourceLibrary());
        return true;
      case "/api/downloads":
        await fulfillJson(route, { schema_version: "1", items: [] });
        return true;
      case "/api/content/index/status":
        await fulfillJson(route, {
          schema_version: "1",
          scope: url.searchParams.get("scope") || "reading",
          status: "idle",
          rerun_requested: false,
          generation: 1,
          stats: {},
        });
        return true;
      case "/api/content/index/refresh":
        refreshRequests.push({
          method: route.request().method(),
          scope: url.searchParams.get("scope"),
          wait: url.searchParams.get("wait"),
        });
        await fulfillJson(route, {
          schema_version: "1",
          scope: url.searchParams.get("scope") || "reading",
          scopes: [url.searchParams.get("scope") || "reading"],
          wait: url.searchParams.get("wait") === "true",
          results: {},
        });
        return true;
      case "/api/shelf/items/21/open":
        openRequests.push(await readJsonBody(route));
        await fulfillJson(route, {
          path: "/reading",
          query: { source_id: "epub:blocked-book:0" },
        });
        return true;
      default:
        return false;
    }
  });

  return { openRequests, refreshRequests };
}

async function mockSentenceStudyApis(page: Page) {
  const progressWrites: Array<Record<string, unknown>> = [];
  const records: Array<Record<string, unknown>> = [];
  const simplifyRequests: Array<Record<string, unknown>> = [];
  const overviewRequests: Array<Record<string, unknown>> = [];
  const collocationRequests: Array<Record<string, unknown>> = [];

  await installAuthenticatedSession(page);
  await installStrictApiMock(page, "critical sentence study", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (await fulfillDictionaryRoute(route, url)) return true;

    switch (url.pathname) {
      case "/api/content/catalog/epub":
        await fulfillJson(route, {
          items: [
            {
              id: sentenceStudyItemId,
              filename: `${sentenceStudyItemId}.epub`,
              title: "Critical Sentence Study Book",
              size_bytes: 8192,
            },
          ],
        });
        return true;
      case "/api/sentence-study/last-session":
        await fulfillJson(route, null);
        return true;
      case "/api/content/units/epub":
        expect(url.searchParams.get("item_id")).toBe(sentenceStudyItemId);
        expect(url.searchParams.get("include_status")).toBe("true");
        await fulfillJson(route, {
          units: [
            {
              source_id: sentenceStudySourceId,
              title: "Critical Sentence Study Article",
              preview:
                "A short article fixture for sentence-level end-to-end coverage.",
              sentence_count: sentenceStudySentences.length,
              status: "not_started",
              word_count: 17,
              capabilities: { supports_sentence_study: true },
              content_profile: "prose",
              progress_unit: "sentence",
            },
          ],
        });
        return true;
      case "/api/content/bundle":
        expect(url.searchParams.get("source_id")).toBe(sentenceStudySourceId);
        await fulfillJson(route, buildSentenceStudyBundle());
        return true;
      case "/api/content/progress":
        if (route.request().method() === "PUT") {
          progressWrites.push(await readJsonBody(route));
          await fulfillJson(route, { ok: true });
          return true;
        }

        expect(url.searchParams.get("source_type")).toBe("epub");
        expect(url.searchParams.get("source_id")).toBe(sentenceStudySourceId);
        await fulfillJson(route, {
          source_type: "epub",
          source_id: sentenceStudySourceId,
          anchor: null,
          updated_at: null,
          is_completed: false,
        });
        return true;
      case "/api/content/activity":
        await fulfillJson(route, { ok: true });
        return true;
      case "/api/sentence-study/overview":
        overviewRequests.push(await readJsonBody(route));
        await fulfillJson(route, {
          summary_en:
            "The article shows how context helps readers infer meaning from sentence-level clues.",
          summary_zh: "这篇文章展示语境如何帮助读者推断句子含义。",
          key_topics: ["context", "inference"],
          difficulty_hint:
            "Watch how each sentence narrows the meaning of unfamiliar wording.",
        });
        return true;
      case "/api/sentence-study/detect-collocations":
        collocationRequests.push(await readJsonBody(route));
        await fulfillJson(route, { collocations: [] });
        return true;
      case "/api/sentence-study/prefetch-collocations":
        collocationRequests.push(await readJsonBody(route));
        await fulfillJson(route, { ok: true });
        return true;
      case "/api/sentence-study/simplify":
        simplifyRequests.push(await readJsonBody(route));
        await route.fulfill({
          status: 200,
          contentType: "text/event-stream",
          body:
            `data: ${JSON.stringify({
              type: "chunk",
              content:
                "Vocabulary clue: context means the surrounding information that makes the sentence easier to understand.",
            })}\n\n` +
            `data: ${JSON.stringify({ type: "done", stage: 1 })}\n\n`,
        });
        return true;
      case "/api/sentence-study/record":
        records.push(await readJsonBody(route));
        await fulfillJson(route, { ok: true });
        return true;
      default: {
        const progressMatch = url.pathname.match(
          /^\/api\/sentence-study\/(.+)\/progress$/,
        );
        if (
          progressMatch &&
          decodeURIComponent(progressMatch[1]) === sentenceStudySourceId
        ) {
          await fulfillJson(route, {
            studied_count: 0,
            clear_count: 0,
            unclear_count: 0,
            current_index: 0,
          });
          return true;
        }

        const highlightsMatch = url.pathname.match(
          /^\/api\/sentence-study\/(.+)\/study-highlights$/,
        );
        if (
          highlightsMatch &&
          decodeURIComponent(highlightsMatch[1]) === sentenceStudySourceId
        ) {
          expect(url.searchParams.get("total_sentences")).toBe("2");
          await fulfillJson(route, {
            word_clicks: [],
            phrase_clicks: [],
            unclear_sentences: [
              { sentence_index: 0, unclear_choice: "meaning" },
            ],
            studied_count: 2,
            clear_count: 1,
            is_complete: true,
          });
          return true;
        }

        return false;
      }
    }
  });

  return {
    collocationRequests,
    overviewRequests,
    progressWrites,
    records,
    simplifyRequests,
  };
}

async function mockPodcastApis(page: Page) {
  const sessionStarts: Array<Record<string, unknown>> = [];

  await installAuthenticatedSession(page);
  await installDeterministicAudio(page);
  await installStrictApiMock(page, "critical podcast", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (await fulfillEmptyTranscriptionJobsBatch(route)) return true;

    switch (url.pathname) {
      case "/api/podcast/feeds":
        await fulfillJson(route, [
          {
            id: podcastFeed.id,
            title: podcastFeed.title,
            author: podcastFeed.author,
            episode_count: 1,
            image_url: null,
          },
        ]);
        return true;
      case "/api/podcast/recently-played":
        await fulfillJson(route, []);
        return true;
      case `/api/podcast/feed/${podcastFeed.id}`:
        await fulfillJson(route, {
          feed: podcastFeed,
          episodes: [podcastEpisode],
          total_episodes: 1,
          is_subscribed: true,
        });
        return true;
      case "/api/podcast/favorites/ids":
        await fulfillJson(route, { episode_ids: [] });
        return true;
      case "/api/podcast/episodes/check-size":
        await fulfillJson(route, { updated: {} });
        return true;
      case `/api/podcast/episode/${podcastEpisode.id}/audio`:
        await route.fulfill({
          status: 204,
          contentType: "audio/mpeg",
          body: "",
        });
        return true;
      case `/api/podcast/episode/${podcastEpisode.id}/position`:
        await fulfillJson(route, {
          position_seconds: 0,
          progress_percent: 0,
          is_finished: false,
        });
        return true;
      case "/api/podcast/session/start-v2":
        sessionStarts.push(await readJsonBody(route));
        await fulfillJson(route, {
          session_id: 7701,
          session_token: "critical-session-token",
          tracking_version: 2,
          started_at: "2026-06-28T00:00:00.000Z",
        });
        return true;
      case "/api/podcast/session/ingest-v2":
      case "/api/podcast/session/end-v2":
        await fulfillJson(route, {
          accepted: true,
          applied_delta_seconds: 0,
          server_total_active_seconds: 0,
          last_seq: 1,
        });
        return true;
      case `/api/podcast/episode/${podcastEpisode.id}/position/sync`:
        await fulfillJson(route, { ok: true });
        return true;
      case "/api/podcast/current-list":
        await fulfillJson(route, {
          source_type: "channel",
          source_id: String(podcastFeed.id),
          source_name: podcastFeed.title,
          source_order: null,
          order_mode: "ordered",
          current_episode_id: podcastEpisode.id,
          current_episode: {
            episode: podcastEpisode,
            feed: podcastFeed,
          },
          upcoming: [],
          items: [{ episode: podcastEpisode, feed: podcastFeed }],
          is_complete: false,
        });
        return true;
      case "/api/podcast/current-list/next":
        await fulfillJson(route, null);
        return true;
      default:
        return false;
    }
  });

  return { sessionStarts };
}

async function mockPodcastSearchApis(page: Page) {
  const subscriptions: Array<Record<string, unknown>> = [];
  const previews: Array<Record<string, unknown>> = [];
  const searchResult = {
    itunes_id: 99001,
    title: "Searchable Podcast",
    author: "Search Team",
    genre: "Education",
    episode_count: 42,
    rss_url: "https://example.com/searchable.xml",
    is_subscribed: false,
    artwork_url: null,
  };
  const previewFeed = {
    id: 9,
    title: "Searchable Podcast",
    author: "Search Team",
    description: "Previewed from podcast search.",
    rss_url: searchResult.rss_url,
    website_url: "https://example.com/searchable",
    image_url: null,
  };
  const previewEpisode = {
    id: 901,
    title: "Previewed Search Episode",
    audio_url: "/api/podcast/episode/901/audio",
    published_at: "2026-06-28T00:00:00.000Z",
    duration_seconds: 120,
    transcript_status: "none",
    file_size: 1024,
  };

  await installAuthenticatedSession(page);
  await installStrictApiMock(page, "critical podcast search", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (await fulfillEmptyTranscriptionJobsBatch(route)) return true;

    switch (url.pathname) {
      case "/api/podcast/categories":
        await fulfillJson(route, [
          { id: "education", name: "Education" },
          { id: "language", name: "Language" },
        ]);
        return true;
      case "/api/podcast/trending":
        await fulfillJson(route, []);
        return true;
      case "/api/podcast/search":
        expect(url.searchParams.get("q")).toBe("context");
        await fulfillJson(route, [searchResult]);
        return true;
      case "/api/podcast/subscribe":
        subscriptions.push(await readJsonBody(route));
        await fulfillJson(route, { ok: true });
        return true;
      case "/api/podcast/preview":
        previews.push(await readJsonBody(route));
        await fulfillJson(route, { feed: { id: previewFeed.id } });
        return true;
      case `/api/podcast/feed/${previewFeed.id}`:
        await fulfillJson(route, {
          feed: previewFeed,
          episodes: [previewEpisode],
          total_episodes: 1,
          is_subscribed: true,
        });
        return true;
      case "/api/podcast/favorites/ids":
        await fulfillJson(route, { episode_ids: [] });
        return true;
      case "/api/podcast/episodes/check-size":
        await fulfillJson(route, { updated: {} });
        return true;
      default:
        return false;
    }
  });

  return { previews, subscriptions };
}

async function mockPodcastFavoritesApis(page: Page) {
  const removals: number[] = [];
  let favorites = [
    {
      episode: {
        id: 8101,
        title: "Favorite Context Episode",
        audio_url: "/api/podcast/episode/8101/audio",
        published_at: "2026-06-27T00:00:00.000Z",
        duration_seconds: 600,
        position_seconds: 120,
        progress_percent: 20,
        is_finished: false,
        transcript_status: "completed",
        file_size: 2048,
        image_url: null,
      },
      feed: {
        id: 81,
        title: "Favorite Feed Alpha",
        image_url: null,
      },
      favorited_at: "2026-06-28T09:00:00.000Z",
    },
    {
      episode: {
        id: 8201,
        title: "Saved Listening Episode",
        audio_url: "/api/podcast/episode/8201/audio",
        published_at: "2026-06-25T00:00:00.000Z",
        duration_seconds: 420,
        position_seconds: 0,
        progress_percent: 0,
        is_finished: false,
        transcript_status: "none",
        file_size: 1024,
        image_url: null,
      },
      feed: {
        id: 82,
        title: "Favorite Feed Beta",
        image_url: null,
      },
      favorited_at: "2026-06-28T08:00:00.000Z",
    },
  ];

  await installAuthenticatedSession(page);
  await installDeterministicAudio(page);
  await installStrictApiMock(page, "critical podcast favorites", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (await fulfillEmptyTranscriptionJobsBatch(route)) return true;

    switch (url.pathname) {
      case "/api/podcast/favorites":
        expect(url.searchParams.get("limit")).toBe("200");
        expect(url.searchParams.get("offset")).toBe("0");
        await fulfillJson(route, favorites);
        return true;
      case "/api/podcast/favorites/ids":
        await fulfillJson(route, {
          episode_ids: favorites.map((item) => item.episode.id),
        });
        return true;
      case "/api/podcast/episodes/check-size":
        await fulfillJson(route, { updated: {} });
        return true;
      case "/api/podcast/current-list":
        await fulfillJson(route, null);
        return true;
      default: {
        const removeMatch = url.pathname.match(/^\/api\/podcast\/episode\/(\d+)\/favorite$/);
        if (removeMatch && route.request().method() === "DELETE") {
          const episodeId = Number(removeMatch[1]);
          removals.push(episodeId);
          favorites = favorites.filter((item) => item.episode.id !== episodeId);
          await fulfillJson(route, { ok: true });
          return true;
        }
        return false;
      }
    }
  });

  return { removals };
}

async function mockPodcastDownloadsApis(page: Page) {
  const favoriteAdds: number[] = [];
  const batchRequests: Array<Record<string, unknown>> = [];
  const offlineEpisodeId = 8501;

  await installAuthenticatedSession(page);
  await page.addInitScript((episodeId) => {
    const hashScope = (value: string) => {
      let hash = 2166136261;
      for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
      }
      return (hash >>> 0).toString(16).padStart(8, "0");
    };

    const scopeId = `${window.location.origin}::anon`;
    const storageKey = `offline_episodes::${hashScope(scopeId)}`;
    window.localStorage.setItem(storageKey, JSON.stringify([episodeId]));

    Object.defineProperty(window.navigator, "storage", {
      configurable: true,
      value: {
        estimate: async () => ({
          usage: 2 * 1024 * 1024,
          quota: 20 * 1024 * 1024,
        }),
      },
    });
  }, offlineEpisodeId);

  await installStrictApiMock(page, "critical podcast downloads", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (await fulfillEmptyTranscriptionJobsBatch(route)) return true;

    switch (url.pathname) {
      case "/api/podcast/episodes/batch": {
        const body = await readJsonBody<{ episode_ids: number[] }>(route);
        batchRequests.push(body);
        const ids = Array.isArray(body.episode_ids) ? body.episode_ids : [];
        await fulfillJson(
          route,
          ids.includes(offlineEpisodeId)
            ? [
                {
                  episode: {
                    id: offlineEpisodeId,
                    title: "Downloaded Context Episode",
                    audio_url: "https://example.com/downloaded-context.mp3",
                    duration_seconds: 900,
                    position_seconds: 120,
                    progress_percent: 13,
                    is_finished: false,
                    transcript_status: "completed",
                    image_url: null,
                  },
                  feed: {
                    id: 85,
                    title: "Offline Feed",
                    image_url: null,
                  },
                },
              ]
            : [],
        );
        return true;
      }
      case "/api/podcast/favorites/ids":
        await fulfillJson(route, { episode_ids: [] });
        return true;
      default: {
        const favoriteMatch = url.pathname.match(
          /^\/api\/podcast\/episode\/(\d+)\/favorite$/,
        );
        if (favoriteMatch && route.request().method() === "POST") {
          favoriteAdds.push(Number(favoriteMatch[1]));
          await fulfillJson(route, { ok: true });
          return true;
        }

        return false;
      }
    }
  });

  return { batchRequests, favoriteAdds, offlineEpisodeId };
}

async function mockPodcastPlaylistsApis(page: Page) {
  const creates: Array<Record<string, unknown>> = [];
  const deletes: string[] = [];
  let playlists = [
    {
      id: "pl-existing",
      name: "Focused Listening",
      is_default: false,
      created_at: "2026-06-28T07:00:00.000Z",
      updated_at: "2026-06-28T08:00:00.000Z",
      items: [],
    },
  ];

  await installAuthenticatedSession(page);
  await installStrictApiMock(page, "critical podcast playlists", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;

    if (url.pathname === "/api/podcast/playlists") {
      if (route.request().method() === "GET") {
        await fulfillJson(route, playlists);
        return true;
      }

      if (route.request().method() === "POST") {
        const body = await readJsonBody(route);
        creates.push(body);
        const playlist = {
          id: "pl-new",
          name: String(body.name || "New Playlist"),
          is_default: false,
          created_at: "2026-06-29T00:00:00.000Z",
          updated_at: "2026-06-29T00:00:00.000Z",
          items: [],
        };
        playlists = [playlist, ...playlists];
        await fulfillJson(route, playlist);
        return true;
      }
    }

    const playlistMatch = url.pathname.match(/^\/api\/podcast\/playlists\/([^/]+)$/);
    if (playlistMatch) {
      const playlistId = decodeURIComponent(playlistMatch[1]);
      if (route.request().method() === "GET") {
        const playlist = playlists.find((item) => item.id === playlistId);
        if (playlist) {
          await fulfillJson(route, playlist);
        } else {
          await fulfillJson(route, { detail: "Not found" }, 404);
        }
        return true;
      }

      if (route.request().method() === "DELETE") {
        deletes.push(playlistId);
        playlists = playlists.filter((item) => item.id !== playlistId);
        await fulfillJson(route, { ok: true });
        return true;
      }
    }

    return false;
  });

  return { creates, deletes };
}

async function mockPodcastPlaylistDetailApis(page: Page) {
  const renames: Array<Record<string, unknown>> = [];
  const moves: Array<Record<string, unknown>> = [];
  const removals: Array<Record<string, unknown>> = [];
  const batchRequests: Array<Record<string, unknown>> = [];
  let playlist = {
    id: "pl-detail",
    name: "Detail Playlist",
    is_default: false,
    created_at: "2026-06-28T07:00:00.000Z",
    updated_at: "2026-06-28T08:00:00.000Z",
    items: [
      { episode_id: 9101, added_at: "2026-06-28T08:00:00.000Z" },
      { episode_id: 9102, added_at: "2026-06-28T08:05:00.000Z" },
    ],
  };
  const episodes = [
    {
      episode: {
        id: 9101,
        title: "Playlist Episode One",
        audio_url: "/api/podcast/episode/9101/audio",
        published_at: "2026-06-27T00:00:00.000Z",
        duration_seconds: 300,
        position_seconds: 0,
        image_url: null,
      },
      feed: { id: 91, title: "Detail Feed", image_url: null },
    },
    {
      episode: {
        id: 9102,
        title: "Playlist Episode Two",
        audio_url: "/api/podcast/episode/9102/audio",
        published_at: "2026-06-27T00:00:00.000Z",
        duration_seconds: 360,
        position_seconds: 0,
        image_url: null,
      },
      feed: { id: 91, title: "Detail Feed", image_url: null },
    },
  ];

  await installAuthenticatedSession(page);
  await installStrictApiMock(page, "critical podcast playlist detail", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;

    if (url.pathname === "/api/podcast/episodes/batch") {
      const body = await readJsonBody<{ episode_ids: number[] }>(route);
      batchRequests.push(body);
      const ids = Array.isArray(body.episode_ids) ? body.episode_ids : [];
      await fulfillJson(route, episodes.filter((item) => ids.includes(item.episode.id)));
      return true;
    }

    if (url.pathname === "/api/podcast/favorites/ids") {
      await fulfillJson(route, { episode_ids: [] });
      return true;
    }

    const playlistMatch = url.pathname.match(/^\/api\/podcast\/playlists\/([^/]+)$/);
    if (playlistMatch) {
      if (decodeURIComponent(playlistMatch[1]) !== playlist.id) return false;

      if (route.request().method() === "GET") {
        await fulfillJson(route, playlist);
        return true;
      }

      if (route.request().method() === "PATCH") {
        const body = await readJsonBody(route);
        renames.push(body);
        playlist = {
          ...playlist,
          name: String(body.name || playlist.name),
          updated_at: "2026-06-29T00:00:00.000Z",
        };
        await fulfillJson(route, playlist);
        return true;
      }
    }

    const episodeMatch = url.pathname.match(
      /^\/api\/podcast\/playlists\/([^/]+)\/episodes\/(\d+)(?:\/move)?$/,
    );
    if (episodeMatch) {
      const playlistId = decodeURIComponent(episodeMatch[1]);
      const episodeId = Number(episodeMatch[2]);
      if (playlistId !== playlist.id) return false;

      if (route.request().method() === "POST" && url.pathname.endsWith("/move")) {
        const body = await readJsonBody(route);
        moves.push({ episodeId, ...body });
        playlist = {
          ...playlist,
          items: [...playlist.items].reverse(),
          updated_at: "2026-06-29T00:05:00.000Z",
        };
        await fulfillJson(route, playlist);
        return true;
      }

      if (route.request().method() === "DELETE") {
        removals.push({ episodeId });
        playlist = {
          ...playlist,
          items: playlist.items.filter((item) => item.episode_id !== episodeId),
          updated_at: "2026-06-29T00:10:00.000Z",
        };
        await fulfillJson(route, playlist);
        return true;
      }
    }

    return false;
  });

  return { batchRequests, moves, removals, renames };
}

async function mockWeakPointsApis(page: Page) {
  const requests: Array<Record<string, string>> = [];
  const makeItem = (overrides: Record<string, unknown>) => ({
    text: "context clue",
    item_type: "word",
    encounter_count: 4,
    last_seen_at: "2026-06-28T00:00:00.000Z",
    source_types: ["reading"],
    in_review_queue: true,
    next_review_at: "2026-06-30T00:00:00.000Z",
    review_repetition: 2,
    difficulty_score: 0.82,
    proficiency_status: "learning",
    exposure_count: 4,
    huh_count: 2,
    sample_contexts: [
      {
        source_type: "reading",
        source_id: "epub:weak-book:0",
        context_sentence:
          "The reader used the surrounding paragraph as a context clue before answering.",
        seen_at: "2026-06-28T00:00:00.000Z",
      },
    ],
    ...overrides,
  });

  await installAuthenticatedSession(page);
  await installStrictApiMock(page, "critical weak points", async (route, url) => {
    if (url.pathname === "/api/vocabulary/unfamiliar-items") {
      const requestParams = Object.fromEntries(url.searchParams.entries());
      requests.push(requestParams);
      const itemType = url.searchParams.get("item_type") || "all";
      const query = url.searchParams.get("q") || "";
      const offset = Number(url.searchParams.get("offset") || "0");
      const limit = Number(url.searchParams.get("limit") || "40");

      if (query === "phrase" || itemType === "phrase") {
        await fulfillJson(route, {
          items: [
            makeItem({
              text: "collocation phrase",
              item_type: "phrase",
              encounter_count: 7,
              source_types: ["podcast"],
              sample_contexts: [
                {
                  source_type: "podcast",
                  source_id: "podcast:weak-feed:episode",
                  context_sentence:
                    "This collocation phrase appeared while the learner reviewed a podcast transcript.",
                  seen_at: "2026-06-29T00:00:00.000Z",
                },
              ],
            }),
          ],
          total: 1,
          limit,
          offset,
        });
        return true;
      }

      await fulfillJson(route, {
        items:
          offset > 0
            ? [
                makeItem({
                  text: "syntax pattern",
                  encounter_count: 2,
                  source_types: ["sentence_study"],
                  in_review_queue: false,
                }),
              ]
            : [makeItem({})],
        total: 2,
        limit,
        offset,
      });
      return true;
    }

    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    return false;
  });

  return { requests };
}

async function mockPerformanceApis(page: Page) {
  const requests: Array<Record<string, string>> = [];

  await installAuthenticatedSession(page);
  await installStrictApiMock(page, "critical performance", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;

    if (url.pathname === "/api/performance") {
      requests.push({
        endpoint: "performance",
        ...Object.fromEntries(url.searchParams.entries()),
      });
      await fulfillJson(route, {
        study_time: { total_minutes: 125 },
        reading_stats: {
          total_words: 2468,
          articles_count: 9,
        },
      });
      return true;
    }

    if (url.pathname === "/api/sentence-study/profile") {
      requests.push({ endpoint: "sentence-profile" });
      await fulfillJson(route, {
        recommendation: "Keep reviewing context-rich sentences.",
        clear_rate: 0.72,
        unclear_count: 3,
        vocab_gap_count: 2,
        grammar_gap_count: 1,
        meaning_gap_count: 0,
        collocation_gap_count: 1,
        total_sentences_studied: 25,
        clear_count: 18,
      });
      return true;
    }

    if (url.pathname === "/api/performance/study-time") {
      requests.push({
        endpoint: "study-time",
        ...Object.fromEntries(url.searchParams.entries()),
      });
      await fulfillJson(route, {
        daily: [
          {
            date: "2026-06-28",
            label: "Jun 28",
            total: 3600,
            reading: 1200,
            visual_reading: 300,
            sentence_study: 900,
            voice: 300,
            review: 300,
            podcast: 600,
            podcast_normal: 420,
            podcast_intensive: 180,
          },
        ],
        podcast_channels: [
          {
            feed_id: 7,
            title: "Performance Feed",
            image_url: null,
            total_seconds: 600,
            total_minutes: 10,
          },
        ],
      });
      return true;
    }

    return false;
  });

  return { requests };
}

async function mockSettingsApis(page: Page) {
  await installAuthenticatedSession(page);
  await installStrictApiMock(page, "critical settings", async (route, url) => {
    switch (url.pathname) {
      case "/api/settings/wordbooks":
        await fulfillJson(route, {
          items: [
            {
              id: 6101,
              name: "Core Review Words",
              is_active: true,
              entry_count: 3,
              created_at: "2026-06-28T00:00:00.000Z",
              updated_at: "2026-06-28T00:00:00.000Z",
            },
          ],
        });
        return true;
      case "/api/settings/wordbooks/active-entries":
        await fulfillJson(route, {
          words: ["context", "phrase", "review"],
          total: 3,
        });
        return true;
      case "/api/dictionary/sources":
        await fulfillJson(route, {
          items: [
            {
              source_id: "free_ecdict",
              display_name: "Free ECDICT",
              kind: "free",
              status: "ready",
              capabilities: ["entry"],
              entry_count: 1200,
              license: { redistributable: true },
            },
            {
              source_id: "learner_terms",
              display_name: "Learner Terms",
              kind: "custom",
              status: "ready",
              capabilities: ["entry"],
              entry_count: 42,
              license: { redistributable: true },
            },
          ],
        });
        return true;
      case "/api/dictionary/local-imports/capabilities":
        await fulfillJson(route, {
          available: false,
          reason: "disabled",
          message: "Dictionary import disabled in E2E.",
          source_roots: [],
          work_dir: null,
          work_dir_writable: false,
          max_concurrent_jobs: 0,
        });
        return true;
      default:
        if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
        return false;
    }
  });
}

async function mockVoicePracticeApis(page: Page) {
  const sessionStarts: Array<Record<string, unknown>> = [];
  const sessionEnds: Array<Record<string, unknown>> = [];
  const interactions: Array<Record<string, unknown>> = [];
  const contextRequests: Array<Record<string, unknown>> = [];
  const inspectRequests: Array<Record<string, string>> = [];
  const nextContentRequests: Array<Record<string, string>> = [];
  const ttsTexts: string[] = [];

  await installAuthenticatedSession(page);
  await installDeterministicAudio(page);
  await page.addInitScript(() => {
    const speechSynthesis = {
      cancel() {},
      getVoices() {
        return [];
      },
      onvoiceschanged: null,
      speak(utterance: SpeechSynthesisUtterance) {
        utterance.onstart?.(new Event("start") as SpeechSynthesisEvent);
        utterance.onend?.(new Event("end") as SpeechSynthesisEvent);
      },
    };

    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: speechSynthesis,
    });
  });

  await installStrictApiMock(page, "critical voice practice", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;

    switch (url.pathname) {
      case "/api/books/":
        await fulfillJson(route, [
          { code: "cet4", name: "CET-4 Core" },
          { code: "coca20000", name: "COCA 20000" },
        ]);
        return true;
      case "/api/voice-session/start":
        sessionStarts.push(await readJsonBody(route));
        await fulfillJson(route, { session_id: 99001 });
        return true;
      case "/api/voice-session/heartbeat":
        await fulfillJson(route, { ok: true });
        return true;
      case "/api/voice-session/end":
        sessionEnds.push(await readJsonBody(route));
        await fulfillJson(route, { ok: true });
        return true;
      case "/api/voice-practice/next-content":
        nextContentRequests.push(Object.fromEntries(url.searchParams.entries()));
        await fulfillJson(route, {
          text: url.searchParams.has("exclude")
            ? "Careful listeners infer a replacement sentence from nearby clues."
            : "Context helps careful listeners infer meaning.",
          source_word: "context",
          definition: "surrounding words or facts that clarify meaning",
          translation: "语境",
          highlights: ["Context"],
        });
        return true;
      case "/api/voice-practice/word-examples":
        expect(url.searchParams.get("word")).toBe("context");
        await fulfillJson(route, {
          word: "context",
          entries: [
            {
              senses: [
                {
                  index: "1",
                  definition: "surrounding words or facts that clarify meaning",
                  grammar_pattern: "noun",
                  examples: [
                    {
                      text: "Readers use context to infer new vocabulary.",
                      translation: "读者利用语境推断新词。",
                    },
                    {
                      text: "The wider context changed the meaning of the phrase.",
                      translation: "更广的语境改变了这个短语的含义。",
                    },
                  ],
                },
              ],
            },
          ],
          total_examples: 2,
          total_senses: 1,
        });
        return true;
      case "/api/voice-practice/context":
        contextRequests.push(await readJsonBody(route));
        await fulfillJson(route, {
          scenario:
            "A listener uses surrounding words to understand the sentence: Context helps careful listeners infer meaning.",
        });
        return true;
      case "/api/voice-practice/interact": {
        const body = await readJsonBody(route);
        interactions.push(body);
        if (body.user_intention === "huh") {
          await fulfillJson(route, {
            audio_text:
              "It means using surrounding words to understand meaning.",
            next_step: "explain_en",
          });
          return true;
        }

        await fulfillJson(route, {
          audio_text: "Great. Listen for the next context clue.",
          next_step: "original",
        });
        return true;
      }
      case "/api/inspect":
        inspectRequests.push(Object.fromEntries(url.searchParams.entries()));
        await fulfillJson(route, { ok: true });
        return true;
      case "/api/tts":
        ttsTexts.push(url.searchParams.get("text") || "");
        await route.fulfill({
          status: 200,
          contentType: "audio/mpeg",
          body: "",
        });
        return true;
      default:
        return false;
    }
  });

  return {
    contextRequests,
    inspectRequests,
    interactions,
    nextContentRequests,
    sessionEnds,
    sessionStarts,
    ttsTexts,
  };
}

async function mockPodcastReviewDetailApis(page: Page) {
  const sessionStarts: Array<Record<string, unknown>> = [];
  const progressWrites: Array<Record<string, unknown>> = [];
  const completions: Array<Record<string, unknown>> = [];

  await installAuthenticatedSession(page);
  await page.addInitScript(() => {
    Object.defineProperty(HTMLMediaElement.prototype, "play", {
      configurable: true,
      writable: true,
      value: async function play() {
        this.dispatchEvent(new Event("loadedmetadata"));
        this.dispatchEvent(new Event("canplay"));
        this.dispatchEvent(new Event("play"));
        this.dispatchEvent(new Event("playing"));
      },
    });
    Object.defineProperty(HTMLMediaElement.prototype, "pause", {
      configurable: true,
      writable: true,
      value: function pause() {
        this.dispatchEvent(new Event("pause"));
      },
    });

    class FakeAudioNode {
      connect() {
        return this;
      }
      start() {}
      stop() {}
    }
    class FakeGainNode extends FakeAudioNode {
      gain = {
        setValueAtTime() {},
        exponentialRampToValueAtTime() {},
      };
    }
    class FakeOscillatorNode extends FakeAudioNode {
      type = "triangle";
      frequency = {
        setValueAtTime() {},
      };
    }
    class FakeAudioContext {
      currentTime = 0;
      destination = {};
      createOscillator() {
        return new FakeOscillatorNode();
      }
      createGain() {
        return new FakeGainNode();
      }
      async close() {}
    }

    Object.defineProperty(window, "AudioContext", {
      configurable: true,
      writable: true,
      value: FakeAudioContext,
    });
  });

  const reviewItem = {
    id: 93001,
    title: "Podcast Review Episode",
    subtitle: "Detail review feed",
    content_scope_id: "9301",
    metadata: {
      episode_id: 9301,
      source_title: "Detail review feed",
    },
  };
  const reviewSignals = [
    {
      id: 93011,
      signal_key: "signal-one",
      sentence_text: "The speaker used context to resolve a subtle phrase.",
      sentence_index: 0,
      review_fail_count: 1,
      start_time_seconds: 0,
      end_time_seconds: 4,
    },
    {
      id: 93012,
      signal_key: "signal-two",
      sentence_text: "A follow up sentence checks whether the meaning is clear.",
      sentence_index: 1,
      review_fail_count: 0,
      start_time_seconds: 4,
      end_time_seconds: 8,
    },
  ];

  await installStrictApiMock(page, "critical podcast review detail", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;

    switch (url.pathname) {
      case "/api/content-review/items/93001":
        await fulfillJson(route, reviewItem);
        return true;
      case "/api/content-review/items/93001/signals":
        await fulfillJson(route, reviewSignals);
        return true;
      case "/api/content/player/podcast/9301":
        await fulfillJson(route, {
          id: "podcast:9301",
          source_type: "podcast",
          title: "Podcast Review Episode",
          audio_url: "/api/podcast/episode/9301/audio",
          metadata: { episode_id: 9301 },
          blocks: reviewSignals.map((signal) => ({
            type: "audio_segment",
            text: signal.sentence_text,
            sentences: [signal.sentence_text],
            start_time: signal.start_time_seconds,
            end_time: signal.end_time_seconds,
          })),
        });
        return true;
      case "/api/podcast/episode/9301/playback-token":
        await fulfillJson(route, { media_token: null });
        return true;
      case "/api/podcast/episode/9301/audio":
      case "/api/podcast/episode/9301/download":
        await route.fulfill({
          status: 204,
          contentType: "audio/mpeg",
          body: "",
        });
        return true;
      case "/api/content-review/items/93001/sessions":
        sessionStarts.push(await readJsonBody(route));
        await fulfillJson(route, {
          review_session_id: 94001,
          progress_state: null,
        });
        return true;
      case "/api/content-review/items/93001/sessions/94001/progress":
        progressWrites.push(await readJsonBody(route));
        await fulfillJson(route, { ok: true });
        return true;
      case "/api/content-review/items/93001/complete":
        completions.push(await readJsonBody(route));
        await fulfillJson(route, { ok: true });
        return true;
      case "/api/review/queue":
        await fulfillJson(route, { count: 0, items: [] });
        return true;
      case "/api/content-review/reading/queue":
        await fulfillJson(route, { due_count: 0, total_count: 0, items: [] });
        return true;
      case "/api/content-review/podcast/queue":
        await fulfillJson(route, { due_count: 0, total_count: 0, items: [] });
        return true;
      default:
        return false;
    }
  });

  return { completions, progressWrites, sessionStarts };
}

async function mockAudiobookApis(page: Page) {
  const progressWrites: Array<Record<string, unknown>> = [];

  await installAuthenticatedSession(page);
  await installDeterministicAudio(page);
  await installStrictApiMock(page, "critical audiobook", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (await fulfillDictionaryRoute(route, url)) return true;

    switch (url.pathname) {
      case "/api/content/audiobook/":
        await fulfillJson(route, [
          {
            id: audiobookId,
            title: "Critical Audio Book",
            author: "Lumora Audio",
            has_subtitles: true,
            track_count: 2,
            transcript_status: "completed",
          },
        ]);
        return true;
      case `/api/content/audiobook/${audiobookId}`: {
        const track = Number(url.searchParams.get("track") || "0");
        await fulfillJson(route, buildAudiobookBundle(track));
        return true;
      }
      case `/api/content/audiobook/${audiobookId}/progress`:
        if (route.request().method() === "PUT") {
          progressWrites.push(await readJsonBody(route));
        }
        await fulfillJson(route, {
          track_index: Number(url.searchParams.get("track") || "0"),
          position_seconds: 0,
          duration_seconds: 12,
          is_finished: false,
          last_mode: "casual",
        });
        return true;
      case `/api/content/audiobook/${audiobookId}/audio`:
        await route.fulfill({
          status: 204,
          contentType: "audio/mpeg",
          body: "",
        });
        return true;
      case "/api/sentence-study/detect-collocations-batch": {
        const body = await readJsonBody<{ sentences: string[] }>(route);
        await fulfillJson(route, {
          results: Object.fromEntries((body.sentences || []).map((s) => [s, []])),
        });
        return true;
      }
      default:
        return false;
    }
  });

  return { progressWrites };
}

async function mockPdfApis(page: Page) {
  const progressWrites: Array<Record<string, unknown>> = [];
  const deletedHighlights: number[] = [];
  const ocrScans: Array<Record<string, unknown>> = [];

  await installAuthenticatedSession(page);
  await installStrictApiMock(page, "critical pdf", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;

    switch (url.pathname) {
      case "/api/content/bundle":
        expect(url.searchParams.get("source_id")).toBe(pdfSourceId);
        await fulfillJson(route, buildPdfBundle());
        return true;
      case "/api/content/progress":
        if (route.request().method() === "PUT") {
          progressWrites.push(await readJsonBody(route));
          await fulfillJson(route, {
            source_type: "pdf",
            source_id: pdfSourceId,
            anchor: { kind: "page", index: 2 },
            updated_at: "2026-06-29T00:00:00.000Z",
            is_completed: false,
          });
          return true;
        }

        expect(url.searchParams.get("source_type")).toBe("pdf");
        expect(url.searchParams.get("source_id")).toBe(pdfSourceId);
        await fulfillJson(route, {
          source_type: "pdf",
          source_id: pdfSourceId,
          anchor: { kind: "page", index: 1 },
          updated_at: "2026-06-28T00:00:00.000Z",
          is_completed: false,
        });
        return true;
      case "/api/content/ocr": {
        expect(url.searchParams.get("source_id")).toBe(pdfSourceId);
        await fulfillJson(route, {
          status: "missing",
          source_id: pdfSourceId,
          result: null,
        });
        return true;
      }
      case "/api/content/ocr/scan": {
        const body = await readJsonBody(route);
        ocrScans.push(body);
        await fulfillJson(route, {
          status: "ready",
          source_id: pdfSourceId,
          result: {
            source_id: pdfSourceId,
            target: { kind: "page", id: "2", index: 2 },
            status: "ready",
            image_width: 800,
            image_height: 1000,
            coordinate_space: "original_image_pixels",
            coordinate_unit: "pixel",
            geometry_backprojected: true,
            regions: [
              {
                id: "ocr-region-1",
                text: "OCR extracted context",
                reading_order: 1,
                bbox: { x: 120, y: 160, width: 260, height: 48 },
                confidence: 0.98,
                recognition_confidence: 0.98,
                geometry_quality: "provider",
                geometry_source: "line_detector",
              },
            ],
          },
        });
        return true;
      }
      case "/api/content/annotations":
        expect(url.searchParams.get("source_type")).toBe("pdf");
        expect(url.searchParams.get("source_id")).toBe(pdfSourceId);
        await fulfillJson(route, {
          items: [
            {
              id: 7701,
              user_id: "e2e-user",
              source_type: "pdf",
              source_id: pdfSourceId,
              annotation_type: "highlight",
              page_index: 1,
              text: "Saved PDF context highlight",
              rects: [{ left: 0.12, top: 0.14, width: 0.32, height: 0.05 }],
              color: "yellow",
              coordinate_space: "page_normalized_top_left_v1",
              page_box: "cropBox",
              page_width: 800,
              page_height: 1000,
              page_rotation: 0,
              selector: {
                kind: "pdf-text-range",
                exact: "Saved PDF context highlight",
              },
              created_at: "2026-06-28T00:00:00.000Z",
              updated_at: "2026-06-28T00:00:00.000Z",
            },
          ],
        });
        return true;
      case "/api/content/asset":
        await route.fulfill({
          status: 200,
          contentType: "image/png",
          body: transparentPng,
        });
        return true;
      default: {
        const deleteMatch = url.pathname.match(
          /^\/api\/content\/annotations\/(\d+)$/,
        );
        if (deleteMatch && route.request().method() === "DELETE") {
          deletedHighlights.push(Number(deleteMatch[1]));
          await fulfillJson(route, { status: "deleted" });
          return true;
        }

        return false;
      }
    }
  });

  return { deletedHighlights, ocrScans, progressWrites };
}

async function mockComicApis(page: Page) {
  const progressWrites: Array<Record<string, unknown>> = [];

  await installAuthenticatedSession(page);
  await installStrictApiMock(page, "critical comic", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (await fulfillDictionaryRoute(route, url)) return true;

    switch (url.pathname) {
      case "/api/content/catalog/comic":
        await fulfillJson(route, {
          source_type: "comic",
          items: [
            {
              id: comicItemId,
              source_id: comicSourceId,
              title: "Critical Comic",
              format: "CBZ",
              page_count: 3,
              card_state: "continue",
              progress: {
                source_type: "comic",
                source_id: comicSourceId,
                anchor: { kind: "page", index: 1 },
                updated_at: "2026-06-28T00:00:00.000Z",
                is_completed: false,
              },
              progress_percent: 66,
              last_read_at: "2026-06-28T00:00:00.000Z",
            },
          ],
        });
        return true;
      case "/api/content/bundle":
        if (url.searchParams.get("source_id") !== comicSourceId) return false;
        await fulfillJson(route, {
          id: comicSourceId,
          source_type: "comic",
          title: "Critical Comic",
          blocks: [
            {
              type: "image",
              page_index: 0,
              image_path: "pages/0.png",
              image_width: 800,
              image_height: 1200,
              alt: "Critical Comic Page 1",
            },
            {
              type: "image",
              page_index: 1,
              image_path: "pages/1.png",
              image_width: 800,
              image_height: 1200,
              alt: "Critical Comic Page 2",
            },
            {
              type: "image",
              page_index: 2,
              image_path: "pages/2.png",
              image_width: 800,
              image_height: 1200,
              alt: "Critical Comic Page 3",
            },
          ],
          metadata: { page_count: 3 },
        });
        return true;
      case "/api/content/progress":
        if (route.request().method() === "PUT") {
          progressWrites.push(await readJsonBody(route));
        }
        await fulfillJson(route, {
          source_type: "comic",
          source_id: comicSourceId,
          anchor: { kind: "page", index: 1 },
          updated_at: "2026-06-28T00:00:00.000Z",
          is_completed: false,
        });
        return true;
      case "/api/content/ocr":
        await fulfillJson(route, {
          status: "missing",
          source_id: comicSourceId,
          result: null,
        });
        return true;
      case "/api/content/activity":
        await fulfillJson(route, { status: "ok" });
        return true;
      case "/api/content/asset":
        await route.fulfill({
          status: 200,
          contentType: "image/png",
          body: transparentPng,
        });
        return true;
      default:
        return false;
    }
  });

  return { progressWrites };
}

async function mockReviewApis(page: Page) {
  const completions: Array<Record<string, unknown>> = [];
  let completed = false;
  const reviewItem = {
    id: 501,
    source_id: "epub:review-book:0",
    difficulty_type: "manual",
    sentence_text: "A careful learner checks context before answering.",
    highlighted_items: ["context"],
    repetition: 1,
    interval_days: 2,
    source_title: "Review Book",
    chapter_title: "Review Chapter",
  };

  await installAuthenticatedSession(page);
  await installStrictApiMock(page, "critical review", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (await fulfillDictionaryRoute(route, url)) return true;

    switch (url.pathname) {
      case "/api/review/queue": {
        const limit = url.searchParams.get("limit");
        if (limit === "4") {
          await fulfillJson(route, {
            count: completed ? 0 : 1,
            items: completed ? [] : [reviewItem],
          });
          return true;
        }
        await fulfillJson(route, {
          items: completed ? [] : [reviewItem],
        });
        return true;
      }
      case "/api/content-review/reading/queue":
      case "/api/content-review/podcast/queue":
        await fulfillJson(route, {
          due_count: 0,
          total_count: 0,
          items: [],
        });
        return true;
      case "/api/sentence-study/detect-collocations-batch": {
        const body = await readJsonBody<{ sentences: string[] }>(route);
        await fulfillJson(route, {
          results: Object.fromEntries((body.sentences || []).map((s) => [s, []])),
        });
        return true;
      }
      case "/api/review/complete":
        completions.push(await readJsonBody(route));
        completed = true;
        await fulfillJson(route, {
          next_review_at: "2026-06-29T00:00:00.000Z",
          new_interval: 3,
        });
        return true;
      default:
        return false;
    }
  });

  return { completions };
}

test("protected route redirects to login and login enters the nav shell", async ({
  page,
}) => {
  const { loginRequests } = await mockLoginFlowApis(page);

  await page.goto("/reading");

  await expect(page.getByRole("heading", { name: "Welcome Back" })).toBeVisible();
  await expect(page).toHaveURL(/\/login/);

  await page.getByLabel("Email Address").fill("reader@example.com");
  await page.getByLabel("Password").fill("secret123");
  await page.getByRole("button", { name: /sign in/i }).click();

  await expect(page).toHaveURL(/\/nav/);
  await expect(page.getByText("Pick up where you left off.")).toBeVisible();
  expect(loginRequests).toHaveLength(1);
  expect(loginRequests[0]).toMatchObject({
    email: "reader@example.com",
    password: "secret123",
  });
});

test("login failure keeps the user on the login page with server feedback", async ({
  page,
}) => {
  const { loginRequests } = await mockLoginFailureApis(page);

  await page.goto("/login");

  await page.getByLabel("Email Address").fill("reader@example.com");
  await page.getByLabel("Password").fill("wrong-password");
  await page.getByRole("button", { name: /sign in/i }).click();

  await expect(page.getByText("Invalid credentials")).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
  expect(loginRequests).toEqual([
    {
      email: "reader@example.com",
      password: "wrong-password",
    },
  ]);
});

test("registration creates an account and enters the authenticated nav shell", async ({
  page,
}) => {
  const { loginRequests, registerRequests } = await mockRegisterFlowApis(page);

  await page.goto("/register");

  await expect(
    page.getByRole("heading", { name: /Join LumoraLingo/ }),
  ).toBeVisible();
  await page.getByLabel("Email *").fill("new-reader@example.com");
  await page.getByLabel("Username (optional)").fill("new-reader");
  await page.locator("#password").fill("Secure123!");
  await page.locator("#confirmPassword").fill("Secure123!");
  await page.getByRole("button", { name: "Create Account" }).click();

  await expect(page).toHaveURL(/\/nav/);
  await expect(page.getByText("Pick up where you left off.")).toBeVisible();
  expect(registerRequests).toEqual([
    {
      email: "new-reader@example.com",
      password: "Secure123!",
      username: "new-reader",
    },
  ]);
  expect(loginRequests).toEqual([
    {
      email: "new-reader@example.com",
      password: "Secure123!",
    },
  ]);
});

test("source library opens a local book into reading and performs lookup", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-06-29T12:00:00Z") });
  const { activityRequests, lookupTerms, openedModes } = await mockSourceToReadingApis(page);

  await page.goto("/sources");

  await expect(page.getByRole("heading", { name: "Local Library" })).toBeVisible();
  await page.getByRole("button", { name: /Open Critical Reading Book details/ }).click();
  await expect(
    page.getByRole("heading", { name: "Critical Reading Book" }),
  ).toBeVisible();

  await page.locator("button", { hasText: "Reading" }).click();

  await expect(page).toHaveURL(/\/reading\?source_id=epub%3Acritical-book%3A0/);
  await expect(
    page.getByRole("heading", { name: "Critical Reading Book" }),
  ).toBeVisible();
  await expect(page.getByText(/precise learner checked/)).toBeVisible();

  await page.locator('[data-word="precise"]').first().click();

  await expect
    .poll(() => lookupTerms)
    .toContain("precise");
  expect(openedModes).toEqual([{ mode: "reading" }]);

  await page.clock.fastForward(31_000);

  await expect
    .poll(() => activityRequests)
    .toContainEqual(
      expect.objectContaining({
        source_type: "epub",
        source_id: readingSourceId,
        mode: "reading",
        anchor: {
          kind: "sentence",
          index: expect.any(Number),
        },
      }),
    );

  const activityAnchor = activityRequests.find(
    (request) => request.source_id === readingSourceId,
  )?.anchor as { kind?: string; index?: number } | undefined;
  expect(activityAnchor?.index).toBeGreaterThanOrEqual(0);
  expect(activityAnchor?.index).toBeLessThan(2);
});

test("source library blocks failed indexed books and refreshes the reading shelf", async ({
  page,
}) => {
  const { openRequests, refreshRequests } = await mockBlockedSourceLibraryApis(page);

  await page.goto("/sources");

  await expect(page.getByRole("heading", { name: "Local Library" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Open Blocked Reading Book/ }),
  ).toBeVisible();
  await expect(page.getByLabel("Index status: DRM blocked")).toBeVisible();

  await page.getByRole("button", { name: /Open Blocked Reading Book/ }).click();

  await expect(
    page.getByRole("heading", { name: "Blocked Reading Book" }),
  ).toBeVisible();
  await expect(page.getByText("DRM blocked. Import a DRM-free EPUB instead.")).toBeVisible();

  await expect(page.locator("button", { hasText: "Reading" })).toBeDisabled();
  await expect(page.locator("button", { hasText: "Sentence Study" })).toBeDisabled();

  await page.getByRole("button", { name: "Back to Library" }).click();
  await page.getByRole("button", { name: "Refresh shelf" }).click();

  await expect
    .poll(() => refreshRequests)
    .toEqual([{ method: "POST", scope: "reading", wait: "false" }]);
  expect(openRequests).toHaveLength(0);
});

test("sentence study completes an article through overview and unclear scaffolding", async ({
  page,
}) => {
  const {
    collocationRequests,
    overviewRequests,
    records,
    simplifyRequests,
  } = await mockSentenceStudyApis(page);

  await page.goto(
    `/sentence-study?source_id=${encodeURIComponent(sentenceStudySourceId)}`,
  );

  await expect(
    page.getByRole("heading", { name: "Critical Sentence Study Article" }),
  ).toBeVisible();
  await expect(
    page.getByText(/context helps readers infer meaning/),
  ).toBeVisible();
  await expect
    .poll(() => overviewRequests)
    .toEqual([
      {
        title: "Critical Sentence Study Article",
        full_text: sentenceStudySentences.join(" "),
        total_sentences: sentenceStudySentences.length,
      },
    ]);

  await page.getByRole("button", { name: "Start Deep Study" }).click();

  await expect(page.getByText("1 / 2")).toBeVisible();
  await expect(page.getByText(sentenceStudySentences[0])).toBeVisible();
  await expect
    .poll(() =>
      collocationRequests.some(
        (request) => request.sentence === sentenceStudySentences[0],
      ),
    )
    .toBe(true);

  await page.getByRole("button", { name: "Unclear" }).click();

  await expect(page.getByText(/Vocabulary clue: context means/)).toBeVisible();
  await expect
    .poll(() => simplifyRequests)
    .toEqual([
      {
        sentence: sentenceStudySentences[0],
        simplify_type: "meaning",
        stage: 1,
        prev_sentence: null,
        next_sentence: sentenceStudySentences[1],
      },
    ]);

  await page.getByRole("button", { name: "Got it" }).click();

  await expect(page.getByText("2 / 2")).toBeVisible();
  await expect(page.getByText(sentenceStudySentences[1])).toBeVisible();
  await expect
    .poll(() =>
      records.some(
        (record) =>
          record.initial_response === "unclear" &&
          record.unclear_choice === "meaning" &&
          record.sentence_index === 0 &&
          record.sentence_text === sentenceStudySentences[0] &&
          record.simplified_response === "got_it",
      ),
    )
    .toBe(true);

  await page.getByRole("button", { name: "Clear", exact: true }).click();

  await expect(page.getByText("Session Complete")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Critical Sentence Study Article" }),
  ).toBeVisible();
  await expect(page.getByText("50%")).toBeVisible();
  await expect(page.getByText("Review Content")).toBeVisible();
  await expect
    .poll(() =>
      records.some(
        (record) =>
          record.initial_response === "clear" &&
          record.sentence_index === 1 &&
          record.sentence_text === sentenceStudySentences[1],
      ),
    )
    .toBe(true);
});

test("podcast feed opens an episode and starts normal playback", async ({
  page,
}) => {
  const { sessionStarts } = await mockPodcastApis(page);

  await page.goto("/podcast");

  await expect(page.getByText("Critical Feed")).toBeVisible();
  await page.getByText("Critical Feed").click();

  await expect(
    page.getByRole("heading", { name: "Critical Feed" }),
  ).toBeVisible();
  await expect(page.getByText("Critical Podcast Episode")).toBeVisible();

  await page.locator('button[title="Play"]').first().click();

  await expect
    .poll(() => sessionStarts)
    .toHaveLength(1);
  expect(sessionStarts[0]).toMatchObject({
    episode_id: podcastEpisode.id,
    listening_mode: "normal",
    playback_mode: "channel",
    source_id: String(podcastFeed.id),
  });
  await expect(
    page.getByRole("button", { name: "Open current podcast list" }),
  ).toBeVisible();
});

test("podcast search subscribes and previews a discovered feed", async ({
  page,
}) => {
  const { previews, subscriptions } = await mockPodcastSearchApis(page);

  await page.goto("/podcast/search");

  await expect(
    page.getByPlaceholder("Search podcasts..."),
  ).toBeVisible();
  await page.getByPlaceholder("Search podcasts...").fill("context");
  await page.getByPlaceholder("Search podcasts...").press("Enter");

  await expect(page.getByRole("heading", { name: "Search Results" })).toBeVisible();
  await expect(page.getByText("Searchable Podcast")).toBeVisible();

  await page
    .getByRole("button", { name: "Subscribe to Searchable Podcast" })
    .click();

  await expect
    .poll(() => subscriptions)
    .toEqual([{ rss_url: "https://example.com/searchable.xml" }]);
  await expect(
    page.getByRole("button", { name: "Subscribed to Searchable Podcast" }),
  ).toBeVisible();

  await page.getByRole("heading", { name: "Searchable Podcast" }).click();

  await expect
    .poll(() => previews)
    .toEqual([{ rss_url: "https://example.com/searchable.xml" }]);
  await expect(page).toHaveURL(/\/podcast\/feed\/9/);
  await expect(
    page.getByRole("heading", { name: "Searchable Podcast" }),
  ).toBeVisible();
  await expect(page.getByText("Previewed Search Episode")).toBeVisible();
});

test("podcast favorites groups channels and removes a favorite episode", async ({
  page,
}) => {
  const { removals } = await mockPodcastFavoritesApis(page);

  await page.goto("/podcast/favorites");

  await expect(page.getByText("Favorite Context Episode")).toBeVisible();
  await expect(page.getByText("Saved Listening Episode")).toBeVisible();

  await page.getByRole("button", { name: "Group by channel" }).click();

  await expect(page.getByRole("button", { name: /Favorite Feed Alpha/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Favorite Feed Beta/ })).toBeVisible();

  await page.locator('button[title="Remove favorite"]:visible').first().click();

  await expect
    .poll(() => removals)
    .toEqual([8101]);
  await expect(page.getByText("Favorite Context Episode")).toHaveCount(0);
  await expect(page.getByText("Saved Listening Episode")).toBeVisible();
});

test("podcast downloads lists offline episodes and removes a download", async ({
  page,
}) => {
  const { batchRequests, favoriteAdds, offlineEpisodeId } =
    await mockPodcastDownloadsApis(page);

  await page.goto("/podcast/downloads");

  await expect(page.getByText("Downloaded Context Episode")).toBeVisible();
  await expect(page.getByText("Offline Feed")).toBeVisible();
  await expect(
    page.getByRole("status", { name: "Offline downloads status" }),
  ).toContainText("1 Episode");
  await expect(page.getByText("Transcript Ready")).toBeVisible();
  await expect
    .poll(() =>
      batchRequests.some(
        (request) =>
          Array.isArray(request.episode_ids) &&
          request.episode_ids.length === 1 &&
          request.episode_ids[0] === offlineEpisodeId,
      ),
    )
    .toBe(true);

  await page.getByRole("button", { name: "Add to favorites" }).click();

  await expect
    .poll(() => favoriteAdds)
    .toEqual([offlineEpisodeId]);
  await expect(
    page.getByRole("button", { name: "Remove from favorites" }),
  ).toBeVisible();

  await page.locator('button[title="Remove download"]').last().click();

  await expect(page.getByText("No downloads yet")).toBeVisible();
  await expect(page.getByRole("button", { name: "Browse Library" })).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate(() =>
        Object.entries(window.localStorage)
          .filter(([key]) => key.startsWith("offline_episodes::"))
          .map(([, value]) => value),
      ),
    )
    .toEqual(["[]"]);
});

test("podcast playlists can delete an existing playlist and create a new one", async ({
  page,
}) => {
  const { creates, deletes } = await mockPodcastPlaylistsApis(page);

  await page.goto("/podcast/playlists");

  await expect(page.getByText("Focused Listening")).toBeVisible();
  await expect(page.getByText("1 playlists")).toBeVisible();

  await page
    .getByRole("button", { name: "Delete playlist Focused Listening" })
    .click();
  await page
    .getByRole("button", { name: "Confirm delete playlist Focused Listening" })
    .click();

  await expect
    .poll(() => deletes)
    .toEqual(["pl-existing"]);
  await expect(page.getByText("No playlists yet")).toBeVisible();

  await page.getByRole("button", { name: "New Playlist" }).click();
  await page.getByPlaceholder("Playlist name").fill("Context Queue");
  await page.getByRole("button", { name: "Create" }).click();

  await expect
    .poll(() => creates)
    .toEqual([{ name: "Context Queue" }]);
  await expect(page).toHaveURL(/\/podcast\/playlist\/pl-new/);
  await expect(page.getByText("This playlist is empty.")).toBeVisible();
});

test("podcast playlist detail reorders and removes episodes", async ({
  page,
}) => {
  const { batchRequests, moves, removals } = await mockPodcastPlaylistDetailApis(page);

  await page.goto("/podcast/playlist/pl-detail");

  await expect(page.getByText("Playlist Episode One")).toBeVisible();
  await expect(page.getByText("Playlist Episode Two")).toBeVisible();
  await expect
    .poll(() => batchRequests)
    .toEqual([{ episode_ids: [9101, 9102] }]);

  const reorderHandle = page.getByRole("button", {
    name: "Reorder Playlist Episode One",
  });
  const targetHandle = page.getByRole("button", {
    name: "Reorder Playlist Episode Two",
  });
  const sourceBox = await reorderHandle.boundingBox();
  const targetBox = await targetHandle.boundingBox();
  if (!sourceBox || !targetBox) {
    throw new Error("Playlist drag handles are not visible");
  }
  const sourceX = sourceBox.x + sourceBox.width / 2;
  const sourceY = sourceBox.y + sourceBox.height / 2;
  await page.mouse.move(sourceX, sourceY);
  await page.mouse.down();
  await page.mouse.move(sourceX, sourceY + 10, { steps: 3 });
  await expect(page.getByRole("status")).toContainText(
    "was moved over droppable area 9101",
  );
  await page.mouse.move(
    targetBox.x + targetBox.width / 2,
    targetBox.y + targetBox.height / 2,
    { steps: 8 },
  );
  await expect(page.getByRole("status")).toContainText(
    "was moved over droppable area 9102",
  );
  await page.mouse.up();

  await expect
    .poll(() => moves)
    .toEqual([{ episodeId: 9101, direction: "down" }]);

  await page
    .getByRole("button", { name: "Remove Playlist Episode Two" })
    .click();

  await expect
    .poll(() => removals)
    .toHaveLength(1);
});

test("weak points supports expansion, pagination, search, and server filters", async ({
  page,
}) => {
  const { requests } = await mockWeakPointsApis(page);

  await page.goto("/weak-points");

  await expect(page.getByRole("heading", { name: "Weak Points" })).toBeVisible();
  await expect(page.getByText("context clue")).toBeVisible();
  await expect(page.getByText("1 loaded / 2 total unfamiliar items")).toBeVisible();

  await page.getByRole("button", { name: "Expand All" }).click();
  await expect(page.getByText(/surrounding paragraph as a context clue/)).toBeVisible();

  await page.getByRole("button", { name: "Load More" }).click();

  await expect(page.getByText("syntax pattern")).toBeVisible();
  await expect
    .poll(() => requests.some((request) => request.offset === "1"))
    .toBe(true);

  await page.getByPlaceholder("Search weak points").fill("phrase");
  await expect(page.getByText("collocation phrase")).toBeVisible();

  await page.getByRole("button", { name: /Type: All Types/ }).click();
  await page.getByRole("button", { name: "Phrases" }).click();
  await expect
    .poll(() =>
      requests.some(
        (request) => request.item_type === "phrase" && request.q === "phrase",
      ),
    )
    .toBe(true);

  await page.getByRole("button", { name: /Sort: Most Recent/ }).click();
  await page.getByRole("button", { name: "Most Seen" }).click();
  await expect
    .poll(() =>
      requests.some(
        (request) =>
          request.item_type === "phrase" &&
          request.sort === "count" &&
          request.q === "phrase",
      ),
    )
    .toBe(true);
});

test("performance dashboard renders KPI data and refreshes when granularity changes", async ({
  page,
}) => {
  const { requests } = await mockPerformanceApis(page);

  await page.goto("/performance");

  await expect(page.getByText("Total Time")).toBeVisible();
  await expect(page.getByText("2h 5m")).toBeVisible();
  await expect(page.getByText("Words Read")).toBeVisible();
  await expect(page.getByText("2.5k")).toBeVisible();
  await expect(page.getByText("Articles")).toBeVisible();
  await expect(page.getByText("9")).toBeVisible();
  await expect(page.getByText("Clear Rate")).toBeVisible();
  await expect(page.getByText("72%")).toBeVisible();
  await expect(page.getByText("Performance Feed")).toBeVisible();

  await expect
    .poll(() =>
      requests.some(
        (request) =>
          request.endpoint === "performance" &&
          request.days === "30" &&
          request.granularity === "day",
      ),
    )
    .toBe(true);

  await page.getByRole("button", { name: "Week" }).click();

  await expect
    .poll(() =>
      requests.some(
        (request) =>
          request.endpoint === "performance" &&
          request.days === "84" &&
          request.granularity === "week",
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      requests.some(
        (request) =>
          request.endpoint === "study-time" &&
          request.days === "84" &&
          request.granularity === "week",
      ),
    )
    .toBe(true);
});

test("settings persists URL preferences and dictionary source selection", async ({
  page,
}) => {
  await mockSettingsApis(page);

  await page.goto("/settings");

  await expect(page.getByRole("heading", { name: "App & UI" })).toBeVisible();
  await expect(page.getByText("Core Review Words").first()).toBeVisible();
  await expect(page.getByText("3 entries")).toBeVisible();

  await page
    .getByPlaceholder("ws://127.0.0.1:8001/v1/realtime")
    .fill("ws://127.0.0.1:9001/live");
  await page
    .getByPlaceholder("http://127.0.0.1:8000/api/transcribe")
    .fill("http://127.0.0.1:9002/api/transcribe");

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const raw = window.localStorage.getItem("user_settings");
        return raw ? JSON.parse(raw) : null;
      }),
    )
    .toMatchObject({
      realtimeCaptionWsUrl: "ws://127.0.0.1:9001/live",
      transcriptionRemoteUrl: "http://127.0.0.1:9002/api/transcribe",
      activeWordbookWords: ["context", "phrase", "review"],
    });

  const learnerTerms = page.getByRole("checkbox", {
    name: "Learner Terms dictionary source",
  });
  await expect(learnerTerms).toHaveAttribute("aria-checked", "true");
  await learnerTerms.click();
  await expect(learnerTerms).toHaveAttribute("aria-checked", "false");

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const raw = window.localStorage.getItem("user_settings");
        const settings = raw ? JSON.parse(raw) : {};
        return settings.enabledDictionarySourceIds;
      }),
    )
    .toEqual(["free_ecdict"]);
});

test("voice practice starts a session and submits scaffolded interactions", async ({
  page,
}) => {
  const {
    contextRequests,
    inspectRequests,
    interactions,
    nextContentRequests,
    sessionStarts,
    ttsTexts,
  } = await mockVoicePracticeApis(page);

  await page.goto("/voice");

  await expect(page.getByRole("heading", { name: "Voice Practice" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Voice Learning Mode" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /START SESSION/ }).click();

  await expect(
    page.getByText("Context helps careful listeners infer meaning."),
  ).toBeVisible();
  await expect
    .poll(() => sessionStarts)
    .toEqual([{ source_type: "dictionary", source_id: "mixed" }]);
  await expect
    .poll(() => nextContentRequests)
    .toEqual([{}]);
  await expect
    .poll(() =>
      ttsTexts.some((text) =>
        text.includes("Context helps careful listeners infer meaning."),
      ),
    )
    .toBe(true);
  await expect
    .poll(() => contextRequests)
    .toEqual([
      {
        word: "context",
        definition: "surrounding words or facts that clarify meaning",
        target_sentence: "Context helps careful listeners infer meaning.",
      },
    ]);

  await page.getByRole("button", { name: "Definition" }).click();
  await expect(
    page.getByText("surrounding words or facts that clarify meaning"),
  ).toBeVisible();
  await page.getByRole("button", { name: "翻译" }).click();
  await expect(page.getByText("语境")).toBeVisible();

  await page
    .getByRole("button", {
      name: /Context helps careful listeners infer meaning/,
    })
    .click();
  await expect(
    page.getByText(/A listener uses surrounding words/),
  ).toBeVisible();

  await page.getByRole("button", { name: "HUH?" }).click();

  await expect(
    page.getByText("It means using surrounding words to understand meaning."),
  ).toBeVisible();
  await expect
    .poll(() =>
      interactions.some((body) => {
        const context = body.context as Record<string, unknown> | undefined;
        return (
          body.user_intention === "huh" &&
          context?.target_content ===
            "Context helps careful listeners infer meaning." &&
          context?.source_type === "dictionary" &&
          context?.definition ===
            "surrounding words or facts that clarify meaning"
        );
      }),
    )
    .toBe(true);
  await expect
    .poll(() =>
      inspectRequests.some(
        (request) =>
          request.word === "context" &&
          request.source_type === "dictionary" &&
          request.context === "Context helps careful listeners infer meaning.",
      ),
    )
    .toBe(true);

  await page.getByRole("button", { name: "GOT IT" }).click();

  await expect
    .poll(() =>
      interactions.some((body) => body.user_intention === "continue"),
    )
    .toBe(true);
  await expect
    .poll(() =>
      ttsTexts.some((text) =>
        text.includes("Great. Listen for the next context clue."),
      ),
    )
    .toBe(true);
});

test("podcast review detail starts a session, saves progress, and completes", async ({
  page,
}) => {
  const { completions, progressWrites, sessionStarts } =
    await mockPodcastReviewDetailApis(page);

  await page.goto("/review/podcast/93001");

  await expect(page.getByRole("heading", { name: "Podcast Review Episode" })).toBeVisible();
  await expect(page.getByText("1 / 2")).toBeVisible();
  await expect
    .poll(() => sessionStarts)
    .toEqual([{}]);

  await page.getByRole("button", { name: "Still unclear" }).click();
  await page.getByRole("button", { name: "Still unclear" }).click();
  await expect(page.getByText(/The speaker used context/)).toBeVisible();
  await expect
    .poll(() =>
      progressWrites.some((write) => {
        const state = write.progress_state as Record<string, unknown> | undefined;
        const failCounts = state?.session_fail_counts as
          | Record<string, unknown>
          | undefined;
        return failCounts?.["signal-one"] === 2;
      }),
    )
    .toBe(true);

  await page.getByRole("button", { name: "Got it, next" }).click();
  await expect(page.getByText("2 / 2")).toBeVisible();
  await page.getByRole("button", { name: "Got it, next" }).click();

  await expect(
    page.getByRole("heading", {
      name: "Review complete. Ready to schedule the next revisit.",
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Complete Review" }).click();

  await expect
    .poll(() => completions)
    .toHaveLength(1);
  expect(completions[0]).toMatchObject({
    review_session_id: 94001,
    signal_count: 1,
    result_summary: {
      high_difficulty_count: 1,
      reviewed_sentence_count: 2,
    },
  });
  await expect(page).toHaveURL(/\/review\?tab=podcast/);
});

test("audiobook library opens a book and switches chapters", async ({ page }) => {
  const { progressWrites } = await mockAudiobookApis(page);

  await page.goto("/audiobook");

  await expect(page.getByRole("heading", { name: "Audiobooks" })).toBeVisible();
  await page
    .getByRole("button", {
      name: "Open Remote server audiobook Critical Audio Book",
    })
    .click();

  await expect(page).toHaveURL(/\/audiobook\/critical-audio/);
  await expect(page.getByText("First chapter audio context")).toBeVisible();
  await expect(page.getByRole("button", { name: /Chapter 2/ })).toBeVisible();

  await page.getByRole("button", { name: /Chapter 2/ }).click();

  await expect(page).toHaveURL(/track=1/);
  await expect(page.getByText("Second chapter line confirms")).toBeVisible();
  await expect
    .poll(() => progressWrites.some((write) => write.last_mode === "casual"))
    .toBe(true);
});

test("pdf reader restores progress, manages highlights, and scans OCR", async ({
  page,
}) => {
  const { deletedHighlights, ocrScans, progressWrites } =
    await mockPdfApis(page);

  await page.goto(`/pdf/${pdfItemId}`);

  await expect(page.getByRole("heading", { name: "Critical PDF" })).toBeVisible();
  await expect(page.getByText("Page 2 of 3")).toBeVisible();
  await expect(page.getByAltText("Critical PDF Page 2")).toBeVisible();

  await page.getByRole("button", { name: "Highlights" }).click();
  await expect(
    page.getByRole("region", { name: "PDF highlights" }),
  ).toBeVisible();
  await expect(page.getByText("Saved PDF context highlight")).toBeVisible();
  await page.getByRole("button", { name: "Delete highlight 7701" }).click();
  await page
    .getByRole("button", { name: "Confirm delete highlight 7701" })
    .click();

  await expect
    .poll(() => deletedHighlights)
    .toEqual([7701]);
  await expect(page.getByText("No highlights yet.")).toBeVisible();
  await page.getByRole("button", { name: "Close highlights" }).click();

  await page.getByRole("button", { name: "Next page", exact: true }).click();

  await expect(page.getByText("Page 3 of 3")).toBeVisible();
  await expect(page.getByAltText("Critical PDF Page 3")).toBeVisible();
  await expect
    .poll(() =>
      progressWrites.some(
        (write) =>
          write.source_type === "pdf" &&
          write.source_id === pdfSourceId &&
          typeof write.anchor === "object" &&
          write.anchor !== null &&
          "index" in write.anchor &&
          write.anchor.index === 2,
      ),
    )
    .toBe(true);

  await page.getByRole("button", { name: "Reader tools" }).click();
  await page.getByRole("button", { name: "Scan page text" }).click();

  await expect(page.getByText("OCR ready")).toBeVisible();
  await expect
    .poll(() =>
      ocrScans.some((scan) => {
        const target = scan.target as Record<string, unknown> | undefined;
        return (
          scan.source_id === pdfSourceId &&
          target?.kind === "page" &&
          target?.id === "2" &&
          target?.index === 2 &&
          scan.force === true
        );
      }),
    )
    .toBe(true);
});

test("comic library opens a visual reader and restores page progress", async ({
  page,
}) => {
  const { progressWrites } = await mockComicApis(page);

  await page.goto("/comic");

  await expect(
    page.getByRole("heading", { name: "Local comics" }),
  ).toBeVisible();
  await expect(page.getByText("Critical Comic")).toBeVisible();
  await page.getByText("Critical Comic").click();

  await expect(page).toHaveURL(/\/comic\/critical-comic/);
  await expect(page.getByText("Critical Comic").first()).toBeVisible();
  await expect(page.getByRole("banner").getByText("Page 2/3")).toBeVisible();

  await page.getByRole("button", { name: "Next page" }).click();

  await expect(page.getByRole("banner").getByText("Page 3/3")).toBeVisible();
  await expect
    .poll(() =>
      progressWrites.some(
        (write) =>
          write.source_type === "comic" &&
          write.source_id === comicSourceId &&
          typeof write.anchor === "object" &&
          write.anchor !== null &&
          "index" in write.anchor &&
          write.anchor.index === 2,
      ),
    )
    .toBe(true);
});

test("review hub launches sentence review and submits a grade", async ({
  page,
}) => {
  const { completions } = await mockReviewApis(page);

  await page.goto("/review");

  await expect(
    page.getByRole("heading", { name: "Sentence Review" }),
  ).toBeVisible();
  await page.getByRole("link", { name: /Continue sentence review/ }).click();

  await expect(page).toHaveURL(/\/review\/sentences/);
  await expect(
    page.getByText("A careful learner checks context before answering."),
  ).toBeVisible();

  await page.getByRole("button", { name: /Easy/ }).click();

  await expect
    .poll(() => completions)
    .toHaveLength(1);
  expect(completions[0]).toMatchObject({
    item_id: 501,
    quality: 5,
  });
  await expect(page.getByRole("heading", { name: "All Caught Up" })).toBeVisible();
});
