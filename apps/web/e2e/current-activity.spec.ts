import { expect, test, type Page, type Route } from "@playwright/test";
import { createPcmS16leWavHeader } from "../../../packages/api/src/endpoints/speechSynthesis";
import {
  fulfillNavBootstrapRoute as fulfillPassiveBootstrapRoute,
  fulfillDictionaryRoute,
  fulfillReadingResponse,
  fulfillReadingBookRoute,
} from "./helpers/apiMock";
import {
  fulfillActivityReceipt,
  fulfillIdleInteractionRoute,
  assertInteractionRequestMethod,
  interactionIdleGetPaths,
  fulfillPlayerCore,
  readingUnits,
  contentProgressProtocol,
  learningProtocol,
  studyData,
  interactionRevision,
} from "./helpers/interactionLocalData";

const smokeUser = {
  id: "current-activity-user",
  email: "context@example.com",
  username: "context",
  avatar_url: null,
  role: "user",
  is_active: true,
  created_at: "2026-06-28T00:00:00.000Z",
};

const readingSourceId = "epub:context-demo:0";
const readingFirstSentence =
  "The learner noticed a subtle phrase in the paragraph.";
const readingSecondSentence = "That phrase became useful context for review.";

const podcastEpisodeId = "42";
const globalPodcastEpisodeId = "99";
const globalPodcastAudioUrl = `https://podcast-audio.test/episodes/${globalPodcastEpisodeId}.mp3`;
const audiobookId = "context-audiobook";
const podcastSegments = [
  {
    type: "audio_segment",
    text: "Context audio opens with a useful sentence.",
    sentences: ["Context audio opens with a useful sentence."],
    start_time: 0,
    end_time: 4,
  },
  {
    type: "audio_segment",
    text: "The transcript keeps nearby material available.",
    sentences: ["The transcript keeps nearby material available."],
    start_time: 4,
    end_time: 8,
  },
  {
    type: "audio_segment",
    text: "A later line should remain bounded in the payload.",
    sentences: ["A later line should remain bounded in the payload."],
    start_time: 8,
    end_time: 12,
  },
];
const audiobookSegments = [
  {
    type: "audio_segment",
    text: "Audiobook context begins with a timeline sentence.",
    sentences: ["Audiobook context begins with a timeline sentence."],
    start_time: 0,
    end_time: 5,
  },
  {
    type: "audio_segment",
    text: "A second chapter line remains nearby.",
    sentences: ["A second chapter line remains nearby."],
    start_time: 5,
    end_time: 11,
  },
];

const audiobook = {
  id: audiobookId,
  title: "Context Audiobook",
  source_kind: "operator",
  canonical_id: audiobookId,
  track_count: 1,
  has_subtitles: true,
  transcript_status: "completed",
  managed: false,
  subscribed: false,
};
const chapter = {
  track_id: "context-track",
  track_index: 0,
  display_order: 0,
  title: "Context Audiobook Chapter",
  duration_seconds: 11,
  start_time_seconds: 0,
  end_time_seconds: 11,
  availability: "available",
  transcript_status: "ready",
  media_revision: interactionRevision,
};

const currentActivityApiMethods = {
  GET: [
    ...interactionIdleGetPaths,
    "/api/auth/me",
    "/api/settings/preferences",
    "/api/settings/ai-consent",
    "/api/settings/wordbooks",
    "/api/settings/wordbooks/active-entries",
    "/api/voice/captions/capability",
    "/api/content/uploads/sessions",
    "/api/content/continue",
    "/api/content/source-summary",
    "/api/content/local-source-library",
    "/api/content/catalog/epub",
    "/api/content/catalog/comic",
    "/api/content/units/epub",
    "/api/content/bundle",
    "/api/content/reading/core",
    "/api/content/reading/state",
    "/api/content/progress",
    "/api/content/progress/resolve",
    "/api/practice/today",
    "/api/learning/highlight-state",
    `/api/learning/local/prepare/study/${encodeURIComponent(readingSourceId)}`,
    "/api/vocabulary/logs",
    "/api/vocabulary/contexts",
    "/api/vocabulary/usages",
    "/api/dictionary/sources",
    /^\/api\/dictionary\/sources\/lookup\/[^/]+$/,
    /^\/api\/podcast\/episode\/(?:42|99)\/artwork$/,
    `/api/content/player/podcast/${podcastEpisodeId}`,
    `/api/content/player/audiobook/${audiobookId}`,
    "/api/content/audiobook/library",
    `/api/content/audiobook/books/${audiobookId}`,
    `/api/content/audiobook/${audiobookId}/media-access`,
    `/api/content/audiobook/${audiobookId}`,
    `/api/content/audiobook/${audiobookId}/audio`,
    `/api/content/audiobook/${audiobookId}/transcription`,
    `/api/content/audiobook/${audiobookId}/progress`,
    `/api/podcast-review/episodes/${podcastEpisodeId}/evidence`,
    `/api/podcast/episode/${podcastEpisodeId}/position`,
    `/api/podcast/episode/${podcastEpisodeId}/audio`,
    `/api/podcast/episode/${globalPodcastEpisodeId}/position`,
    `/api/study-basket/podcast/${podcastEpisodeId}`,
    `/api/study-basket/audiobook/${audiobookId}`,
  ],
  POST: [
    "/api/logs",
    "/api/performance/snapshots",
    "/api/analytics/events/batch",
    "/api/sentence-study/explain-word",
    "/api/contextual-lookup/follow-up",
    "/api/speech-synthesis",
    "/api/sentence-study/detect-collocations-batch",
    "/api/sentence-study/prefetch-collocations",
    "/api/content/activity",
    "/api/content/progress/replay",
    "/api/learning/local/evidence",
    "/api/vocabulary/log",
    "/api/review/create",
    "/api/podcast/transcription-jobs/batch",
    "/api/podcast/episodes/batch",
    "/api/podcast/current-list/context",
    "/api/podcast/session/local-activity",
    "/api/podcast/session/start-v2",
    "/api/podcast/session/ingest-v2",
    "/api/podcast/session/end-v2",
    `/api/podcast/episode/${globalPodcastEpisodeId}/position/sync`,
  ],
  PUT: [
    `/api/content/audiobook/${audiobookId}/progress`,
    `/api/study-basket/podcast/${podcastEpisodeId}`,
    `/api/study-basket/audiobook/${audiobookId}`,
  ],
};

