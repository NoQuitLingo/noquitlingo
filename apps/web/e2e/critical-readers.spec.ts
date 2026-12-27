import { expect, test, type Page } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillDictionaryRoute,
  fulfillJson,
  installAuthenticatedSession,
  enableBetaFeatures,
  installDeterministicAudio,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";
import {
  fulfillPlayerCore,
  retentionHeaders,
  fulfillActivityReceipt,
  fulfillIdleInteractionRoute,
} from "./helpers/interactionLocalData";

const audiobookId = "critical-audio";

// The app-owned audio element still loads its source natively even with
// deterministic transport events. Serve valid PCM so it never emits a decode
// error while a test is waiting for the transcript.
function buildAudiobookAudio() {
  const sampleRate = 8_000;
  const dataLength = 60 * sampleRate * 2;
  const wav = Buffer.alloc(44 + dataLength);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(dataLength, 40);
  return wav;
}
const audiobookAudio = buildAudiobookAudio();
const comicItemId = "critical-comic";
const comicSourceId = `comic:${comicItemId}:0`;
const comicDocumentRevision = `sha256:${"e".repeat(64)}`;
const pdfItemId = "critical-pdf";
const pdfSourceId = `pdf:${pdfItemId}:0`;
const pdfDocumentRevision = `sha256:${"c".repeat(64)}`;

const transparentPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lpT0VQAAAABJRU5ErkJggg==",
  "base64",
);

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
      subtitle_revision: "d".repeat(64),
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

