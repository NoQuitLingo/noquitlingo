import { expect, test, type Page } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillDictionaryRoute,
  fulfillJson,
  installAuthenticatedSession,
  installDeterministicAudio,
  installStrictApiMock,
  readJsonBody,
  fulfillReadingResponse,
} from "./helpers/apiMock";
import {
  learningProtocol,
  fulfillPlayerCore,
  fulfillIdleInteractionRoute,
  interactionRevision,
  studyData,
  readingUnits,
  readCommittedBusinessRows,
} from "./helpers/interactionLocalData";
import { readRetainedContent } from "./helpers/retainedContent";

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

  await installStrictApiMock(
    page,
    "critical voice practice",
    async (route, url) => {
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
          nextContentRequests.push(
            Object.fromEntries(url.searchParams.entries()),
          );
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
                    definition:
                      "surrounding words or facts that clarify meaning",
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
        case "/api/speech-synthesis": {
          const payload = route.request().postDataJSON() as { text?: string };
          ttsTexts.push(payload.text || "");
          await route.fulfill({
            status: 200,
            contentType: "audio/mpeg",
            body: "",
          });
          return true;
        }
        default:
          return false;
      }
    },
  );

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
      sentence_text:
        "A follow up sentence checks whether the meaning is clear.",
      sentence_index: 1,
      review_fail_count: 0,
      start_time_seconds: 4,
      end_time_seconds: 8,
    },
  ];

  const protocol = learningProtocol([
    {
      domain: "podcast",
      target: "93001",
      data: {
        eligible: true,
        item: reviewItem,
        signals: reviewSignals,
        session_id: null,
        progress_state: null,
      },
      commands: ["podcast.start", "podcast.progress", "podcast.complete"],
      onEvidence: ({ command }) => {
        if (command.type === "podcast.start") {
          sessionStarts.push(command);
          return { session_id: 94001 };
        }
        if (command.type === "podcast.progress")
          progressWrites.push({ progress_state: command.value });
        if (command.type === "podcast.complete") {
          completions.push(command);
          return { signal_count: 1 };
        }
      },
    },
  ]);
  await installStrictApiMock(
    page,
    "critical podcast review detail",
    async (route, url) => {
      if (await protocol.handler(route, url)) return true;
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;

      switch (url.pathname) {
        case "/api/content-review/items/93001":
          await fulfillJson(route, reviewItem);
          return true;
        case "/api/content-review/items/93001/signals":
          await fulfillJson(route, reviewSignals);
          return true;
        case "/api/content/player/podcast/9301":
          await fulfillPlayerCore(route, {
            id: "podcast:9301",
            source_type: "podcast",
            title: "Podcast Review Episode",
            audio_url: "/api/podcast/episode/9301/audio",
            metadata: { episode_id: 9301, transcript_revision: "legacy" },
            blocks: reviewSignals.map((signal) => ({
              type: "audio_segment",
              text: signal.sentence_text,
              sentences: [signal.sentence_text],
              start_time: signal.start_time_seconds,
              end_time: signal.end_time_seconds,
            })),
          });
          return true;
        case "/api/podcast/episodes/batch":
          await fulfillJson(route, [
            {
              episode: {
                id: 9301,
                title: "Podcast Review Episode",
                guid: "review-9301",
                audio_url: "/api/podcast/episode/9301/audio",
                duration_seconds: 8,
              },
              feed: { id: 1, title: "Review feed" },
            },
          ]);
          return true;
        case "/api/podcast/transcription-jobs/batch":
          await fulfillJson(route, {
            jobs: {},
            transcripts: { 9301: { revision: "legacy", available: true } },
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
        // Live session/start/progress/complete endpoints are retired here.
        // The real local owner commits commands, then replays exact receipts.
        case "/api/review/queue":
          await fulfillJson(route, { count: 0, items: [] });
          return true;
        case "/api/reading-review/queue":
          await fulfillJson(route, { due_count: 0, total_count: 0, items: [] });
          return true;
        case "/api/content-review/podcast/queue":
          await fulfillJson(route, { due_count: 0, total_count: 0, items: [] });
          return true;
        case "/api/podcast-review/inventory":
          await fulfillJson(route, {
            due_count: 0,
            new_count: 0,
            pending_sync_count: 0,
            upload_failed_count: 0,
            next_due_at: null,
            first_due_clip: null,
            first_new_clip: null,
          });
          return true;
        default:
          return false;
      }
    },
  );

  return { completions, progressWrites, sessionStarts, protocol };
}

async function mockReviewApis(page: Page, sentenceText?: string) {
  const completions: Array<Record<string, unknown>> = [];
  const corrections: Array<Record<string, unknown>> = [];
  const helpRequests: Array<Record<string, unknown>> = [];
  let completed = false;
  const reviewItem = {
    id: 501,
    source_id: "epub:review-book:0",
    sentence_index: 7,
    difficulty_type: "manual",
    sentence_text:
      sentenceText ?? "A careful learner checks context before answering.",
    highlighted_items: ["context"],
    due_at: "2026-06-28T00:00:00.000Z",
    enrolled_at: "2026-06-20T00:00:00.000Z",
    is_first_review: false,
    source_title: "Review Book",
    chapter_title: "Review Chapter",
  };

  const contextSentences = [
    ...Array.from(
      { length: 6 },
      (_, index) => `Earlier factual sentence ${index + 1}.`,
    ),
    "A previous surrounding thought.",
    reviewItem.sentence_text,
    "A final surrounding thought.",
  ];
  const protocol = learningProtocol([
    {
      domain: "study",
      target: reviewItem.source_id,
      data: studyData(reviewItem.source_id, contextSentences.length),
      commands: ["reading.lookup", "study.record", "study.enroll"],
    },
    {
      domain: "sentence",
      target: "501",
      data: { eligible: true, item: reviewItem },
      commands: ["sentence.answer", "sentence.correct"],
      onEvidence: ({ command }) => {
        const result = {
          item_id: 501,
          transition_id: 9501,
          action: command.action,
          rating:
            command.action === "easy"
              ? "Easy"
              : command.action === "forgot"
                ? "Again"
                : "Good",
          answered_at: "2026-06-28T00:00:00Z",
          next_due_at: "2026-07-03T00:00:00Z",
          corrected_at: null,
        };
        if (command.type === "sentence.answer") {
          completions.push({ item_id: 501, action: command.action });
          completed = true;
        }
        if (command.type === "sentence.correct")
          corrections.push({ item_id: 501, action: command.action });
        return result;
      },
    },
  ]);
  await installAuthenticatedSession(page);
  await installStrictApiMock(page, "critical review", async (route, url) => {
    if (await protocol.handler(route, url)) return true;
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (
      url.pathname !== "/api/sentence-study/explain-word" &&
      (await fulfillDictionaryRoute(route, url))
    )
      return true;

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
          count: completed ? 0 : 1,
          items: completed ? [] : [reviewItem],
        });
        return true;
      }
      case "/api/reading-review/queue":
      case "/api/content-review/podcast/queue":
        await fulfillJson(route, {
          due_count: 0,
          total_count: 0,
          items: [],
        });
        return true;
      case "/api/podcast-review/inventory":
        await fulfillJson(route, {
          due_count: 0,
          new_count: 0,
          pending_sync_count: 0,
          upload_failed_count: 0,
          next_due_at: null,
          first_due_clip: null,
          first_new_clip: null,
        });
        return true;
      // The retired /review/context fixture cannot provide neighbors. The real
      // prepared owner acquires the exact paragraph sentences/revision instead.
      case "/api/content/reading/core":
      case "/api/content/reading/state":
        expect(route.request().method()).toBe("GET");
        expect(url.searchParams.get("source_id")).toBe(reviewItem.source_id);
        await fulfillReadingResponse(route, url, {
          id: reviewItem.source_id,
          source_type: "epub",
          title: "Review Chapter",
          full_text: contextSentences.join(" "),
          sentence_count: contextSentences.length,
          sentences: contextSentences,
          blocks: [
            {
              type: "paragraph",
              text: contextSentences.join(" "),
              sentences: contextSentences,
            },
          ],
          metadata: {
            artifact_key: interactionRevision,
            document_revision: interactionRevision,
            source_item_id: "review-book",
          },
        });
        return true;
      case "/api/content/units/epub":
        expect(url.searchParams.get("item_id")).toBe("review-book");
        await fulfillJson(
          route,
          readingUnits("review-book", [
            {
              source_id: reviewItem.source_id,
              title: "Review Chapter",
              sentence_count: contextSentences.length,
            },
          ]),
        );
        return true;
      case "/api/review/stats":
        await fulfillJson(route, {
          total_items: 1,
          due_items: completed ? 0 : 1,
          total_reviews: completed ? 1 : 0,
        });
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
      case "/api/sentence-study/explain-word": {
        const body = await readJsonBody<{ style: string }>(route);
        helpRequests.push(body);
        const content =
          body.style === "default"
            ? Array.from(
                { length: 35 },
                (_, index) =>
                  `**Context clue ${index + 1}**\n\nLook at the surrounding words before choosing a meaning.`,
              ).join("\n\n")
            : `**Review help: ${body.style}**\n\nContext means the surrounding words that help explain a sentence.`;
        await route.fulfill({
          status: 200,
          contentType: "text/event-stream",
          body: `data: ${JSON.stringify({ type: "chunk", content })}\n\ndata: {"type":"done"}\n\n`,
        });
        return true;
      }
      // Direct answer endpoints are deliberately not allowed. Local acceptance
      // is followed by factual command replay, not a manufactured transition.
      default:
        return fulfillIdleInteractionRoute(route, url);
    }
  });

  return { completions, corrections, helpRequests, protocol };
}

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

  await expect(
    page.getByRole("heading", { name: "Voice Practice" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Voice Learning Mode" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Start session" }).click();

  await expect(
    page.getByText("Context helps careful listeners infer meaning."),
  ).toBeVisible();
  await expect
    .poll(() => sessionStarts)
    .toEqual([{ source_type: "dictionary", source_id: "mixed" }]);
  await expect.poll(() => nextContentRequests).toEqual([{}]);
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
        learning_language: "en",
      },
    ]);

  await page.getByRole("button", { name: "Definition" }).click();
  await expect(
    page.getByText("surrounding words or facts that clarify meaning"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Translation" }).click();
  await expect(page.getByText("语境")).toBeVisible();

  await page
    .getByRole("button", {
      name: /Context helps careful listeners infer meaning/,
    })
    .click();
  await expect(
    page.getByText(/A listener uses surrounding words/),
  ).toBeVisible();

  await page.getByRole("button", { name: "I don't understand" }).click();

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

  await page.getByRole("button", { name: "Got it" }).click();

  await expect
    .poll(() => interactions.some((body) => body.user_intention === "continue"))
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
  const { completions, progressWrites, sessionStarts, protocol } =
    await mockPodcastReviewDetailApis(page);

  await page.goto("/review/podcast/93001");

  await expect(
    page.getByRole("heading", { name: "Podcast Review Episode" }),
  ).toBeVisible();
  await expect(page.getByText("1 / 2")).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Review modes" }),
  ).toHaveCount(0);
  await expect.poll(() => sessionStarts).toEqual([{ type: "podcast.start" }]);

  await page.getByRole("button", { name: "Still unclear" }).click();
  await page.getByRole("button", { name: "Still unclear" }).click();
  await expect(page.getByText(/The speaker used context/)).toBeVisible();
  await expect
    .poll(() =>
      progressWrites.some((write) => {
        const state = write.progress_state as
          Record<string, unknown> | undefined;
        const failCounts = state?.session_fail_counts as
          Record<string, unknown> | undefined;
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

  await expect.poll(() => completions).toHaveLength(1);
  expect(completions[0]).toMatchObject({
    type: "podcast.complete",
    session: protocol.events.find(
      (event) => event.command.type === "podcast.start",
    )?.operation_id,
    signals: [expect.objectContaining({ sentence_index: 0 })],
    result_summary: {
      high_difficulty_count: 1,
      reviewed_sentence_count: 2,
    },
  });
  await expect(page).toHaveURL(/\/review\?tab=podcast/);
  await expect(
    page.getByRole("navigation", { name: "Review modes" }),
  ).toBeVisible();
});

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 390, height: 667 },
  { width: 1440, height: 844 },
]) {
  test(`sentence assistance anchors its footer across all stages at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const { completions, corrections, helpRequests } =
      await mockReviewApis(page);
    await page.goto("/review/sentences");
    if (width === 1440) {
      // Exercise the shared renderer's Electron titlebar height contract.
      await page.addStyleTag({
        content: ":root { --lumoralingo-titlebar-height: 36px; }",
      });
    }
    await expect(
      page.getByRole("banner").getByTestId("sentence-review-progress"),
    ).toBeVisible();
    await expect(
      page.getByRole("main").getByTestId("sentence-review-progress"),
    ).toHaveCount(0);
    const expectIconTools = async () => {
      for (const name of [
        "Play sentence audio",
        "Show or hide sentence context",
        "Refresh queue",
      ]) {
        const button = page.getByRole("button", { name, exact: true });
        await expect(button).toHaveText("");
        await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        await expect(button).toHaveCSS("border-width", "0px");
        const box = await button.boundingBox();
        expect(box!.width).toBeGreaterThanOrEqual(44);
        expect(box!.height).toBeGreaterThanOrEqual(44);
      }
    };
    await expectIconTools();
    await page.getByRole("button", { name: "Forgot", exact: true }).click();
    const usableBottom = height - (width === 1440 ? 36 : 0);
    let actionTop: number | undefined;
    for (const stage of [1, 2, 3, 4]) {
      await expect(
        page.getByRole("progressbar", { name: "AI analysis" }),
      ).toHaveAttribute("aria-valuenow", String(stage));
      await expect(
        page.getByRole("region", { name: "AI analysis" }),
      ).toHaveAttribute("aria-busy", "false");
      await expect(
        page.getByRole("navigation", { name: "Review modes" }),
      ).toHaveCount(0);
      const unclear = page.getByRole("button", {
        name: "Still Unclear",
        exact: true,
      });
      const understood = page.getByRole("button", {
        name: "I Understand Now",
        exact: true,
      });
      const skip = page.getByRole("button", {
        name: "Skip for now",
        exact: true,
      });
      for (const button of [unclear, understood, skip]) {
        await expect(button).toBeVisible();
        const box = await button.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.y).toBeGreaterThanOrEqual(0);
        expect(box!.y + box!.height).toBeLessThanOrEqual(usableBottom);
        expect(box!.height).toBeGreaterThanOrEqual(44);
      }
      // Merely being visible is insufficient: short help used to strand the
      // actions midway down the page and move them when the next stage loaded.
      const skipBox = await skip.boundingBox();
      const bottomGap = usableBottom - (skipBox!.y + skipBox!.height);
      expect(bottomGap).toBeGreaterThanOrEqual(8);
      expect(bottomGap).toBeLessThanOrEqual(24);
      const unclearBox = await unclear.boundingBox();
      actionTop ??= unclearBox!.y;
      expect(Math.abs(unclearBox!.y - actionTop)).toBeLessThanOrEqual(1);
      const toolbar = page.getByRole("button", { name: "Play sentence audio" });
      await expectIconTools();
      if (stage !== 2) {
        const sentence = await page
          .getByText("A careful learner checks context before answering.", {
            exact: true,
          })
          .boundingBox();
        const help = await page
          .getByRole("region", { name: "AI analysis" })
          .boundingBox();
        expect(help!.y - (sentence!.y + sentence!.height)).toBeLessThanOrEqual(
          32,
        );
        const content = await page
          .getByTestId("sentence-review-help-content")
          .boundingBox();
        const scroll = await page
          .getByTestId("sentence-review-help-scroll")
          .boundingBox();
        const tools = await toolbar.boundingBox();
        const availableTop = tools!.y + tools!.height + 16;
        const availableBottom = scroll!.y + scroll!.height - 16;
        // Center the compact group, not the entire scrolling surface (which
        // would clip the start of long explanations above the scroll origin).
        if (content!.height <= availableBottom - availableTop) {
          const spaceAbove = content!.y - availableTop;
          const spaceBelow = availableBottom - (content!.y + content!.height);
          expect(Math.abs(spaceAbove - spaceBelow)).toBeLessThanOrEqual(2);
        } else {
          expect(content!.y).toBeGreaterThanOrEqual(availableTop);
        }
      }
      if (stage === 2) {
        await expect(
          page.getByText("Context clue 35", { exact: true }),
        ).toBeAttached();
        const scroll = page.getByTestId("sentence-review-help-scroll");
        expect(
          await scroll.evaluate(
            (node) => node.scrollHeight > node.clientHeight,
          ),
        ).toBe(true);
        const before = await understood.boundingBox();
        await scroll.evaluate((node) => {
          node.scrollTop = node.scrollHeight;
        });
        await expect(
          page.getByText("Context clue 35", { exact: true }),
        ).toBeInViewport();
        expect(await understood.boundingBox()).toEqual(before);
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await unclear.click();
    }
    await expect(
      page.getByRole("heading", { name: "All Caught Up" }),
    ).toBeVisible();
    expect(helpRequests.map((request) => request.style)).toEqual([
      "brief",
      "default",
      "simple",
      "deep",
    ]);
    expect(completions).toHaveLength(1);
    expect(completions[0]).toMatchObject({ item_id: 501, action: "forgot" });
    expect(corrections).toHaveLength(0);
  });
}

for (const { width, height } of [
  { width: 320, height: 568 },
  { width: 390, height: 667 },
  { width: 1440, height: 844 },
]) {
  test(`sentence ratings stay reachable with long context at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const sentence = Array.from(
      { length: 18 },
      () => "A careful learner checks context before answering.",
    ).join(" ");
    const { completions, corrections } = await mockReviewApis(page, sentence);
    await page.goto("/review/sentences");
    if (width === 1440)
      await page.addStyleTag({
        content: ":root { --lumoralingo-titlebar-height: 36px; }",
      });
    const usableBottom = height - (width === 1440 ? 36 : 0);
    await expect(
      page.getByRole("heading", { name: "Sentence Review" }),
    ).toBeVisible();
    await expect(page.getByText("Review Book · Review Chapter")).toBeVisible();
    await page
      .getByRole("button", { name: "Show or hide sentence context" })
      .click();
    await expect(
      page.getByText("A previous surrounding thought."),
    ).toBeInViewport();
    // Context should surround the current sentence, not repeat the target.
    await expect(page.getByText(sentence, { exact: true })).toHaveCount(1);
    const scroll = page.getByTestId("sentence-review-scroll");
    expect(
      await scroll.evaluate((node) => node.scrollHeight > node.clientHeight),
    ).toBe(true);
    const footer = page.getByTestId("sentence-review-actions");
    const before = await footer.boundingBox();
    await scroll.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await expect(
      page.getByText("A final surrounding thought."),
    ).toBeInViewport();
    expect(await footer.boundingBox()).toEqual(before);
    for (const name of ["Forgot", "Remembered", "Easy"]) {
      const button = page.getByRole("button", { name, exact: true });
      const box = await button.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.y + box!.height).toBeLessThanOrEqual(usableBottom);
      await expect(button).toHaveAttribute("aria-pressed", "false");
    }
    await page.getByRole("button", { name: "Remembered", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "All Caught Up" }),
    ).toBeVisible();
    expect(completions).toHaveLength(1);
    expect(corrections).toHaveLength(0);
    await expect(
      page.getByRole("button", { name: "Next", exact: true }),
    ).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await expect(
      page.getByRole("heading", { name: "All Caught Up" }),
    ).toBeVisible();
  });
}