async function fulfillJson(route: Route, json: unknown) {
  await route.fulfill({ json });
}

async function fulfillSse(route: Route) {
  await route.fulfill({
    status: 200,
    contentType: "text/event-stream",
    body:
      'data: {"type":"chunk","content":"Short explanation."}\n\n' +
      'data: {"type":"done"}\n\n',
  });
}

async function installAuth(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem("access_token", "current-activity-token");
    window.localStorage.setItem(
      "token_expiry",
      String(Date.now() + 60 * 60 * 1000),
    );
  });
}

async function installDeterministicAudio(page: Page) {
  await page.addInitScript(() => {
    class FakeAudio extends EventTarget {
      preload = "";
      currentTime = 0;
      duration = 120;
      playbackRate = 1;
      paused = true;
      ended = false;
      privateSrc = "";

      constructor(src?: string) {
        super();
        if (src) this.src = src;
      }

      get src() {
        return this.privateSrc;
      }

      set src(value: string) {
        this.privateSrc = value;
        this.paused = true;
        this.ended = false;
        window.setTimeout(() => {
          this.dispatchEvent(new Event("loadedmetadata"));
          this.dispatchEvent(new Event("canplay"));
        }, 0);
      }

      async play() {
        this.paused = false;
        this.dispatchEvent(new Event("play"));
        this.dispatchEvent(new Event("playing"));
      }

      pause() {
        if (this.paused) return;
        this.paused = true;
        this.dispatchEvent(new Event("pause"));
      }

      load() {
        this.dispatchEvent(new Event("loadedmetadata"));
        this.dispatchEvent(new Event("canplay"));
      }
    }

    Object.defineProperty(window, "Audio", {
      configurable: true,
      writable: true,
      value: FakeAudio,
    });
  });
}

function buildContinueItems(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `continue-reading-${index + 1}`,
    source_type: "epub",
    content_id: `article-${index + 1}`,
    source_id: `epub:demo:${index + 1}`,
    mode: "reading",
    title: `Demo Article ${index + 1}`,
    subtitle: `Chapter ${index + 1}`,
    progress_percent: Math.min(100, 20 + index * 7),
    path: `/reading?source_id=epub%3Ademo%3A${index + 1}`,
  }));
}

function buildSourcePreviews(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `reading:demo-${index + 1}`,
    source_type: "epub",
    item_id: `demo-${index + 1}`,
    title: `Demo Reading Source ${index + 1}`,
    subtitle: "Reading source",
    summary: `A short source preview ${index + 1}.`,
    stat: `${index + 1} chapter${index === 0 ? "" : "s"}`,
  }));
}

async function readFollowUpBody(getBody: () => Record<string, unknown> | null) {
  await expect.poll(getBody).not.toBeNull();
  const body = getBody();
  if (!body) throw new Error("Missing follow-up request body");
  return body;
}

async function fulfillDictionaryOrExplanationRoute(
  route: Route,
  url: URL,
  onFollowUp?: (body: Record<string, unknown>) => void,
) {
  if (url.pathname === "/api/sentence-study/explain-word") {
    await fulfillSse(route);
    return true;
  }

  if (url.pathname === "/api/contextual-lookup/follow-up") {
    onFollowUp?.(route.request().postDataJSON() as Record<string, unknown>);
    await fulfillSse(route);
    return true;
  }

  if (
    url.pathname === "/api/dictionary/sources" ||
    url.pathname.startsWith("/api/dictionary/sources/lookup/")
  ) {
    return fulfillDictionaryRoute(route, url);
  }

  if (url.pathname === "/api/vocabulary/log") {
    await fulfillJson(route, { id: 101 });
    return true;
  }

  if (url.pathname === "/api/speech-synthesis") {
    await route.fulfill({
      status: 200,
      contentType: "audio/mpeg",
      body: "",
    });
    return true;
  }

  return false;
}

async function fulfillNavBootstrapRoute(route: Route, url: URL) {
  switch (url.pathname) {
    case "/api/content/continue":
      await fulfillJson(route, {
        items: buildContinueItems(7),
      });
      return true;
    case "/api/content/source-summary":
      await fulfillJson(route, {
        schema_version: "1.0",
        collections: {
          reading: {
            count: 10,
            previews: buildSourcePreviews(10),
          },
          podcast: { count: 0, previews: [] },
          audiobook: { count: 0, previews: [] },
          "visual-reading": { count: 0, previews: [] },
        },
      });
      return true;
    case "/api/content/catalog/comic":
      await fulfillJson(route, { items: [] });
      return true;
    case "/api/practice/today":
      await fulfillJson(route, {
        day: { learning_language: "en", session_count: 0 },
        active_session: null,
      });
      return true;
    case "/api/podcast/feeds":
      await fulfillJson(route, []);
      return true;
    default:
      return false;
  }
}