function buildAudiobookBook() {
  return {
    id: audiobookId,
    title: "Critical Audio Book",
    author: "NoQuitLingo Audio",
    publisher: null,
    description: "A deterministic two-chapter audiobook fixture.",
    language: "en",
    cover_image_url: null,
    track_count: 2,
    has_subtitles: true,
    transcript_status: "completed",
    canonical_id: audiobookId,
    managed: false,
    subscribed: false,
    provenance_label: "Remote server",
    feed_id: null,
    source_kind: "operator",
    chapters: [
      {
        track_id: "critical-track-1",
        track_index: 0,
        display_order: 0,
        title: "Chapter 1",
        duration_seconds: 12,
        start_time_seconds: 0,
        end_time_seconds: 12,
        file_size_bytes: null,
        mime_type: "audio/mpeg",
        availability: "available",
        transcript_status: "ready",
        media_revision: "a".repeat(64),
      },
      {
        track_id: "critical-track-2",
        track_index: 1,
        display_order: 1,
        title: "Chapter 2",
        duration_seconds: 12,
        start_time_seconds: 0,
        end_time_seconds: 12,
        file_size_bytes: null,
        mime_type: "audio/mpeg",
        availability: "available",
        transcript_status: "ready",
        media_revision: "b".repeat(64),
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
      image_path: `pages/${index}`,
      image_width: 800,
      image_height: 1000,
      alt: `Critical PDF Page ${index + 1}`,
    })),
    metadata: {
      page_count: 3,
      document_revision: pdfDocumentRevision,
      page_refs: [0, 1, 2].map((index) => ({
        index,
        asset_path: `pages/${index}`,
        width: 800,
        height: 1000,
      })),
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

async function mockAudiobookApis(
  page: Page,
  holdMissingSecondChapter?: Promise<void>,
) {
  const book = buildAudiobookBook();
  if (holdMissingSecondChapter) book.chapters[1]!.transcript_status = "missing";
  const subtitleRevision = (track: number) =>
    holdMissingSecondChapter && track === 1 ? "missing" : "d".repeat(64);
  const progressWrites: Array<Record<string, unknown>> = [];

  await installAuthenticatedSession(page);
  await installDeterministicAudio(page);
  // Normal audiobook playback uses an app-owned <audio>, not window.Audio.
  await page.addInitScript(() => {
    Object.defineProperty(HTMLMediaElement.prototype, "load", {
      configurable: true,
      value() {
        const audio = this;
        window.setTimeout(() => {
          audio.dispatchEvent(new Event("loadedmetadata"));
          audio.dispatchEvent(new Event("canplay"));
        }, 0);
      },
    });
    Object.defineProperty(HTMLMediaElement.prototype, "play", {
      configurable: true,
      value() {
        this.dispatchEvent(new Event("play"));
        this.dispatchEvent(new Event("playing"));
        return Promise.resolve();
      },
    });
    Object.defineProperty(HTMLMediaElement.prototype, "pause", {
      configurable: true,
      value() {
        this.dispatchEvent(new Event("pause"));
      },
    });
  });
  await installStrictApiMock(page, "critical audiobook", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (await fulfillDictionaryRoute(route, url)) return true;

    switch (url.pathname) {
      case "/api/content/local-source-library":
        await fulfillJson(route, { schema_version: "1.0", sources: [] });
        return true;
      case "/api/content/audiobook/library": {
        expect(route.request().method()).toBe("GET");
        expect(url.searchParams.get("limit")).toBe("50");
        expect(url.searchParams.get("offset")).toBe("0");
        const { chapters: _chapters, ...item } = book;
        await fulfillJson(route, {
          items: [item],
          total: 1,
          limit: 50,
          offset: 0,
        });
        return true;
      }
      case `/api/content/audiobook/books/${audiobookId}`:
        await fulfillJson(route, book);
        return true;
      case `/api/content/player/audiobook/${audiobookId}`:
      case `/api/content/audiobook/${audiobookId}`: {
        const track = Number(url.searchParams.get("track") || "0");
        const bundle = buildAudiobookBundle(track);
        if (subtitleRevision(track) === "missing") {
          await holdMissingSecondChapter;
          bundle.blocks = [];
          bundle.metadata.subtitle_revision = "missing";
        }
        await fulfillPlayerCore(route, bundle);
        return true;
      }
      case `/api/content/audiobook/${audiobookId}/transcription`:
        await fulfillJson(route, {
          subtitle_revision: subtitleRevision(
            Number(url.searchParams.get("track") || "0"),
          ),
          job: null,
        });
        return true;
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
      case `/api/content/audiobook/${audiobookId}/media-access`:
        await fulfillJson(route, {
          audio_url: `/api/content/audiobook/${audiobookId}/audio?track=${url.searchParams.get("track") || "0"}`,
          cover_url: null,
          expires_in: 300,
        });
        return true;
      case `/api/content/audiobook/${audiobookId}/audio`:
        await route.fulfill({ contentType: "audio/wav", body: audiobookAudio });
        return true;
      case "/api/sentence-study/detect-collocations-batch": {
        const body = await readJsonBody<{ sentences: string[] }>(route);
        await fulfillJson(route, {
          results: Object.fromEntries(
            (body.sentences || []).map((s) => [s, []]),
          ),
        });
        return true;
      }
      default:
        return fulfillIdleInteractionRoute(route, url);
    }
  });

  return { progressWrites };
}

async function mockPdfApis(page: Page) {
  const progressWrites: Array<Record<string, unknown>> = [];
  const deletedHighlights: number[] = [];
  const ocrScans: Array<Record<string, unknown>> = [];
  let completedOcr: Record<string, unknown> | null = null;
  const savedHighlight = {
    id: 7701,
    user_id: "e2e-user",
    client_id: null,
    deleted_at: null,
    source_type: "pdf",
    source_id: pdfSourceId,
    annotation_type: "highlight",
    document_revision: pdfDocumentRevision,
    page_index: 1,
    text: "Saved PDF context highlight",
    rects: [{ left: 0.12, top: 0.14, width: 0.32, height: 0.05 }],
    color: "yellow",
    coordinate_space: "page_normalized_top_left_v1",
    page_box: "cropBox",
    page_width: 800,
    page_height: 1000,
    page_rotation: 0,
    selector: { kind: "pdf-text-range", exact: "Saved PDF context highlight" },
    created_at: "2026-06-28T00:00:00Z",
    updated_at: "2026-06-28T00:00:00Z",
  };

  await installAuthenticatedSession(page);
  await installStrictApiMock(page, "critical pdf", async (route, url) => {
    // This scenario acquires a real annotation; the shared idle snapshot must
    // not shadow its source/revision-attested foreground acquisition.
    if (
      url.pathname !== "/api/content/annotations/local" &&
      (await fulfillCommonAuthenticatedRoute(route, url))
    )
      return true;

    switch (url.pathname) {
      case "/api/content/local-manifest":
      case "/api/content/bundle":
        expect(route.request().method()).toBe("GET");
        expect(url.searchParams.get("source_id")).toBe(pdfSourceId);
        await route.fulfill({
          headers: retentionHeaders(
            `visual-manifest/${encodeURIComponent(pdfSourceId)}/v1`,
            pdfDocumentRevision,
          ),
          json: buildPdfBundle(),
        });
        return true;
      case "/api/content/progress":
      case "/api/content/progress/sync":
        if (route.request().method() === "POST") {
          progressWrites.push(await readJsonBody(route));
          await fulfillJson(route, {
            source_type: "pdf",
            source_id: pdfSourceId,
            document_revision: pdfDocumentRevision,
            anchor: progressWrites.at(-1)!.anchor,
            progress_version: String(progressWrites.length + 1).padStart(
              64,
              "0",
            ),
            updated_at: "2026-06-29T00:00:00.000Z",
            is_completed: progressWrites.at(-1)!.is_completed,
          });
          return true;
        }

        expect(url.searchParams.get("source_type")).toBe("pdf");
        expect(url.searchParams.get("source_id")).toBe(pdfSourceId);
        await fulfillJson(route, {
          source_type: "pdf",
          source_id: pdfSourceId,
          document_revision: pdfDocumentRevision,
          anchor: progressWrites.at(-1)?.anchor ?? { kind: "page", index: 1 },
          progress_version: String(progressWrites.length + 1).padStart(64, "0"),
          updated_at: "2026-06-28T00:00:00.000Z",
          is_completed: progressWrites.at(-1)?.is_completed ?? false,
        });
        return true;
      case "/api/content/ocr": {
        expect(url.searchParams.get("source_id")).toBe(pdfSourceId);
        await fulfillJson(
          route,
          completedOcr ?? {
            status: "missing",
            source_id: pdfSourceId,
            target: {
              kind: "page",
              id: url.searchParams.get("target_id"),
              index: Number(url.searchParams.get("target_id")),
            },
            result: null,
          },
        );
        return true;
      }
      case "/api/content/ocr/scan": {
        const body = await readJsonBody(route);
        ocrScans.push(body);
        completedOcr = {
          status: "ready",
          source_id: pdfSourceId,
          target: { kind: "page", id: "2", index: 2 },
          result: {
            source_type: "pdf",
            source_id: pdfSourceId,
            document_revision: pdfDocumentRevision,
            target: { kind: "page", id: "2", index: 2 },
            status: "ready",
            schema_version: "content-ocr-v1",
            engine_signature: "critical-ocr:v1",
            normalization_signature: "content-ocr-normalizer:v1",
            generated_at: "2026-09-08T00:00:00+00:00",
            image_width: 800,
            image_height: 1000,
            coordinate_space: "original_image_pixels",
            coordinate_unit: "pixel",
            coordinate_origin: "top_left",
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
        };
        await fulfillJson(route, completedOcr);
        return true;
      }
      case "/api/content/annotations/local":
        expect(route.request().method()).toBe("GET");
        expect(url.searchParams.get("source_id")).toBe(pdfSourceId);
        expect(url.searchParams.get("document_revision")).toBe(
          pdfDocumentRevision,
        );
        await fulfillJson(route, {
          items: [
            {
              ...savedHighlight,
              deleted_at: deletedHighlights.length
                ? "2026-06-29T00:00:00Z"
                : null,
            },
          ],
          next_id: null,
        });
        return true;
      case "/api/content/annotations/local/replay": {
        expect(route.request().method()).toBe("POST");
        const body = await readJsonBody<{
          version: number;
          operation_id: string;
          command: {
            action: string;
            annotation_id: number;
            source_id: string;
            document_revision: string;
          };
        }>(route);
        expect(body.version).toBe(1);
        expect(body.operation_id).toBeTruthy();
        expect(body.command).toMatchObject({
          action: "delete",
          annotation_id: 7701,
          source_id: pdfSourceId,
          document_revision: pdfDocumentRevision,
        });
        deletedHighlights.push(body.command!.annotation_id);
        await fulfillJson(route, {
          version: 1,
          operation_id: body.operation_id,
          annotation: { ...savedHighlight, deleted_at: "2026-06-29T00:00:00Z" },
        });
        return true;
      }
      case "/api/content/asset":
        await route.fulfill({
          status: 200,
          contentType: "image/png",
          body: transparentPng,
        });
        return true;
      // Old DELETE /annotations/:id is not a local command receipt.
      default:
        return fulfillIdleInteractionRoute(route, url);
    }
  });

  return { deletedHighlights, ocrScans, progressWrites };
}

async function mockComicApis(page: Page) {
  const progressWrites: Array<Record<string, unknown>> = [];

  await installAuthenticatedSession(page);
  await installStrictApiMock(page, "critical comic", async (route, url) => {
    if (
      await fulfillCommonAuthenticatedRoute(route, url, {
        betaFeaturesEnabled: true,
      })
    )
      return true;
    if (await fulfillDictionaryRoute(route, url)) return true;

    switch (url.pathname) {
      case "/api/content/local-source-library":
        await fulfillJson(route, { schema_version: "1.0", sources: [] });
        return true;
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
      case "/api/content/local-manifest":
      case "/api/content/bundle":
        if (
          route.request().method() !== "GET" ||
          url.searchParams.get("source_id") !== comicSourceId
        )
          return false;
        await route.fulfill({
          headers: retentionHeaders(
            `visual-manifest/${encodeURIComponent(comicSourceId)}/v1`,
            comicDocumentRevision,
          ),
          json: {
            id: comicSourceId,
            source_type: "comic",
            title: "Critical Comic",
            blocks: [
              {
                type: "image",
                page_index: 0,
                image_path: "pages/0",
                image_width: 800,
                image_height: 1200,
                alt: "Critical Comic Page 1",
              },
              {
                type: "image",
                page_index: 1,
                image_path: "pages/1",
                image_width: 800,
                image_height: 1200,
                alt: "Critical Comic Page 2",
              },
              {
                type: "image",
                page_index: 2,
                image_path: "pages/2",
                image_width: 800,
                image_height: 1200,
                alt: "Critical Comic Page 3",
              },
            ],
            metadata: {
              page_count: 3,
              document_revision: comicDocumentRevision,
              page_refs: [0, 1, 2].map((index) => ({
                index,
                asset_path: `pages/${index}`,
                width: 800,
                height: 1200,
              })),
            },
          },
        });
        return true;
      case "/api/content/progress":
      case "/api/content/progress/sync":
        if (route.request().method() === "POST") {
          progressWrites.push(await readJsonBody(route));
        }
        await fulfillJson(route, {
          source_type: "comic",
          source_id: comicSourceId,
          document_revision: comicDocumentRevision,
          anchor: progressWrites.at(-1)?.anchor ?? { kind: "page", index: 1 },
          progress_version: String(progressWrites.length + 1).padStart(64, "0"),
          updated_at: "2026-06-28T00:00:00.000Z",
          is_completed: progressWrites.at(-1)?.is_completed ?? false,
        });
        return true;
      case "/api/content/ocr":
        expect(url.searchParams.get("document_revision")).toBe(
          comicDocumentRevision,
        );
        await fulfillJson(route, {
          status: "missing",
          source_id: comicSourceId,
          target: { kind: "page", id: url.searchParams.get("target_id") },
          result: null,
        });
        return true;
      case "/api/content/activity":
        await fulfillActivityReceipt(route);
        return true;
      case "/api/content/asset":
        expect(url.searchParams.get("document_revision")).toBe(
          comicDocumentRevision,
        );
        await route.fulfill({
          status: 200,
          contentType: "image/png",
          body: transparentPng,
        });
        return true;
      default:
        return fulfillIdleInteractionRoute(route, url);
    }
  });

  return { progressWrites };
}

test("audiobook library opens a book and switches chapters", async ({
  page,
}) => {
  await mockAudiobookApis(page);

  await page.goto("/audiobook");

  await expect(
    page.getByRole("heading", { name: "Audiobooks", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", {
      name: "Play Remote server audiobook Critical Audio Book",
    })
    .first()
    .click();

  await expect(page).toHaveURL(/\/audiobook$/);
  await expect(page.getByText("Chapter 1", { exact: true })).toBeVisible();
  await expect(page.getByTestId("app-audiobook-audio")).toHaveAttribute(
    "src",
    /track=0/,
  );
  await page.getByRole("button", { name: "Chapters" }).first().click();
  await expect(
    page.getByRole("button", { name: /2 · Chapter 2/ }),
  ).toBeVisible();

  await page.getByRole("button", { name: /2 · Chapter 2/ }).click();

  await expect(page.getByTestId("app-audiobook-audio")).toHaveAttribute(
    "src",
    /track=1/,
  );
  await expect(page.getByText("Chapter 2", { exact: true })).toBeVisible();
});

test("audiobook study retries unavailable content beside the heading", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockAudiobookApis(page);
  const core = `**/api/content/player/audiobook/${audiobookId}*`;
  await page.route(core, (route) => fulfillJson(route, {}, 503));
  await page.goto(`/player/audiobook/${audiobookId}?origin=remote`);

  const heading = page.getByRole("heading", { name: "Content unavailable" });
  const retry = page.getByRole("button", { name: "Try again", exact: true });
  await expect(heading).toBeVisible();
  await expect(retry).toBeVisible();
  const header = page.locator("header");
  const back = header.getByRole("button", { name: "Back to audiobooks" });
  await expect(back).toBeVisible();
  const backBounds = await back.boundingBox();
  expect(backBounds).toMatchObject({ width: 40, height: 40 });
  const label = (await heading.boundingBox())!;
  const button = (await retry.boundingBox())!;
  expect(button.x - (label.x + label.width)).toBeCloseTo(8);
  expect(button.y + button.height / 2).toBeCloseTo(label.y + label.height / 2);

  await page.unroute(core);
  await retry.click();
  await expect(
    page.getByText("First chapter audio context appears in the transcript."),
  ).toBeVisible();
  expect(
    await header.getByRole("button", { name: "Go back" }).boundingBox(),
  ).toEqual(backBounds);
});

test("audiobook study links require the selected chapter's transcript before taking over playback", async ({
  page,
}) => {
  const { promise, resolve: releaseCore } = Promise.withResolvers<void>();
  await mockAudiobookApis(page, promise);
  await page.goto("/audiobook");
  await page
    .getByRole("button", {
      name: "Play Remote server audiobook Critical Audio Book",
    })
    .first()
    .click();
  const pause = page
    .getByTestId("desktop-podcast-playback-controls")
    .getByRole("button", { name: "Pause audiobook", exact: true });
  await expect(pause).toBeVisible();

  const audio = page.getByTestId("app-audiobook-audio");
  await audio.evaluate((element) => {
    element.addEventListener("pause", () =>
      element.setAttribute("data-paused-during-study-check", "true"),
    );
  });
  const openMissingTrack = () =>
    page.evaluate((url) => {
      // Simulate a restored SPA location without replacing the app-owned audio.
      history.pushState(history.state, "", url);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, `/player/audiobook/${audiobookId}?origin=remote&track=1`);
  const noTranscript = page.getByRole("heading", {
    name: "No subtitle segments for this track.",
  });
  try {
    await openMissingTrack();
    await expect(page.getByText("Loading content…")).toBeVisible();
    await expect(noTranscript).not.toBeVisible();
  } finally {
    releaseCore();
  }
  await expect(noTranscript).toBeVisible();
  await expect(audio).not.toHaveAttribute(
    "data-paused-during-study-check",
    "true",
  );
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
  await page.getByRole("button", { name: "Back to audiobooks" }).click();
  await expect(page).toHaveURL("/audiobook");
  await expect(pause).toBeVisible();

  await page.getByRole("button", { name: "Chapters", exact: true }).click();
  await page
    .getByRole("button", { name: "Study with transcript", exact: true })
    .click();
  const readyText = page.getByText(
    "First chapter audio context appears in the transcript.",
    { exact: true },
  );
  await expect(readyText).toBeVisible();
  await openMissingTrack();
  await expect(noTranscript).toBeVisible();
  await expect(readyText).not.toBeVisible();
});

test("pdf reader restores progress, manages highlights, and scans OCR", async ({
  page,
}) => {
  const { deletedHighlights, ocrScans, progressWrites } =
    await mockPdfApis(page);

  await page.goto(`/pdf/${pdfItemId}`);

  await expect(
    page.getByRole("heading", { name: "Critical PDF" }),
  ).toBeVisible();
  await expect(page.getByText("Page 2 of 3")).toBeVisible();
  await expect(page.getByAltText("Page 2", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Highlights" }).click();
  await expect(
    page.getByRole("region", { name: "PDF highlights" }),
  ).toBeVisible();
  await expect(page.getByText("Saved PDF context highlight")).toBeVisible();
  await page.getByRole("button", { name: "Delete highlight 7701" }).click();
  const deletion = page.getByRole("dialog", {
    name: "Delete highlight",
    exact: true,
  });
  await expect(deletion).toContainText("Saved PDF context highlight");
  expect(deletedHighlights).toEqual([]);
  await deletion.getByRole("button", { name: "Delete", exact: true }).click();

  await expect.poll(() => deletedHighlights).toEqual([7701]);
  await expect(page.getByText("No highlights yet.")).toBeVisible();
  await page.getByRole("button", { name: "Close highlights" }).click();

  await page.getByRole("button", { name: "Next page", exact: true }).click();

  await expect(page.getByText("Page 3 of 3")).toBeVisible();
  await expect(page.getByAltText("Page 3", { exact: true })).toBeVisible();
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
          scan.document_revision === pdfDocumentRevision &&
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

  await enableBetaFeatures(page);
  await page.goto("/comic");

  await expect(page.getByRole("link", { name: "Comics (Beta)" })).toBeVisible();
  await expect(page.getByText("Critical Comic")).toBeVisible();
  await page.getByText("Critical Comic").click();

  await expect(page).toHaveURL(/\/comic\/critical-comic/);
  await expect(page.getByText("Critical Comic").first()).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Jump to comic page. Page 2/3",
      exact: true,
    }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Next page" }).click();

  await expect(
    page.getByRole("button", {
      name: "Jump to comic page. Page 3/3",
      exact: true,
    }),
  ).toBeVisible();
  await expect
    .poll(() =>
      progressWrites.some(
        (write) =>
          write.source_type === "comic" &&
          write.source_id === comicSourceId &&
          write.document_revision === comicDocumentRevision &&
          typeof write.anchor === "object" &&
          write.anchor !== null &&
          "index" in write.anchor &&
          write.anchor.index === 2,
      ),
    )
    .toBe(true);
});