test("Sentence context restores factual neighbors after closing and reopening Chromium IndexedDB owners offline", async ({
  page,
  context,
}) => {
  await mockReviewApis(page);
  await page.goto("/review/sentences");
  await page
    .getByRole("button", { name: "Show or hide sentence context" })
    .click();
  await expect(page.getByText("A previous surrounding thought.")).toBeVisible();
  await expect(page.getByText("A final surrounding thought.")).toBeVisible();
  await expect
    .poll(async () =>
      (await readRetainedContent(page, "reading-core")).map(
        (row) => row.value.id,
      ),
    )
    .toContain("epub:review-book:0");
  await expect
    .poll(async () =>
      (await readCommittedBusinessRows(page, "review-items")).map(
        (row) => row.value.snapshot,
      ),
    )
    .toContainEqual(
      expect.objectContaining({
        domain: "sentence",
        target: "501",
        content_revision: interactionRevision,
      }),
    );
  // Closing the page retires its actual JS owners/database connections. The next
  // page admits the saved account normally and cannot acquire learning material.
  await page.close();
  const reopened = await context.newPage();
  const { completions, corrections } = await mockReviewApis(reopened);
  await reopened.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (
      [
        "/api/review/queue",
        "/api/content/reading/core",
        "/api/content/reading/state",
      ].includes(path) ||
      /^\/api\/learning\/local\/prepare\/(sentence|study)\/(501|epub%3Areview-book%3A0)$/.test(
        path,
      )
    ) {
      await route.abort("internetdisconnected");
      return;
    }
    await route.fallback();
  });
  await reopened.goto("/review/sentences");
  await expect(
    reopened.getByText("Review Book · Review Chapter"),
  ).toBeVisible();
  await reopened
    .getByRole("button", { name: "Show or hide sentence context" })
    .click();
  await expect(
    reopened.getByText("A previous surrounding thought."),
  ).toBeVisible();
  await expect(
    reopened.getByText("A final surrounding thought."),
  ).toBeVisible();
  await expect(
    reopened.getByText("A careful learner checks context before answering.", {
      exact: true,
    }),
  ).toHaveCount(1);
  expect(completions).toEqual([]);
  expect(corrections).toEqual([]);
  await reopened.close();
});

for (const action of ["Remembered", "Easy"]) {
  test(`review hub saves ${action} and advances without a Next step`, async ({
    page,
  }) => {
    const { completions, corrections } = await mockReviewApis(page);

    await page.goto("/review");

    await expect(
      page.getByRole("heading", { name: "Sentence Review" }),
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Review modes" }),
    ).toBeVisible();
    await page.getByRole("link", { name: /Continue sentence review/ }).click();

    await expect(page).toHaveURL(/\/review\/sentences/);
    await expect(
      page.getByText("A careful learner checks context before answering."),
    ).toBeVisible();

    await expect(
      page.getByRole("navigation", { name: "Review modes" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: action, exact: true }).click();

    await expect.poll(() => completions).toHaveLength(1);
    expect(completions[0]).toMatchObject({
      item_id: 501,
      action: action.toLowerCase(),
    });
    await expect(
      page.getByRole("button", { name: "Next", exact: true }),
    ).toHaveCount(0);
    expect(corrections).toHaveLength(0);
    await expect(
      page.getByRole("heading", { name: "All Caught Up" }),
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Review modes" }),
    ).toHaveCount(0);
  });
}