async function fulfillCommonAuthenticatedRoute(route: Route, url: URL) {
  assertInteractionRequestMethod(route, currentActivityApiMethods);
  if (await fulfillReadingBookRoute(route, url, "context-demo", "Context Demo"))
    return true;
  if (
    url.pathname === "/api/content/uploads/sessions" &&
    route.request().method() === "GET"
  ) {
    await fulfillJson(route, { items: [] });
    return true;
  }

  if (url.pathname === "/api/auth/me") {
    await fulfillJson(route, smokeUser);
    return true;
  }

  if (url.pathname === "/api/settings/preferences") {
    await fulfillJson(route, {
      schema_version: 1,
      revision: 0,
      preferences: {},
      field_updated_at: {},
      updated_at: null,
    });
    return true;
  }

  if (url.pathname === "/api/settings/ai-consent") {
    // These scenarios generate and send contextual follow-up questions.
    await fulfillJson(route, {
      choices: [
        {
          feature: "phrase",
          enabled: true,
          disclosure_version: "v1",
          recipients: ["Fixture text service"],
        },
      ],
    });
    return true;
  }

  if (url.pathname === "/api/performance/snapshots")
    return fulfillPassiveBootstrapRoute(route, url);

  if (url.pathname === "/api/content/local-source-library") {
    expect(url.searchParams.get("items_limit")).toBe("0");
    await fulfillJson(route, { schema_version: "1.0", sources: [] });
    return true;
  }

  if (url.pathname === "/api/podcast/current-list/context") {
    await fulfillJson(route, { status: "ok" });
    return true;
  }

  if (url.pathname === "/api/podcast/session/local-activity") {
    await fulfillActivityReceipt(route);
    return true;
  }

  if (url.pathname === "/api/logs") {
    await route.fulfill({ status: 204 });
    return true;
  }

  if (url.pathname === "/api/voice/captions/capability") {
    await fulfillJson(route, {
      enabled: false,
      mode: "streaming",
      max_seconds: 60,
    });
    return true;
  }

  if (url.pathname === "/api/settings/wordbooks") {
    expect(url.search).toBe("?learning_language=en");
    await fulfillJson(route, { items: [] });
    return true;
  }

  if (url.pathname === "/api/settings/wordbooks/active-entries") {
    await fulfillJson(route, { words: [] });
    return true;
  }

  if (url.pathname === "/api/learning/highlight-state") {
    await fulfillJson(route, {
      schema_version: 2,
      revision: "v2:contextual-lookup-empty-highlight-state",
      generated_at: "2026-06-28T00:00:00.000Z",
      wordbook: { words: [], phrases: [] },
      unfamiliar: { words: [], phrases: [] },
      mastered: { words: [], phrases: [] },
    });
    return true;
  }

  if (
    ["/api/vocabulary/contexts", "/api/vocabulary/usages"].includes(
      url.pathname,
    )
  ) {
    await fulfillJson(route, []);
    return true;
  }

  if (url.pathname === "/api/analytics/events/batch") {
    await fulfillJson(route, {
      accepted: 1,
      deduped: 0,
      rejected: 0,
      errors: [],
    });
    return true;
  }

  if (/^\/api\/podcast\/episode\/[^/]+\/artwork$/.test(url.pathname)) {
    await route.fulfill({
      status: 200,
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
    });
    return true;
  }

  return fulfillIdleInteractionRoute(route, url);
}

async function mockAuthenticatedNavApis(page: Page) {
  await installAuth(page);

  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) {
      await route.continue();
      return;
    }

    if (await fulfillCommonAuthenticatedRoute(route, url)) return;
    if (await fulfillNavBootstrapRoute(route, url)) return;
    if (url.pathname === "/api/content/catalog/epub") {
      await fulfillJson(route, { items: [] });
      return;
    }

    throw new Error(
      `Unhandled current activity nav API route: ${url.pathname}`,
    );
  });
}

async function mockAuthenticatedReadingApis(
  page: Page,
  onFollowUp?: (body: Record<string, unknown>) => void,
) {
  const progress = contentProgressProtocol(readingSourceId, 2);
  const learning = learningProtocol([
    {
      domain: "study",
      target: readingSourceId,
      data: studyData(readingSourceId, 2),
      commands: ["reading.lookup"],
    },
  ]);
  await installAuth(page);

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) {
      await route.continue();
      return;
    }

    if (await fulfillCommonAuthenticatedRoute(route, url)) return;
    if (await fulfillNavBootstrapRoute(route, url)) return;
    if (await progress.handler(route, url)) return;
    if (await learning.handler(route, url)) return;
    if (await fulfillDictionaryOrExplanationRoute(route, url, onFollowUp))
      return;

    switch (url.pathname) {
      case "/api/content/catalog/epub":
        await fulfillJson(route, {
          items: [
            {
              id: "context-demo",
              filename: "context-demo.epub",
              title: "Context Demo",
              size_bytes: 1000,
            },
          ],
        });
        return;
      case "/api/content/units/epub":
        await fulfillJson(
          route,
          readingUnits("context-demo", [
            {
              id: readingSourceId,
              source_id: readingSourceId,
              title: "Context Chapter",
              sentence_count: 2,
              status: "not_started",
            },
          ]),
        );
        return;
      case "/api/content/bundle":
      case "/api/content/reading/core":
      case "/api/content/reading/state":
        await fulfillReadingResponse(route, url, {
          id: readingSourceId,
          source_type: "epub",
          title: "Context Demo",
          sentence_count: 2,
          full_text: `${readingFirstSentence} ${readingSecondSentence}`,
          metadata: {
            filename: "context-demo.epub",
            document_revision: interactionRevision,
            source_item_id: "context-demo",
            content_profile: "prose",
            progress_unit: "sentence",
            capabilities: { supports_sentence_study: true },
            toc: [],
          },
          blocks: [
            {
              type: "paragraph",
              text: `${readingFirstSentence} ${readingSecondSentence}`,
              sentences: [readingFirstSentence, readingSecondSentence],
            },
          ],
          highlights: [],
          study_highlights: [],
          unclear_sentences: [],
        });
        return;
      case "/api/vocabulary/logs":
        await fulfillJson(route, []);
        return;
      case "/api/sentence-study/detect-collocations-batch": {
        let body: { sentences?: string[] } = {};
        try {
          body = request.postDataJSON() as { sentences?: string[] };
        } catch {
          body = {};
        }
        await fulfillJson(route, {
          results: Object.fromEntries(
            (body.sentences || []).map((s) => [s, []]),
          ),
        });
        return;
      }
      case "/api/sentence-study/prefetch-collocations":
      case "/api/content/activity":
        await fulfillJson(route, {});
        return;
      case "/api/review/create":
        await fulfillJson(route, {
          id: "c42045a0-dd6c-4093-988a-8054c51a01fa",
          due_at: "2026-08-27T00:00:00.000Z",
        });
        return;
      case "/api/content/progress":
        await fulfillJson(route, {
          source_type: "epub",
          source_id: readingSourceId,
          anchor: { kind: "sentence", index: 0 },
        });
        return;
      default:
        throw new Error(
          `Unhandled current activity reading API route: ${url.pathname}`,
        );
    }
  });
}

