import { expect, test, type Page } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillJson,
  installAuthenticatedSession,
  installDeterministicAudio,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";
import {
  learningProtocol,
  fulfillPlayerCore,
} from "./helpers/interactionLocalData";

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
        case "/api/review-workspace/sources":
        case "/api/review-workspace/units":
          expect(route.request().method()).toBe("GET");
          expect(["reading", "podcast"]).toContain(
            url.searchParams.get("category"),
          );
          await fulfillJson(route, {
            items: [],
            total_count: 0,
            entry_count: 0,
            eligible_task_count: 0,
            next_cursor: null,
            version: `empty-${url.searchParams.get("category")}`,
            complete: true,
            initials: {},
          });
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
  await expect(page.getByRole("tablist")).toHaveCount(0);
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
    page.getByRole("tab", { name: "Podcasts", exact: true, selected: true }),
  ).toBeVisible();
});
