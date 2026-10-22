import { act, render, waitFor } from "@testing-library/react";
import { createI18nRuntime } from "@lumoralingo/i18n";
import { I18nProvider } from "@lumoralingo/i18n/react";
import { createCurrentActivityTestProbe } from "@lumoralingo/shared/current-activity";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ReviewQueue from "./ReviewQueue";

const activityProbe = createCurrentActivityTestProbe();

function findRecentItem(type: string) {
  return activityProbe.getContext().recent.find((item) => item.type === type);
}

const mocks = vi.hoisted(() => ({
  addToast: vi.fn(),
  autoPronounce: false,
  reviewSessionId: "review-session-1",
  queueError: null as unknown,
  reviewItem: {
    id: 42,
    sentence_text: "The answer is opaque.",
    source_id: "epub:book:4",
    source_type: "epub",
  },
  play: vi.fn(async () => undefined),
  stop: vi.fn(),
  useActivitySource: vi.fn(),
  wordInspector: vi.fn((_props: Record<string, unknown>) => null),
  reviewQueueOptions: [] as Array<{
    onObservation?: (event: Record<string, unknown>) => void;
  }>,
  trackEvent: vi.fn(),
  handleAnswer: vi.fn(),
  surface: vi.fn((_props: Record<string, unknown>) => null),
  openLookup: vi.fn(),
  ensureForgotBeforeAnswerHelp: vi.fn(async () => true),
  recordAudioPlayed: vi.fn(),
  activityOptions: [] as Array<Record<string, unknown>>,
}));

vi.mock("react-router-dom", () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock("@lumoralingo/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumoralingo/shared")>()),
  useCollocationLoader: () => ({
    getCollocations: vi.fn(() => []),
    loadCollocations: vi.fn(),
  }),
  useReviewQueue: (options: {
    onObservation?: (event: Record<string, unknown>) => void;
  }) => {
    mocks.reviewQueueOptions.push(options);
    return {
      queue: [mocks.reviewItem],
      loading: false,
      queueError: mocks.queueError,
      currentItem: mocks.reviewItem,
      currentIndex: 0,
      isSubmitting: false,
      isRandomMode: false,
      reviewSessionId: mocks.reviewSessionId,
      selectedAction: null,
      submissionError: null,
      refreshQueue: vi.fn(),
      startRandomReview: vi.fn(),
      handleAnswer: mocks.handleAnswer,
      handleNext: vi.fn(),
      ensureForgotBeforeAnswerHelp: mocks.ensureForgotBeforeAnswerHelp,
      showContext: false,
      contextData: null,
      loadingContext: false,
      toggleContext: vi.fn(),
      showHelpPanel: false,
      helpContent: "",
      helpStage: 1,
      isLoadingHelp: false,
      handleForgot: vi.fn(),
      handleHelpResponse: vi.fn(),
      handleSkipHelp: vi.fn(),
      retryHelp: vi.fn(),
      recordAudioPlayed: mocks.recordAudioPlayed,
    };
  },
}));

vi.mock("../hooks/useReviewActivityTracker", () => ({
  useReviewActivityTracker: (options: Record<string, unknown>) => {
    mocks.activityOptions.push(options);
    return { recordInteraction: vi.fn() };
  },
}));

vi.mock("../hooks/useWordExplainer", () => ({
  useWordExplainer: () => ({
    selectedWord: "opaque",
    inspectorData: null,
    isInspecting: false,
    contextExplanation: "Difficult to understand.",
    isExplaining: false,
    isPhrase: false,
    explainStyle: "default",
    contextualLookupSession: null,
    conversation: undefined,
    openLookup: mocks.openLookup,
    closeInspector: vi.fn(),
    changeExplainStyle: vi.fn(),
    generatedImage: null,
    isGeneratingImage: false,
    imagePrompt: null,
    generateImage: vi.fn(),
  }),
}));

vi.mock("../components/reading/WordInspector", () => ({
  default: mocks.wordInspector,
}));

vi.mock("../components/ui", () => ({
  useToast: () => ({ addToast: mocks.addToast }),
}));