async function mockAuthenticatedPlayerApis(
  page: Page,
  onFollowUp?: (body: Record<string, unknown>) => void,
) {
  await installAuth(page);
  await installDeterministicAudio(page);

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) {
      await route.continue();
      return;
    }

    if (await fulfillCommonAuthenticatedRoute(route, url)) return;
    if (await fulfillNavBootstrapRoute(route, url)) return;
    if (await fulfillDictionaryOrExplanationRoute(route, url, onFollowUp))
      return;

    switch (url.pathname) {
      case `/api/content/player/podcast/${podcastEpisodeId}`:
        await fulfillPlayerCore(route, {
          id: `podcast:${podcastEpisodeId}`,
          source_type: "podcast",
          title: "Context Podcast Episode",
          audio_url: `/api/podcast/episode/${podcastEpisodeId}/audio`,
          blocks: podcastSegments,
          metadata: {
            episode_id: Number(podcastEpisodeId),
            transcript_revision: "a".repeat(64),
            feed_id: 7,
            feed_title: "Context Feed",
            duration_seconds: 12,
            position_seconds: 0,
            is_finished: false,
          },
        });
        return;
      case "/api/content/audiobook/library":
        expect(url.searchParams.get("limit")).toBe("50");
        expect(url.searchParams.get("offset")).toBe("0");
        await fulfillJson(route, {
          items: [audiobook],
          total: 1,
          limit: 50,
          offset: 0,
        });
        return;
      case `/api/content/audiobook/books/${audiobookId}`:
        await fulfillJson(route, { ...audiobook, chapters: [chapter] });
        return;
      case `/api/content/audiobook/${audiobookId}/media-access`:
        expect(url.search).toBe("?track=0");
        await fulfillJson(route, {
          audio_url: `/api/content/audiobook/${audiobookId}/audio?track=0`,
          cover_url: null,
          expires_in: 300,
        });
        return;
      case `/api/content/player/audiobook/${audiobookId}`:
        await fulfillPlayerCore(route, {
          id: `audiobook:${audiobookId}:0`,
          source_type: "audiobook",
          title: "Context Audiobook Chapter",
          audio_url: `/api/content/audiobook/${audiobookId}/audio?track=0`,
          blocks: audiobookSegments,
          metadata: {
            duration_seconds: 11,
            current_position: 0,
            track_index: 0,
            subtitle_revision: interactionRevision,
          },
        });
        return;
      case `/api/content/audiobook/${audiobookId}`:
        await fulfillJson(route, {
          id: `audiobook:${audiobookId}:0`,
          source_type: "audiobook",
          title: "Context Audiobook",
          audio_url: `/api/content/audiobook/${audiobookId}/audio`,
          blocks: audiobookSegments,
          metadata: {
            tracks: [{ index: 0, title: "Chapter 1" }],
            track_count: 1,
          },
        });
        return;
      case `/api/podcast/episode/${podcastEpisodeId}/position`:
        await fulfillJson(route, {
          position_seconds: 0,
          progress_percent: 0,
          is_finished: false,
        });
        return;
      case "/api/podcast/transcription-jobs/batch":
        await fulfillJson(route, {
          jobs: {},
          transcripts: {
            [podcastEpisodeId]: { revision: "a".repeat(64), available: true },
          },
        });
        return;
      case "/api/podcast/episodes/batch":
        await fulfillJson(route, [
          {
            episode: {
              id: Number(podcastEpisodeId),
              title: "Context Podcast Episode",
              guid: "context-fixture",
              audio_url: `/api/podcast/episode/${podcastEpisodeId}/audio`,
              duration_seconds: 12,
            },
            feed: { id: 7, title: "Context Feed" },
          },
        ]);
        return;
      case `/api/podcast-review/episodes/${podcastEpisodeId}/evidence`:
        await fulfillJson(route, []);
        return;
      case `/api/content/audiobook/${audiobookId}/transcription`:
        await fulfillJson(route, {
          subtitle_revision: interactionRevision,
          job: null,
        });
        return;
      case `/api/content/audiobook/${audiobookId}/progress`:
        if (request.method() === "PUT") {
          const progress = request.postDataJSON();
          expect(progress.track_index).toBe(0);
          await fulfillJson(route, {
            ...progress,
            updated_at: new Date().toISOString(),
          });
          return;
        }
        await fulfillJson(route, {
          track_index: 0,
          position_seconds: 0,
          duration_seconds: 11,
          is_finished: false,
          last_mode: "timeline",
        });
        return;
      case `/api/content/audiobook/${audiobookId}/audio`: {
        // Normal listening owns a real <audio>, independent of window.Audio.
        const pcm = Buffer.alloc(chapter.duration_seconds * 8000 * 2);
        await route.fulfill({
          contentType: "audio/wav",
          body: Buffer.concat([
            createPcmS16leWavHeader(pcm.length, 8000, 1),
            pcm,
          ]),
        });
        return;
      }
      case `/api/podcast/episode/${podcastEpisodeId}/audio`:
        await route.fulfill({
          status: 204,
          contentType: "audio/mpeg",
          body: "",
        });
        return;
      case `/api/study-basket/podcast/${podcastEpisodeId}`:
      case `/api/study-basket/audiobook/${audiobookId}`:
        if (request.method() === "GET") {
          await fulfillJson(route, {
            lookup_items: [],
            bookmarked_sentences: [],
            unclear_marks: [],
          });
          return;
        }
        if (request.method() === "PUT") {
          await fulfillJson(route, { ok: true });
          return;
        }
        break;
      case "/api/sentence-study/detect-collocations-batch": {
        let body: { sentences?: string[] } = {};
        try {
          body = request.postDataJSON() as { sentences?: string[] };
        } catch {
          body = {};
        }
        await fulfillJson(route, {
          results: Object.fromEntries(
            (body.sentences || []).map((s) => [s, []]),
          ),
        });
        return;
      }
      case "/api/sentence-study/prefetch-collocations":
        await fulfillJson(route, {});
        return;
      default:
        throw new Error(
          `Unhandled current activity player API route: ${request.method()} ${url.pathname}`,
        );
    }
  });
}

async function mockAuthenticatedPodcastLibraryApis(page: Page) {
  await installAuth(page);
  await installDeterministicAudio(page);

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) {
      await route.continue();
      return;
    }

    // The idle handler returns empty lists for these two library reads.
    if (
      url.pathname === "/api/podcast/feeds" ||
      url.pathname === "/api/podcast/recently-played"
    ) {
      assertInteractionRequestMethod(route, currentActivityApiMethods);
    } else if (await fulfillCommonAuthenticatedRoute(route, url)) return;

    switch (url.pathname) {
      case "/api/podcast/feeds":
        await fulfillJson(route, [
          {
            id: 70,
            title: "Global Context Feed",
            author: "Context Team",
            episode_count: 1,
          },
        ]);
        return;
      case "/api/podcast/recently-played":
        await fulfillJson(route, [
          {
            episode: {
              id: Number(globalPodcastEpisodeId),
              title: "Global Context Episode",
              audio_url: globalPodcastAudioUrl,
              duration_seconds: 120,
              position_seconds: 12,
              progress_percent: 10,
              is_finished: false,
            },
            feed: {
              id: 70,
              title: "Global Context Feed",
            },
            last_played_at: "2026-06-28T00:00:00.000Z",
          },
        ]);
        return;
      case "/api/podcast/episodes/batch":
        expect(request.postDataJSON()).toEqual({
          episode_ids: [Number(globalPodcastEpisodeId)],
        });
        await fulfillJson(route, [
          {
            episode: {
              id: Number(globalPodcastEpisodeId),
              title: "Global Context Episode",
              audio_url: globalPodcastAudioUrl,
              duration_seconds: 120,
              position_seconds: 12,
              is_finished: false,
            },
            feed: { id: 70, title: "Global Context Feed" },
          },
        ]);
        return;
      case `/api/podcast/episode/${globalPodcastEpisodeId}/position`:
        await fulfillJson(route, {
          position_seconds: 12,
          progress_percent: 10,
          is_finished: false,
        });
        return;
      case "/api/podcast/session/start-v2":
        await fulfillJson(route, {
          session_id: 9001,
          session_token: "global-session-token",
          tracking_version: 2,
          started_at: "2026-06-28T00:00:00.000Z",
        });
        return;
      case "/api/podcast/session/ingest-v2":
      case "/api/podcast/session/end-v2":
        await fulfillJson(route, {
          accepted: true,
          applied_delta_seconds: 0,
          server_total_active_seconds: 0,
          last_seq: 1,
        });
        return;
      case `/api/podcast/episode/${globalPodcastEpisodeId}/position/sync`:
        await fulfillJson(route, { ok: true });
        return;
      default:
        throw new Error(
          `Unhandled current activity podcast library API route: ${request.method()} ${url.pathname}`,
        );
    }
  });
}

test("does not expose the current activity probe unless enabled", async ({
  page,
}) => {
  test.skip(
    Boolean(process.env.VITE_ENABLE_CURRENT_ACTIVITY_PROBE),
    "Probe is intentionally enabled for current-activity smoke runs.",
  );

  await mockAuthenticatedNavApis(page);
  await page.goto("/nav");

  await expect
    .poll(() => page.evaluate(() => "__LL_CURRENT_ACTIVITY__" in window))
    .toBe(false);
});

for (const retiredPath of ["/weak-points", "/voice"]) {
  test(`retired route ${retiredPath} falls through to Home`, async ({
    page,
  }) => {
    await mockAuthenticatedNavApis(page);
    await page.goto(retiredPath);

    await expect(page).toHaveURL(/\/nav$/);
    await expect(
      page.getByRole("heading", { name: "Continue learning", exact: true }),
    ).toBeVisible();
  });
}

test("nav publishes a bounded current activity snapshot", async ({ page }) => {
  test.skip(
    !process.env.VITE_ENABLE_CURRENT_ACTIVITY_PROBE,
    "Run with VITE_ENABLE_CURRENT_ACTIVITY_PROBE=1.",
  );

  await mockAuthenticatedNavApis(page);
  await page.goto("/nav");

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const snapshot = window.__LL_CURRENT_ACTIVITY__?.getContext();
        return {
          sourceId: snapshot?.ongoing.primary?.source.sourceId,
          activity: snapshot?.ongoing.primary?.activity,
          continueCount:
            snapshot?.ongoing.primary?.state?.type === "navigation"
              ? snapshot.ongoing.primary.state.continueItems.length
              : -1,
          sourcePreviewCount:
            snapshot?.ongoing.primary?.state?.type === "navigation"
              ? snapshot.ongoing.primary.state.sourcePreviews.length
              : -1,
          hasJourneyCompanion: snapshot?.ongoing.companions.some(
            (item) => item.source.sourceId === "web:product-journey",
          ),
        };
      }),
    )
    .toMatchObject({
      sourceId: "web:nav-dashboard",
      activity: "browsing",
      continueCount: 5,
      sourcePreviewCount: 8,
      hasJourneyCompanion: false,
    });

  const payload = await page.evaluate(() =>
    window.__LL_CURRENT_ACTIVITY__?.getSerializedContext(),
  );
  expect(JSON.stringify(payload).toLowerCase()).not.toContain("access_token");
  expect(payload?.ongoing.primary?.state?.type).toBe("navigation");
  if (payload?.ongoing.primary?.state?.type === "navigation") {
    expect(payload.ongoing.primary.state.continueItems).toHaveLength(5);
    expect(payload.ongoing.primary.state.sourcePreviews).toHaveLength(8);
  }
});

test("reading publishes article and visible sentence context", async ({
  page,
}) => {
  test.skip(
    !process.env.VITE_ENABLE_CURRENT_ACTIVITY_PROBE,
    "Run with VITE_ENABLE_CURRENT_ACTIVITY_PROBE=1.",
  );

  await mockAuthenticatedReadingApis(page);
  await page.goto("/reading?source_id=epub%3Acontext-demo%3A0");

  await expect(
    page.getByRole("heading", { name: "Context Demo" }),
  ).toBeVisible();

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const snapshot = window.__LL_CURRENT_ACTIVITY__?.getContext();
        const focus = snapshot?.ongoing.primary?.state;
        return {
          activity: snapshot?.ongoing.primary?.activity,
          articleId: snapshot?.ongoing.primary?.resource?.id,
          sentenceCount:
            focus?.type === "reading" ? focus.sentences.length : -1,
          hasContextSentence:
            focus?.type === "reading"
              ? focus.sentences.some((sentence) =>
                  sentence.text.includes("subtle phrase"),
                )
              : false,
        };
      }),
    )
    .toMatchObject({
      activity: "reading",
      articleId: "epub:context-demo:0",
      sentenceCount: 2,
      hasContextSentence: true,
    });
});