vi.mock("../components/layout/AppTopNav", () => ({ default: () => null }));
vi.mock("./ReviewQueueSurface", () => ({ ReviewQueueSurface: mocks.surface }));

vi.mock("../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: {
      settings: {
        autoPronounce: mocks.autoPronounce,
        collocationDisplayLevel: "core",
      },
    },
  }),
}));

vi.mock("../context/PodcastContext", () => ({
  usePodcast: () => ({ currentEpisode: null }),
}));

vi.mock("../utils/ttsAudio", () => ({
  TtsPlaybackSession: class MockTtsPlaybackSession {
    play = mocks.play;
    stop = mocks.stop;
  },
}));

vi.mock("../utils/currentActivity", () => ({
  useActivitySource: mocks.useActivitySource,
}));

vi.mock("../utils/analyticsTracker", () => ({
  trackEvent: mocks.trackEvent,
}));

describe("ReviewQueue dictionary lookup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.autoPronounce = false;
    mocks.reviewSessionId = "review-session-1";
    mocks.queueError = null;
    mocks.reviewItem = {
      id: 42,
      sentence_text: "The answer is opaque.",
      source_id: "epub:book:4",
      source_type: "epub",
    };
    activityProbe.clear();
    mocks.reviewQueueOptions.length = 0;
    mocks.activityOptions.length = 0;
  });

  it("passes only the queue failure flag and preserves prepared material when acquisition fails", () => {
    mocks.queueError = new Error(
      "private backend detail /internal/queue https://private.test",
    );
    const view = render(<ReviewQueue />);

    const failed = mocks.surface.mock.calls.at(-1)![0];
    expect(failed.queueLoadFailed).toBe(true);
    expect(failed).not.toHaveProperty("queueError");
    expect(failed.currentItem).toBe(mocks.reviewItem);
    expect(failed.queueLength).toBe(1);

    mocks.queueError = null;
    view.rerender(<ReviewQueue />);

    const recovered = mocks.surface.mock.calls.at(-1)![0];
    expect(recovered.queueLoadFailed).toBe(false);
    expect(recovered.currentItem).toBe(mocks.reviewItem);
  });

  it("updates the activity title without replaying the sentence when UI locale changes", async () => {
    mocks.autoPronounce = true;
    const runtime = await createI18nRuntime({ locale: "en-US" });
    const { unmount } = render(
      <I18nProvider runtime={runtime}>
        <ReviewQueue />
      </I18nProvider>,
    );
    await waitFor(() => expect(mocks.play).toHaveBeenCalledTimes(1));
    expect(mocks.play).toHaveBeenCalledWith("The answer is opaque.");

    await act(async () => {
      await runtime.changeLocale("de-DE");
    });
    expect(mocks.play).toHaveBeenCalledTimes(1);
    expect(mocks.recordAudioPlayed).toHaveBeenCalledTimes(1);
    const source = mocks.useActivitySource.mock.calls.at(-1)?.[1];
    expect(source?.contribution.title).toBe(
      runtime.t("learning:sentenceReview.title"),
    );

    unmount();
    expect(mocks.stop).toHaveBeenCalledTimes(1);
  });

  it("still auto-plays new items and honors the auto-pronunciation preference", async () => {
    const { rerender } = render(<ReviewQueue />);
    expect(mocks.play).not.toHaveBeenCalled();
    mocks.autoPronounce = true;
    rerender(<ReviewQueue />);
    await waitFor(() => expect(mocks.play).toHaveBeenCalledTimes(1));

    mocks.reviewItem = {
      ...mocks.reviewItem,
      id: 43,
      sentence_text: "A new sentence.",
    };
    rerender(<ReviewQueue />);
    await waitFor(() => expect(mocks.play).toHaveBeenCalledTimes(2));
    expect(mocks.play).toHaveBeenLastCalledWith("A new sentence.");
    rerender(<ReviewQueue />);
    expect(mocks.play).toHaveBeenCalledTimes(2);

    mocks.autoPronounce = false;
    mocks.reviewItem = {
      ...mocks.reviewItem,
      id: 44,
      sentence_text: "A silent sentence.",
    };
    rerender(<ReviewQueue />);
    expect(mocks.play).toHaveBeenCalledTimes(2);
    mocks.autoPronounce = true;
    rerender(<ReviewQueue />);
    await waitFor(() => expect(mocks.play).toHaveBeenCalledTimes(3));
    expect(mocks.play).toHaveBeenLastCalledWith("A silent sentence.");
  });

  it("auto-plays the same sentence when a new review session starts", async () => {
    mocks.autoPronounce = true;
    const { rerender } = render(<ReviewQueue />);
    await waitFor(() => expect(mocks.play).toHaveBeenCalledTimes(1));
    mocks.reviewSessionId = "review-session-2";
    rerender(<ReviewQueue />);
    await waitFor(() => expect(mocks.play).toHaveBeenCalledTimes(2));
    expect(mocks.play).toHaveBeenLastCalledWith("The answer is opaque.");
  });

  it("binds successful ratings to the shared save-and-advance command", () => {
    render(<ReviewQueue />);
    const props = mocks.surface.mock.calls.at(-1)![0];
    const onAction = props.onAction as (action: string) => void;
    onAction("remembered");
    onAction("easy");
    expect(mocks.handleAnswer.mock.calls).toEqual([["remembered"], ["easy"]]);
  });

  it("projects accepted responses to Current Activity and privacy-safe Analytics", () => {
    render(<ReviewQueue />);

    expect(mocks.activityOptions.at(-1)).toEqual({
      item: {
        reviewKind: "sentence",
        reviewItemId: "42",
        reviewMode: "due",
        sourceType: "epub",
        sourceId: "epub:book:4",
        reviewSessionId: "review-session-1",
      },
    });

    const onObservation = mocks.reviewQueueOptions.at(-1)?.onObservation;
    expect(onObservation).toBeTypeOf("function");
    onObservation?.({
      type: "response_recorded",
      reviewSessionId: "review-session-1",
      reviewMode: "due",
      sequence: 2,
      observedAt: new Date().toISOString(),
      item: {
        id: "42",
        sourceId: "epub:book:4",
        sourceType: "epub",
        sentenceText: "The answer is opaque.",
      },
      responseKind: "answer",
      action: "remembered",
      trigger: "explicit",
      durationMs: 4_200,
      outcomeAuthority: "schedule_transition",
      result: {
        item_id: 42,
        rating: "Good",
        transition_id: 9,
      },
    });

    expect(mocks.trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event_name: "review_submit",
        module: "review",
        action: "remembered",
        source: "web",
        source_type: "review",
        source_id: "epub:book:4",
        content_id: "42",
        session_id: "review-session-1",
        event_version: 2,
        attributes: expect.objectContaining({
          rating: "Good",
          transition_id: 9,
          answer_latency_ms: 4_200,
          trigger: "explicit",
          timing_authority: "review_active_v2",
        }),
      }),
    );
    expect(mocks.trackEvent.mock.calls[0]?.[0]).not.toHaveProperty(
      "duration_ms",
    );
    expect(findRecentItem("review.response_recorded.v1")).toMatchObject({
      domain: "review",
      payload: expect.objectContaining({
        reviewItemId: "42",
        action: "remembered",
        kind: "answer",
        durationMs: 4_200,
      }),
    });
  });

  it("keeps Still unclear and Next as separate semantic facts", () => {
    render(<ReviewQueue />);

    const onObservation = mocks.reviewQueueOptions.at(-1)?.onObservation;
    const base = {
      reviewSessionId: "review-session-1",
      reviewMode: "due",
      observedAt: new Date().toISOString(),
      item: {
        id: "42",
        sourceId: "epub:book:4",
        sourceType: "epub",
        sentenceText: "The answer is opaque.",
      },
    };
    onObservation?.({
      ...base,
      type: "help_responded",
      sequence: 3,
      response: "still_unclear",
      helpStage: 2,
      advances: false,
    });
    onObservation?.({
      ...base,
      type: "item_advanced",
      sequence: 4,
      toItemId: "43",
      reason: "next_after_answer",
      queueCompleted: false,
    });

    expect(findRecentItem("review.help_response.v1")).toMatchObject({
      payload: expect.objectContaining({
        response: "still_unclear",
        helpStage: 2,
        advances: false,
        initialResponse: "unclear",
      }),
    });
    expect(findRecentItem("review.item_advanced.v1")).toMatchObject({
      payload: expect.objectContaining({
        toItemId: "43",
        reason: "next_after_answer",
      }),
    });
    expect(
      mocks.trackEvent.mock.calls.map(([event]) => event.event_name),
    ).toEqual(["review_help_response", "review_item_advanced"]);
  });

  it("projects context, audio, and lifecycle observations", () => {
    render(<ReviewQueue />);
    const onObservation = mocks.reviewQueueOptions.at(-1)?.onObservation;
    const base = {
      reviewSessionId: "review-session-1",
      reviewMode: "due",
      observedAt: new Date().toISOString(),
      item: {
        id: "42",
        sourceId: "epub:book:4",
        sourceType: "epub",
        sentenceText: "The answer is opaque.",
      },
    };
    onObservation?.({
      ...base,
      type: "help_skipped",
      sequence: 4,
      helpStage: 2,
      reason: "continue",
    });
    onObservation?.({
      ...base,
      type: "context_visibility_changed",
      sequence: 5,
      visible: true,
    });
    onObservation?.({
      ...base,
      type: "audio_played",
      sequence: 6,
      target: "sentence",
      trigger: "explicit",
    });
    onObservation?.({
      type: "session_completed",
      reviewSessionId: "review-session-1",
      reviewMode: "due",
      sequence: 7,
      observedAt: new Date().toISOString(),
      reviewedItemCount: 1,
    });

    expect(activityProbe.getContext().recent.map((item) => item.type)).toEqual(
      expect.arrayContaining([
        "review.help_skipped.v1",
        "review.context_revealed.v1",
        "review.audio_played.v1",
        "review.session_completed.v1",
      ]),
    );
    expect(
      mocks.trackEvent.mock.calls.map(([event]) => event.event_name),
    ).toEqual([
      "review_help_skipped",
      "review_context_revealed",
      "review_audio_played",
      "review_session_completed",
    ]);
  });

  it("hides vocabulary mutation actions while reviewing", () => {
    render(<ReviewQueue />);

    expect(mocks.wordInspector).toHaveBeenCalled();
    const props = mocks.wordInspector.mock.calls.at(-1)?.[0];
    expect(props?.showVocabularyActions).toBe(false);
  });

  it("records lookup pronunciation separately from sentence audio", async () => {
    render(<ReviewQueue />);

    const props = mocks.wordInspector.mock.calls.at(-1)?.[0];
    const onPronunciationStarted = props?.onPronunciationStarted as
      ((text: string, trigger: "explicit" | "auto") => void) | undefined;
    expect(onPronunciationStarted).toBeTypeOf("function");
    onPronunciationStarted?.("opaque", "explicit");
    expect(mocks.play).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(mocks.recordAudioPlayed).toHaveBeenCalledWith(
        "lookup_term",
        "explicit",
      );
    });
  });

  it("publishes a Review lookup only when the lookup is accepted", async () => {
    render(<ReviewQueue />);

    const props = mocks.wordInspector.mock.calls.at(-1)?.[0];
    const onLookupTerm = props?.onLookupTerm as
      ((term: string) => void) | undefined;
    expect(onLookupTerm).toBeTypeOf("function");
    onLookupTerm?.("opaque");

    await waitFor(() => {
      expect(mocks.ensureForgotBeforeAnswerHelp).toHaveBeenCalledWith("lookup");
      expect(findRecentItem("review.lookup_opened.v1")).toMatchObject({
        domain: "review",
        payload: expect.objectContaining({
          reviewItemId: "42",
          term: "opaque",
        }),
      });
    });
    expect(mocks.openLookup).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "opaque",
        sceneKind: "review",
      }),
    );
  });
});