test("reading lookup records selected term and recent action", async ({
  page,
}) => {
  test.skip(
    !process.env.VITE_ENABLE_CURRENT_ACTIVITY_PROBE,
    "Run with VITE_ENABLE_CURRENT_ACTIVITY_PROBE=1.",
  );

  await mockAuthenticatedReadingApis(page);
  await page.goto("/reading?source_id=epub%3Acontext-demo%3A0");

  await expect(
    page.getByRole("heading", { name: "Context Demo" }),
  ).toBeVisible();
  await page.locator('[data-word="subtle"]').first().click();

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const snapshot = window.__LL_CURRENT_ACTIVITY__?.getContext();
        const focus = snapshot?.ongoing.primary?.state;
        const recentAction = snapshot?.recent.find(
          (item) => item.type === "reading.lookup_opened.v1",
        );
        return {
          activity: snapshot?.ongoing.primary?.activity,
          selectedTerm:
            focus?.type === "reading" ? focus.selectedLookup?.term : undefined,
          selectedSentence:
            focus?.type === "reading"
              ? focus.selectedLookup?.sentenceText
              : undefined,
          currentSentence:
            focus?.type === "reading" ? focus.currentSentence?.text : undefined,
          recentType: recentAction?.type,
          recentTerm:
            recentAction?.payload && "term" in recentAction.payload
              ? recentAction.payload.term
              : undefined,
        };
      }),
    )
    .toMatchObject({
      activity: "reading",
      selectedTerm: "subtle",
      selectedSentence: readingFirstSentence,
      currentSentence: readingFirstSentence,
      recentType: "reading.lookup_opened.v1",
      recentTerm: "subtle",
    });
});

test("reading follow-up sends a frozen bounded reading request", async ({
  page,
}) => {
  let followUpBody: Record<string, unknown> | null = null;
  await mockAuthenticatedReadingApis(page, (body) => {
    followUpBody = body;
  });
  await page.goto("/reading?source_id=epub%3Acontext-demo%3A0");

  await expect(
    page.getByRole("heading", { name: "Context Demo" }),
  ).toBeVisible();
  await page.locator('[data-word="subtle"]').first().click();
  const composer = page.getByLabel("Ask a follow-up question");
  await expect(composer).toBeEnabled();
  await composer.fill("What tone does this have?");
  await page.getByLabel("Send follow-up question").click();

  const body = (await readFollowUpBody(() => followUpBody)) as {
    question: string;
    context: {
      target: { text: string };
      source: { id: string; locator_id: string };
      selection: { sentence: string; sentence_index: number };
      scene: { kind: string; snippets: Array<{ text: string }> };
    };
  };
  expect(body.question).toBe("What tone does this have?");
  expect(body.context.target.text).toBe("subtle");
  expect(body.context.source.id).toBe(readingSourceId);
  expect(body.context.source.locator_id).toBe(`${readingSourceId}:0`);
  expect(body.context.selection).toMatchObject({
    sentence: readingFirstSentence,
    sentence_index: 0,
  });
  expect(body.context.scene.kind).toBe("reading");
  expect(body.context.scene.snippets.length).toBeLessThanOrEqual(10);
  expect(
    body.context.scene.snippets.some(
      (item) => item.text === readingFirstSentence,
    ),
  ).toBe(true);
  expect(JSON.stringify(body)).not.toMatch(
    /raw_html|metadata|asset_url|authorization/i,
  );
});

test("podcast player publishes media context and interaction events", async ({
  page,
}) => {
  test.skip(
    !process.env.VITE_ENABLE_CURRENT_ACTIVITY_PROBE,
    "Run with VITE_ENABLE_CURRENT_ACTIVITY_PROBE=1.",
  );

  await mockAuthenticatedPlayerApis(page);
  await page.goto(`/player/podcast/${podcastEpisodeId}`);

  await expect(
    page.getByRole("heading", { name: "Context Podcast Episode" }),
  ).toBeVisible();

  // This route is already the Intensive shell and starts with masked text.
  await page.getByRole("button", { name: "Show transcript" }).click();

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const snapshot = window.__LL_CURRENT_ACTIVITY__?.getContext();
        const focus = snapshot?.ongoing.primary?.state;
        return {
          activity: snapshot?.ongoing.primary?.activity,
          resourceType: snapshot?.ongoing.primary?.resource?.type,
          resourceTitle: snapshot?.ongoing.primary?.resource?.title,
          focusType: focus?.type,
          activeSegment:
            focus?.type === "media" ? focus.activeSegment?.text : undefined,
          segmentCount:
            focus?.type === "media" ? focus.surroundingSegments.length : -1,
          transcriptStart:
            focus?.type === "media"
              ? focus.transcriptVisibleRange?.start
              : undefined,
        };
      }),
    )
    .toMatchObject({
      resourceType: "podcast_episode",
      resourceTitle: "Context Podcast Episode",
      focusType: "media",
      activeSegment: "Context audio opens with a useful sentence.",
      segmentCount: 3,
      transcriptStart: 0,
    });

  await page.getByRole("button", { name: "Save sentence (B)" }).click();
  await page
    .locator('[data-audio-segment-index="0"] [data-word="context"]')
    .click();

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const snapshot = window.__LL_CURRENT_ACTIVITY__?.getContext();
        const focus = snapshot?.ongoing.primary?.state;
        return {
          selectedTerm:
            focus?.type === "media" ? focus.selectedLookup?.term : undefined,
          selectedSentence:
            focus?.type === "media"
              ? focus.selectedLookup?.sentenceText
              : undefined,
          basketCount:
            focus?.type === "media" ? focus.studyBasket?.count : undefined,
          hasLookupAction: snapshot?.recent.some(
            (item) => item.type === "media.lookup_opened.v1",
          ),
          hasBookmarkAction: snapshot?.recent.some(
            (item) => item.type === "media.sentence_bookmarked.v1",
          ),
        };
      }),
    )
    .toMatchObject({
      selectedTerm: "context",
      selectedSentence: "Context audio opens with a useful sentence.",
      basketCount: 2,
      hasLookupAction: true,
      hasBookmarkAction: true,
    });

  const payload = await page.evaluate(() =>
    window.__LL_CURRENT_ACTIVITY__?.getSerializedContext(),
  );
  expect(payload?.ongoing.primary?.state?.type).toBe("media");
  expect(JSON.stringify(payload).toLowerCase()).not.toContain("access_token");
  expect(JSON.stringify(payload).toLowerCase()).not.toContain("authorization");
});

test("unified podcast follow-up sends the clicked segment window", async ({
  page,
}) => {
  let followUpBody: Record<string, unknown> | null = null;
  await mockAuthenticatedPlayerApis(page, (body) => {
    followUpBody = body;
  });
  await page.goto(`/player/podcast/${podcastEpisodeId}`);

  await expect(
    page.getByRole("heading", { name: "Context Podcast Episode" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Show transcript" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Show transcript" }).click();
  await page
    .locator('[data-audio-segment-index="0"] [data-word="context"]')
    .click();
  const composer = page.getByLabel("Ask a follow-up question");
  await expect(composer).toBeEnabled();
  await composer.fill("Why is context used here?");
  await page.getByLabel("Send follow-up question").click();

  const body = (await readFollowUpBody(() => followUpBody)) as {
    context: {
      target: { text: string };
      source: { id: string; locator_id: string };
      selection: {
        sentence: string;
        segment_index: number;
        start_seconds: number;
      };
      scene: {
        kind: string;
        snippets: Array<{
          index?: number;
          start_seconds?: number;
          text: string;
        }>;
      };
    };
  };
  expect(body.context.target.text).toBe("context");
  expect(body.context.source.id).toBe(podcastEpisodeId);
  expect(body.context.source.locator_id).toContain(podcastEpisodeId);
  expect(body.context.selection).toMatchObject({
    sentence: "Context audio opens with a useful sentence.",
    segment_index: 0,
    start_seconds: 0,
  });
  expect(body.context.scene.kind).toBe("podcast");
  expect(body.context.scene.snippets).toHaveLength(3);
  expect(body.context.scene.snippets[0]).toMatchObject({
    index: 0,
    start_seconds: 0,
  });
});

test("audiobook player publishes media context", async ({ page }) => {
  test.skip(
    !process.env.VITE_ENABLE_CURRENT_ACTIVITY_PROBE,
    "Run with VITE_ENABLE_CURRENT_ACTIVITY_PROBE=1.",
  );

  await mockAuthenticatedPlayerApis(page);
  await page.goto(`/player/audiobook/${audiobookId}`);

  await expect(
    page.getByRole("heading", { name: "Context Audiobook Chapter" }),
  ).toBeVisible();

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const snapshot = window.__LL_CURRENT_ACTIVITY__?.getContext();
        const focus = snapshot?.ongoing.primary?.state;
        return {
          resourceType: snapshot?.ongoing.primary?.resource?.type,
          resourceTitle: snapshot?.ongoing.primary?.resource?.title,
          sourceType: focus?.type === "media" ? focus.sourceType : undefined,
          activeSegment:
            focus?.type === "media" ? focus.activeSegment?.text : undefined,
          segmentCount:
            focus?.type === "media" ? focus.surroundingSegments.length : -1,
        };
      }),
    )
    .toMatchObject({
      resourceType: "audiobook_chapter",
      resourceTitle: "Context Audiobook Chapter",
      sourceType: "audiobook",
      activeSegment: "Audiobook context begins with a timeline sentence.",
      segmentCount: 2,
    });
});

test("casual audiobook publishes live playback and replay context", async ({
  page,
}) => {
  test.skip(
    !process.env.VITE_ENABLE_CURRENT_ACTIVITY_PROBE,
    "Run with VITE_ENABLE_CURRENT_ACTIVITY_PROBE=1.",
  );

  await mockAuthenticatedPlayerApis(page);
  await page.goto(`/audiobook/${audiobookId}?origin=remote`);

  // The legacy book URL starts normal listening in the app-wide player.
  await expect(page).toHaveURL(/\/audiobook$/);
  const playerTitle = page.getByTestId("desktop-audiobook-title");
  await expect(playerTitle).toBeVisible();
  await expect(playerTitle).toHaveAccessibleName("Context Audiobook Chapter");
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__LL_CURRENT_ACTIVITY__
          ?.getContext()
          .ongoing.companions.find(
            (activity) => activity.source.sourceId === "web:audiobook-player",
          ),
      ),
    )
    .toMatchObject({
      activity: "listening",
      resource: {
        type: "audiobook_chapter",
        id: "context-track",
        sourceId: audiobookId,
        sourceTitle: "Context Audiobook",
      },
      state: {
        type: "media",
        sourceType: "audiobook",
        playback: { isPlaying: true, playbackRate: 1, durationSec: 11 },
      },
    });

  // Only Intensive Listening owns the active transcript and segment replay.
  await page.getByRole("button", { name: "Chapters", exact: true }).click();
  await page.getByRole("button", { name: "Study with transcript" }).click();

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const snapshot = window.__LL_CURRENT_ACTIVITY__?.getContext();
        const activity = snapshot?.ongoing.primary;
        const focus = activity?.state;
        return {
          sourceId: activity?.source.sourceId,
          activeSegment:
            focus?.type === "media" ? focus.activeSegment?.text : undefined,
          isPlaying:
            focus?.type === "media" ? focus.playback.isPlaying : undefined,
          playbackRate:
            focus?.type === "media" ? focus.playback.playbackRate : undefined,
        };
      }),
    )
    .toMatchObject({
      sourceId: "web:unified-player",
      activeSegment: "Audiobook context begins with a timeline sentence.",
      isPlaying: false,
      playbackRate: 1,
    });

  // A zero-to-zero jump is not a replay. Seek inside the first sentence.
  const seek = page.getByRole("slider", { name: "Seek audio" });
  await seek.press("ArrowRight");
  await expect(seek).toHaveValue("0.1");
  await page.getByRole("button", { name: "Jump backward 30 seconds" }).click();
  await expect(seek).toHaveValue("0");

  await expect
    .poll(async () =>
      page.evaluate(() =>
        window.__LL_CURRENT_ACTIVITY__
          ?.getContext()
          .recent.map((event) => event.type),
      ),
    )
    .toContain("media.segment_replayed.v1");
});

test("route changes clean up page-specific Current Activity", async ({
  page,
}) => {
  test.skip(
    !process.env.VITE_ENABLE_CURRENT_ACTIVITY_PROBE,
    "Run with VITE_ENABLE_CURRENT_ACTIVITY_PROBE=1.",
  );

  await mockAuthenticatedPlayerApis(page);
  await page.goto(`/player/podcast/${podcastEpisodeId}`);

  await expect(
    page.getByRole("heading", { name: "Context Podcast Episode" }),
  ).toBeVisible();

  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          window.__LL_CURRENT_ACTIVITY__?.getContext().ongoing.primary?.state
            ?.type,
      ),
    )
    .toBe("media");

  await page.goto("/nav");

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const context = window.__LL_CURRENT_ACTIVITY__?.getContext();
        const visibleSourceIds = [
          context?.ongoing.primary?.source.sourceId,
          ...(context?.ongoing.companions.map(
            (activity) => activity.source.sourceId,
          ) || []),
        ];
        return {
          primarySourceId: context?.ongoing.primary?.source.sourceId,
          primaryStateType: context?.ongoing.primary?.state?.type,
          hasProductJourney: visibleSourceIds.includes("web:product-journey"),
          hasStalePlayer: visibleSourceIds.includes("web:unified-media-player"),
        };
      }),
    )
    .toMatchObject({
      primarySourceId: "web:nav-dashboard",
      primaryStateType: "navigation",
      // Ambient journey coverage is not a concurrent Consumer activity.
      hasProductJourney: false,
      hasStalePlayer: false,
    });
});

test("normal podcast playback publishes a companion activity", async ({
  page,
}) => {
  test.skip(
    !process.env.VITE_ENABLE_CURRENT_ACTIVITY_PROBE,
    "Run with VITE_ENABLE_CURRENT_ACTIVITY_PROBE=1.",
  );

  await mockAuthenticatedPodcastLibraryApis(page);
  await page.goto("/podcast");

  await expect(page.getByText("Continue Listening")).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state =
          window.__LL_CURRENT_ACTIVITY__?.getContext().ongoing.primary?.state;
        return state?.type === "generic"
          ? state.data?.continueListening
          : undefined;
      }),
    )
    .toMatchObject({
      loading: false,
      itemCount: 1,
      items: [
        {
          episodeId: Number(globalPodcastEpisodeId),
          episodeTitle: "Global Context Episode",
          feedTitle: "Global Context Feed",
          positionSec: 12,
          durationSec: 120,
          progressPercent: 10,
        },
      ],
    });
  await page.getByText("Global Context Episode").click();

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const context = window.__LL_CURRENT_ACTIVITY__?.getContext();
        const playback = context?.ongoing.companions.find(
          (activity) => activity.source.sourceId === "web:podcast-provider",
        );
        const playbackState = playback?.state;
        const libraryState = context?.ongoing.primary?.state;
        return {
          primaryActivity: context?.ongoing.primary?.activity,
          companionActivity: playback?.activity,
          currentEpisode:
            playbackState?.type === "podcast_playback"
              ? playbackState.currentEpisode?.title
              : undefined,
          feedTitle:
            playbackState?.type === "podcast_playback"
              ? playbackState.currentEpisode?.feedTitle
              : undefined,
          isPlaying:
            playbackState?.type === "podcast_playback"
              ? playbackState.playback.isPlaying
              : undefined,
          positionSec:
            playbackState?.type === "podcast_playback"
              ? playbackState.playback.positionSec
              : undefined,
          durationSec:
            playbackState?.type === "podcast_playback"
              ? playbackState.playback.durationSec
              : undefined,
          playbackRate:
            playbackState?.type === "podcast_playback"
              ? playbackState.playback.playbackRate
              : undefined,
          playbackSource:
            playbackState?.type === "podcast_playback"
              ? playbackState.playbackSource
              : undefined,
          queue:
            playbackState?.type === "podcast_playback"
              ? playbackState.queue
              : undefined,
          selectedContinueItem:
            libraryState?.type === "generic"
              ? libraryState.data?.selectedContinueItem
              : undefined,
        };
      }),
    )
    .toMatchObject({
      primaryActivity: "browsing",
      companionActivity: "listening",
      currentEpisode: "Global Context Episode",
      feedTitle: "Global Context Feed",
      isPlaying: true,
      positionSec: 12,
      durationSec: 120,
      playbackRate: 1,
      playbackSource: {
        mode: "single",
        title: "Continue Listening",
        entryPoint: "continue_listening",
        orderMode: "ordered",
      },
      queue: {
        currentIndex: 0,
        itemCount: 1,
        items: [
          {
            index: 0,
            episodeId: globalPodcastEpisodeId,
            title: "Global Context Episode",
            feedTitle: "Global Context Feed",
          },
        ],
      },
      selectedContinueItem: {
        episodeId: Number(globalPodcastEpisodeId),
        episodeTitle: "Global Context Episode",
        positionSec: 12,
      },
    });

  const backButton = page
    .getByTestId("desktop-podcast-playback-controls")
    .getByRole("button", { name: /Back 5s/i });
  const forwardButton = page
    .getByTestId("desktop-podcast-playback-controls")
    .getByRole("button", { name: /Forward 5s/i });
  for (let index = 0; index < 3; index += 1) {
    await backButton.click();
    if (index < 2) await forwardButton.click();
  }
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          window.__LL_CURRENT_ACTIVITY__
            ?.getContext()
            .recent.filter((item) => item.type === "media.playback_rewound.v1")
            .length,
      ),
    )
    .toBe(3);

  const payload = await page.evaluate(() =>
    window.__LL_CURRENT_ACTIVITY__?.getSerializedContext(),
  );
  expect(payload?.ongoing.primary?.activity).toBe("browsing");
  expect(
    payload?.ongoing.companions.some(
      (activity) => activity.state?.type === "podcast_playback",
    ),
  ).toBe(true);
  expect(JSON.stringify(payload).toLowerCase()).not.toContain("session-token");
});
