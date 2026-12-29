import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContextualLookupConversationViewModel } from "@noquitlingo/shared";

import { getWordContexts, getWordUsages } from "../../api/client";
import * as auth from "../../api/auth";
import * as globalContext from "../../context/GlobalContext";
import * as aiPermissions from "../../hooks/useAiPermissions";
import { SentenceHelpPanel } from "./SentenceHelpPanel";
import { ContextualLookupConversation } from "./ContextualLookupConversation";
import WordInspector from "./WordInspector";

const toastMocks = vi.hoisted(() => ({
  addToast: vi.fn(),
  dismissToast: vi.fn(),
}));
const highlightMocks = vi.hoisted(() => ({ useHighlightState: vi.fn() }));
const pronunciationMocks = vi.hoisted(() => ({
  play: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../hooks/useHighlightState", () => highlightMocks);

vi.mock("../../services/NanoSpeechService", () => ({
  webNanoPreparation: {
    getStatus: () => "ready",
    subscribe: () => () => undefined,
    retry: vi.fn().mockResolvedValue(true),
  },
  NanoPlaybackSession: class {
    play = pronunciationMocks.play;
    stop = vi.fn();
    unlock = vi.fn();
  },
}));

vi.mock("../../api/client", () => ({
  getWordContexts: vi.fn().mockResolvedValue([]),
  getWordUsages: vi.fn().mockResolvedValue([]),
}));

vi.mock(import("../ui/Toast"), async (importOriginal) => ({
  ...(await importOriginal()),
  useToast: () => toastMocks,
  useOptionalToast: () => toastMocks,
}));

const emptyHighlights = {
  studyWordSet: new Set<string>(),
  studyPhraseSet: new Set<string>(),
  wordbookWordSet: new Set<string>(),
  wordbookPhraseSet: new Set<string>(),
  masteredWordSet: new Set<string>(),
  masteredPhraseSet: new Set<string>(),
};

beforeEach(() => {
  highlightMocks.useHighlightState.mockReturnValue(emptyHighlights);
});

const baseProps = {
  selectedWord: "tenacious",
  inspectorData: { found: false },
  isInspecting: false,
  onClose: vi.fn(),
  onMarkAsKnown: vi.fn(),
  onAddToReview: vi.fn(),
  currentSentenceContext: "She remained tenacious during practice.",
};

const usageItem = {
  word: "tenacious",
  learning_language: "en" as const,
  item_type: "word" as const,
  canonical_text: "tenacious",
  source_type: "epub",
  source_id: "epub:book-a@u2:3",
  source_title: "Usage book",
  created_at: "2026-07-14T12:00:00Z",
  context_sentence: "A tenacious learner kept going.",
};

const dictionarySourceIds = [
  "free_ecdict",
  "free_wiktextract_en",
  "local_ldoce",
  "local_collins",
];

const makeDictionarySources = () =>
  dictionarySourceIds.map((sourceId) => ({
    sourceId,
    displayName: sourceId,
    found: true,
    entries: [{ headword: "history", senses: [{ definition: "the past" }] }],
  }));

const makeConversation = (
  overrides: Partial<ContextualLookupConversationViewModel["data"]> = {},
): ContextualLookupConversationViewModel => ({
  data: {
    messages: [],
    status: "idle",
    error: null,
    canSubmit: true,
    remainingTurns: 10,
    maxTurns: 10,
    ...overrides,
  },
  actions: {
    submit: vi.fn(),
    retry: vi.fn(),
    cancel: vi.fn(),
    reset: vi.fn(),
  },
});

const getRenderedParagraph = (text: string) =>
  screen.getByText(
    (_content, element) =>
      element?.tagName.toLowerCase() === "p" && element.textContent === text,
  );

it("opens contextual sentence help in the lookup dialog and replaces its answer in place", async () => {
  vi.mocked(getWordContexts).mockClear();
  vi.mocked(getWordUsages).mockClear();
  const settings = vi.spyOn(globalContext, "useGlobalState").mockReturnValue({
    state: { settings: { learningLanguage: "en", explanationLocale: "zh-CN" } },
  } as ReturnType<typeof globalContext.useGlobalState>);
  const permission = vi
    .spyOn(aiPermissions, "useAiFeaturePermission")
    .mockReturnValue({
      allowed: true,
      canUse: () => true,
      confirm: async () => true,
      request: async () => true,
    });
  const contextualAnswer = "He had already decided before she was ready.";
  const deepAnswer = "他在她作好准备之前就已经作出了决定。";
  const fetchExplanation = vi
    .spyOn(auth, "authFetch")
    .mockImplementation(async (_path, init) => {
      const { stage } = JSON.parse(String(init?.body));
      const content = stage === 4 ? deepAnswer : contextualAnswer;
      return new Response(
        `data: ${JSON.stringify({ type: "chunk", content })}\n\ndata: {"type":"done"}\n\n`,
      );
    });
  try {
    const user = userEvent.setup();
    const target = {
      key: "review:one",
      learningLanguage: "en" as const,
      contentLanguage: "en-GB",
      text: "Although Alice hesitated, Bob had already made up his mind.",
      sourceId: "epub:book:0",
    };
    const onHelpExposure = vi.fn(async () => true);
    render(
      <SentenceHelpPanel
        target={target}
        beforeReveal={async () => true}
        onHelpExposure={onHelpExposure}
        reviewTargetKind="sentence"
        onClose={vi.fn()}
      />,
    );
    const popup = screen.getByRole("dialog", { name: "Sentence help" });
    expect(screen.getByText(target.text)).toBeVisible();
    expect(await screen.findByText(contextualAnswer)).toBeVisible();
    expect(screen.getByRole("button", { name: "Simplify" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Deep dive" }));
    expect(await screen.findByText(deepAnswer)).toBeVisible();
    expect(screen.queryByText(contextualAnswer)).not.toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBe(popup);
    expect(
      screen.queryByRole("region", { name: "Follow-up conversation" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: "Ask a follow-up question" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", {
        name: /history|pronunciation|mark known|add to review/i,
      }),
    ).not.toBeInTheDocument();
    expect(getWordContexts).not.toHaveBeenCalled();
    expect(getWordUsages).not.toHaveBeenCalled();
    expect(
      fetchExplanation.mock.calls.map(([path, init]) => [
        path,
        JSON.parse(String(init?.body)),
      ]),
    ).toEqual([
      [
        "/api/sentence-study/simplify",
        expect.objectContaining({
          sentence: target.text,
          stage: 1,
          learning_language: "en",
          content_language: "en-GB",
          explanation_locale: "zh-CN",
        }),
      ],
      [
        "/api/sentence-study/simplify",
        expect.objectContaining({
          sentence: target.text,
          stage: 4,
          learning_language: "en",
          content_language: "en-GB",
          explanation_locale: "zh-CN",
        }),
      ],
    ]);
    expect(onHelpExposure.mock.calls).toEqual([
      ["full_meaning", expect.any(String)],
      ["full_meaning", expect.any(String)],
    ]);
  } finally {
    fetchExplanation.mockRestore();
    permission.mockRestore();
    settings.mockRestore();
  }
});

it("resumes the admitted Sentence Study explanation once after first-use consent", async () => {
  const settings = vi.spyOn(globalContext, "useGlobalState").mockReturnValue({
    state: { settings: { learningLanguage: "en", explanationLocale: "en-US" } },
  } as ReturnType<typeof globalContext.useGlobalState>);
  let allowed = false;
  const request = vi.fn(async () => {
    allowed = true;
    return true;
  });
  const permission = vi
    .spyOn(aiPermissions, "useAiFeaturePermission")
    .mockImplementation(() => ({
      allowed,
      canUse: () => allowed,
      confirm: async () => false,
      request,
    }));
  const fetchExplanation = vi
    .spyOn(auth, "authFetch")
    .mockResolvedValueOnce(
      new Response(
        `data: ${JSON.stringify({ type: "error", code: "ai.consent.required", message: "AI permission required", retryable: false })}\n\n`,
      ),
    )
    .mockResolvedValueOnce(
      new Response(
        'data: {"type":"chunk","content":"The lights blinked."}\n\ndata: {"type":"done"}\n\n',
      ),
    );
  const beforeReveal = vi.fn(async () => true);
  const onClose = vi.fn();
  toastMocks.addToast.mockClear();
  try {
    render(
      <SentenceHelpPanel
        sceneKind="sentence_study"
        target={{
          key: "study:one",
          learningLanguage: "en",
          contentLanguage: "und",
          text: "The lamps flickered in the corridor.",
          sourceId: "epub:book:0",
        }}
        beforeReveal={beforeReveal}
        onClose={onClose}
      />,
    );
    expect(await screen.findByText("The lights blinked.")).toBeVisible();
    expect(request).toHaveBeenCalledOnce();
    expect(beforeReveal).toHaveBeenCalledOnce();
    const requests = fetchExplanation.mock.calls.map(([, init]) =>
      JSON.parse(String(init?.body)),
    );
    expect(requests).toHaveLength(2);
    expect(requests[0]).toEqual({ ...requests[1], cache_only: true });
    expect(requests[1]).not.toHaveProperty("cache_only");
    expect(toastMocks.addToast).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  } finally {
    fetchExplanation.mockRestore();
    permission.mockRestore();
    settings.mockRestore();
  }
});

describe("WordInspector activity and focus", () => {
  it("reports activity for interactions inside the inspector", async () => {
    const user = userEvent.setup();
    const onUserActivity = vi.fn();
    const { container } = render(
      <WordInspector
        {...baseProps}
        selectedWord="speculation"
        currentSentenceContext="Speculation mounted."
        inspectorData={{
          found: true,
          sources: [
            {
              sourceId: "free_ecdict",
              displayName: "Free ECDICT",
              found: true,
              entries: [{ headword: "speculation" }],
            },
            {
              sourceId: "local_collins",
              displayName: "Collins",
              found: true,
              entries: [{ headword: "speculation" }],
            },
          ],
        }}
        onUserActivity={onUserActivity}
      />,
    );

    await user.click(screen.getByRole("button", { name: /collins/i }));
    fireEvent.scroll(container.querySelector(".custom-scrollbar")!);
    fireEvent.keyDown(
      screen.getByRole("dialog", { name: /lookup speculation/i }),
      {
        key: "ArrowDown",
      },
    );

    expect(onUserActivity).toHaveBeenCalledTimes(4);
  });

  it("focuses the dialog shell without highlighting TTS and traps Tab navigation", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <>
        <button>Background control</button>
        <WordInspector
          {...baseProps}
          selectedWord="speculation"
          currentSentenceContext="Speculation mounted."
          inspectorData={{
            found: true,
            sources: [
              {
                sourceId: "free_ecdict",
                displayName: "Free ECDICT",
                found: true,
                entries: [{ headword: "speculation" }],
              },
            ],
          }}
        />
      </>,
    );

    const dialog = screen.getByRole("dialog", {
      name: /lookup speculation/i,
    });
    const playButton = container.querySelector(
      "button[title='Play pronunciation']",
    ) as HTMLButtonElement;
    const addToReviewButton = screen.getByRole("button", {
      name: /add to review/i,
    });

    await waitFor(() => expect(document.activeElement).toBe(dialog));
    expect(document.activeElement).not.toBe(playButton);

    await user.tab();
    expect(document.activeElement).toBe(playButton);

    await user.tab();
    expect(document.activeElement).toBe(addToReviewButton);
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Close dictionary" }),
    );

    playButton.focus();
    await user.tab({ shift: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(
      screen.getByRole("button", { name: /background control/i }),
    );
  });
});

describe("WordInspector behavior", () => {
  it("uses committed learning state for a phrase and lets a mastered term return to learning", () => {
    highlightMocks.useHighlightState.mockReturnValue({
      ...emptyHighlights,
      studyPhraseSet: new Set(["take care"]),
      masteredWordSet: new Set(["tenacious"]),
    });
    const { rerender } = render(
      <WordInspector {...baseProps} selectedWord="Take  care" />,
    );
    expect(screen.getByRole("button", { name: "Mark Known" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Add to Review" })).toBeNull();

    rerender(<WordInspector {...baseProps} />);
    expect(screen.getByRole("button", { name: "Add to Review" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Mark Known" })).toBeNull();
  });

  it("loads history when dictionary data arrives without a loading-flag change", async () => {
    const { rerender } = render(
      <WordInspector {...baseProps} inspectorData={null} />,
    );
    expect(getWordContexts).not.toHaveBeenCalled();

    rerender(<WordInspector {...baseProps} />);
    await waitFor(() => expect(getWordContexts).toHaveBeenCalledTimes(1));
    expect(getWordContexts).toHaveBeenCalledWith("tenacious", {
      learningLanguage: "en",
      limit: 30,
    });
  });

  it("does not restart pending history as partial dictionary data changes", async () => {
    let resolveHistory!: (
      value: Awaited<ReturnType<typeof getWordContexts>>,
    ) => void;
    vi.mocked(getWordContexts).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveHistory = resolve;
        }),
    );
    const { rerender } = render(<WordInspector {...baseProps} />);
    await waitFor(() => expect(getWordContexts).toHaveBeenCalledTimes(1));
    rerender(
      <WordInspector
        {...baseProps}
        inspectorData={{ found: true, sources: makeDictionarySources() }}
      />,
    );
    await act(async () => {
      resolveHistory([
        {
          word: "tenacious",
          learning_language: "en" as const,
          item_type: "word" as const,
          canonical_text: "tenacious",
          source_type: "epub",
          source_id: "epub:book-a@u2:3",
          source_title: "Preserved history",
          created_at: "2026-07-14T12:00:00Z",
          context_sentence: baseProps.currentSentenceContext,
        },
      ]);
    });
    await userEvent.click(
      await screen.findByRole("button", { name: /history \(1\)/i }),
    );
    expect(screen.getByText("Preserved history")).toBeVisible();
    expect(getWordContexts).toHaveBeenCalledTimes(1);
  });

  it("ignores history and usages from a retired lookup source", async () => {
    let resolveHistory!: (
      value: Awaited<ReturnType<typeof getWordContexts>>,
    ) => void;
    vi.mocked(getWordContexts).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveHistory = resolve;
        }),
    );
    let resolveUsages!: (
      value: Awaited<ReturnType<typeof getWordUsages>>,
    ) => void;
    vi.mocked(getWordUsages).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUsages = resolve;
        }),
    );
    const inspectorData = { found: true, sources: makeDictionarySources() };
    const { rerender } = render(
      <WordInspector
        {...baseProps}
        inspectorData={inspectorData}
        lookupSourceMeta={{ sourceType: "epub", sourceId: "book-a" }}
      />,
    );
    await waitFor(() => expect(getWordContexts).toHaveBeenCalledTimes(1));
    rerender(
      <WordInspector
        {...baseProps}
        inspectorData={inspectorData}
        lookupSourceMeta={{ sourceType: "epub", sourceId: "book-b" }}
      />,
    );
    await waitFor(() => expect(getWordContexts).toHaveBeenCalledTimes(2));
    await act(async () => {
      resolveHistory([
        {
          word: "tenacious",
          learning_language: "en" as const,
          item_type: "word" as const,
          canonical_text: "tenacious",
          source_type: "epub",
          source_id: "book-a",
          source_title: "Retired history",
          created_at: "2026-07-14T12:00:00Z",
          context_sentence: baseProps.currentSentenceContext,
        },
      ]);
    });
    await act(async () => {
      resolveUsages([usageItem]);
    });
    await userEvent.click(screen.getByRole("button", { name: /history/i }));
    expect(screen.queryByText("Retired history")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /usages/i }),
    ).not.toBeInTheDocument();
  });

  it("shows History as pending from selection until the deferred request settles", async () => {
    const pending =
      Promise.withResolvers<Awaited<ReturnType<typeof getWordContexts>>>();
    vi.mocked(getWordContexts).mockReturnValueOnce(pending.promise);
    const inspectorData = {
      found: true,
      sources: makeDictionarySources(),
    };
    const { rerender } = render(
      <WordInspector
        {...baseProps}
        inspectorData={inspectorData}
        isInspecting
      />,
    );
    expect(screen.getByText("the past")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /history/i }));
    expect(getWordContexts).not.toHaveBeenCalled();
    expect(screen.getByText("Loading lookup history…")).toBeVisible();
    expect(screen.queryByText(/No history yet/)).not.toBeInTheDocument();
    rerender(
      <WordInspector
        {...baseProps}
        inspectorData={inspectorData}
        isInspecting={false}
      />,
    );
    await waitFor(() => expect(getWordContexts).toHaveBeenCalledTimes(1));
    expect(screen.getByText("Loading lookup history…")).toBeVisible();
    await act(async () => pending.resolve([]));
    expect(screen.getByText(/No history yet/)).toBeVisible();
    expect(
      screen.queryByText("Loading lookup history…"),
    ).not.toBeInTheDocument();
  });
  it("shows loading instead of a read failure while unavailable definitions are still pending", () => {
    const retry = vi.fn();
    const { rerender } = render(
      <WordInspector
        {...baseProps}
        isInspecting
        onRetryDictionary={retry}
        inspectorData={{
          found: false,
          sources: [],
          dictionaryState: "unavailable",
        }}
      />,
    );
    expect(screen.queryByText("Couldn't load definitions.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByText("Retrieving data…")).toBeVisible();

    rerender(
      <WordInspector
        {...baseProps}
        onRetryDictionary={retry}
        inspectorData={{
          found: true,
          sources: makeDictionarySources(),
        }}
      />,
    );
    expect(screen.getByText("the past")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("keeps usable definitions quiet and offers retry only for an unavailable lookup", async () => {
    const retry = vi.fn();
    const { rerender } = render(
      <WordInspector
        {...baseProps}
        isInspecting
        onRetryDictionary={retry}
        inspectorData={{
          found: true,
          refreshFailed: true,
          sources: [
            {
              sourceId: "free_demo",
              displayName: "Dictionary",
              found: true,
              entry: {
                headword: "tenacious",
                senses: [{ definition: "A saved definition." }],
              },
            },
          ],
        }}
      />,
    );
    expect(screen.getByText("A saved definition.")).toBeVisible();
    expect(
      screen.queryByText(
        "Couldn't refresh definitions. Showing saved definitions.",
      ),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const failedLookup = {
      ...baseProps,
      onRetryDictionary: retry,
      inspectorData: {
        found: false,
        sources: [],
        dictionaryState: "unavailable" as const,
      },
    };
    rerender(<WordInspector {...failedLookup} />);
    const dialog = screen.getByRole("dialog", { name: "Lookup tenacious" });
    const notice = within(dialog).getByRole("alert");
    expect(notice).toHaveTextContent("Couldn't load definitions.");
    const retryButton = within(notice).getByRole("button", {
      name: "Try again",
    });
    expect(retryButton).not.toHaveTextContent(/\S/);
    await userEvent.click(retryButton);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(dialog).toHaveFocus();
    expect(notice).not.toBeInTheDocument();

    rerender(<WordInspector {...failedLookup} isInspecting />);
    rerender(<WordInspector {...failedLookup} />);
    const repeatedNotice = within(dialog).getByRole("alert");
    await userEvent.click(
      within(repeatedNotice).getByRole("button", {
        name: "Dismiss notification",
      }),
    );
    await waitFor(() => expect(repeatedNotice).not.toBeInTheDocument());
    expect(dialog).toHaveFocus();
    expect(retry).toHaveBeenCalledTimes(1);
  });
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows the shared unavailable message when the dictionary is not configured", () => {
    render(
      <WordInspector
        {...baseProps}
        inspectorData={{
          found: false,
          sources: [],
          dictionaryState: "unconfigured",
        }}
      />,
    );

    expect(screen.getByText("No dictionary is available")).toBeInTheDocument();
    expect(screen.queryByText("Word not found")).not.toBeInTheDocument();
  });

  it("keeps lookup history accessible when the dictionary is not configured", async () => {
    const user = userEvent.setup();
    vi.mocked(getWordContexts).mockResolvedValueOnce([
      {
        word: "tenacious",
        learning_language: "en" as const,
        item_type: "word" as const,
        canonical_text: "tenacious",
        source_type: "epub",
        source_id: "epub:book-a@u2:3",
        source_title: "A Test Book",
        created_at: "2026-07-14T12:00:00Z",
        context_sentence: "She remained tenacious during practice.",
      },
    ]);

    render(
      <WordInspector
        {...baseProps}
        inspectorData={{
          found: false,
          sources: [],
          dictionaryState: "unconfigured",
        }}
      />,
    );

    await user.click(
      await screen.findByRole("button", { name: /history \(1\)/i }),
    );

    expect(screen.queryByText("Lookup History")).not.toBeInTheDocument();
    expect(screen.getByText("A Test Book")).toBeInTheDocument();
    expect(screen.queryByText("Word not found")).not.toBeInTheDocument();
  });

  it("shows both the book and chapter for reading lookup history", async () => {
    const user = userEvent.setup();
    vi.mocked(getWordContexts).mockResolvedValueOnce([
      {
        word: "perennial",
        learning_language: "en" as const,
        item_type: "word" as const,
        canonical_text: "perennial",
        source_type: "epub",
        source_id: "epub:book-a@u2:3",
        source_title: "A Test Book",
        chapter_title: "Chapter 2",
        created_at: "2026-07-14T12:00:00Z",
        context_sentence: "These perennial plants return every spring.",
      },
    ]);

    render(
      <WordInspector
        {...baseProps}
        selectedWord="perennial"
        currentSentenceContext="These perennial plants return every spring."
      />,
    );

    await user.click(
      await screen.findByRole("button", { name: /history \(1\)/i }),
    );

    expect(screen.getByText("A Test Book")).toBeInTheDocument();
    expect(screen.getByText("Chapter 2")).toBeInTheDocument();
  });

  it("uses a browser-extension icon for extension lookup history", async () => {
    const user = userEvent.setup();
    vi.mocked(getWordContexts).mockResolvedValueOnce([
      {
        word: "tenacious",
        learning_language: "en" as const,
        item_type: "word" as const,
        canonical_text: "tenacious",
        source_type: "browser_extension",
        source_id: "https://example.com/article",
        source_title: "Example article",
        created_at: "2026-07-14T12:00:00Z",
        context_sentence: "The writer remained tenacious.",
      },
    ]);

    const { container } = render(<WordInspector {...baseProps} />);

    await user.click(
      await screen.findByRole("button", { name: /history \(1\)/i }),
    );

    expect(screen.getByText("browser extension")).toBeInTheDocument();
    expect(container.querySelector("svg.lucide-puzzle")).not.toBeNull();
  });

  it("reports pronunciation and inspector-section semantics", async () => {
    vi.mocked(getWordUsages).mockResolvedValueOnce([usageItem]);
    const user = userEvent.setup();
    const onLookupInteraction = vi.fn();
    render(
      <WordInspector
        {...baseProps}
        inspectorData={{ found: true, sources: makeDictionarySources() }}
        onLookupInteraction={onLookupInteraction}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: /play pronunciation/i }),
    );
    await user.click(await screen.findByRole("button", { name: /usages/i }));

    expect(onLookupInteraction).toHaveBeenNthCalledWith(1, {
      type: "pronunciation_requested",
    });
    expect(onLookupInteraction).toHaveBeenNthCalledWith(2, {
      type: "section_viewed",
      section: "usages",
    });
  });

  it("notifies once for a failed pronunciation without adding an inline alert", async () => {
    toastMocks.addToast.mockClear();
    pronunciationMocks.play.mockRejectedValueOnce(
      new Error("Decoder unavailable"),
    );
    const user = userEvent.setup();
    render(<WordInspector {...baseProps} />);
    const play = screen.getByRole("button", { name: /play pronunciation/i });
    await user.click(play);
    await waitFor(() =>
      expect(toastMocks.addToast).toHaveBeenCalledExactlyOnceWith(
        "Pronunciation could not be played.",
        "error",
      ),
    );
    expect(
      screen.queryByText("Pronunciation could not be played."),
    ).not.toBeInTheDocument();
    expect(play).toBeEnabled();
  });

  it("toggles the same header button in both directions after successful writes", async () => {
    const user = userEvent.setup();
    let accept!: () => void;
    const onAddToReview = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          accept = resolve;
        }),
    );
    const onMarkAsKnown = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    const onClose = vi.fn();
    render(
      <WordInspector
        {...baseProps}
        onAddToReview={onAddToReview}
        onMarkAsKnown={onMarkAsKnown}
        onClose={onClose}
      />,
    );

    const addButton = screen.getByRole("button", { name: "Add to Review" });
    const closeButton = screen.getByRole("button", {
      name: "Close dictionary",
    });
    expect(closeButton.textContent).toBe("");
    expect(closeButton.querySelector("svg")).toBeInTheDocument();
    expect(closeButton.parentElement).toContainElement(addButton);
    await user.click(addButton);
    expect(addButton).toHaveAttribute("aria-busy", "true");
    expect(addButton).toHaveFocus();
    await user.click(addButton);
    expect(onAddToReview).toHaveBeenCalledExactlyOnceWith("tenacious");
    expect(screen.queryByRole("button", { name: "Mark Known" })).toBeNull();

    await act(async () => accept());
    const markKnown = screen.getByRole("button", { name: "Mark Known" });
    expect(markKnown).toBe(addButton);
    await user.click(markKnown);
    expect(onMarkAsKnown).toHaveBeenCalledWith("tenacious");
    expect(screen.getByRole("button", { name: "Mark Known" })).toBe(addButton);

    await user.click(markKnown);
    expect(screen.getByRole("button", { name: "Add to Review" })).toBe(
      addButton,
    );
    expect(
      screen.getByRole("dialog", { name: "Lookup tenacious" }),
    ).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    await user.click(closeButton);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("leaves Add to Review available after a rejected write", async () => {
    const failure = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const user = userEvent.setup();
      const onAddToReview = vi
        .fn()
        .mockRejectedValue(new Error("write failed"));
      render(<WordInspector {...baseProps} onAddToReview={onAddToReview} />);

      const addButton = screen.getByRole("button", { name: "Add to Review" });
      await user.click(addButton);
      expect(addButton).toHaveAttribute("aria-disabled", "false");
      expect(screen.queryByRole("button", { name: "Mark Known" })).toBeNull();
      expect(toastMocks.addToast).toHaveBeenLastCalledWith(
        "The word wasn't added to review. Try again.",
        "error",
      );
    } finally {
      failure.mockRestore();
    }
  });

  it("does not carry a pending addition into a different lookup", async () => {
    const user = userEvent.setup();
    let accept!: () => void;
    const onAddToReview = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          accept = resolve;
        }),
    );
    const { rerender } = render(
      <WordInspector {...baseProps} onAddToReview={onAddToReview} />,
    );
    await user.click(screen.getByRole("button", { name: "Add to Review" }));
    rerender(<WordInspector {...baseProps} selectedWord="resilient" />);
    await act(async () => accept());

    expect(screen.getByRole("button", { name: "Add to Review" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Mark Known" })).toBeNull();
  });

  it("hides vocabulary mutation actions during a review lookup", () => {
    render(<WordInspector {...baseProps} showVocabularyActions={false} />);

    expect(
      screen.queryByRole("button", { name: /mark known/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /add to review/i }),
    ).not.toBeInTheDocument();
  });

  it("closes the lookup dialog with Escape", () => {
    const onClose = vi.fn();

    render(<WordInspector {...baseProps} onClose={onClose} />);

    fireEvent.keyDown(
      screen.getByRole("dialog", { name: /lookup tenacious/i }),
      {
        key: "Escape",
      },
    );

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("discovers usages in the background with current-book scope and hides the tab again for an empty lookup", async () => {
    const user = userEvent.setup();
    vi.mocked(getWordUsages).mockResolvedValueOnce([usageItem]);
    const props = {
      ...baseProps,
      inspectorData: { found: true, sources: makeDictionarySources() },
      lookupSourceMeta: { sourceType: "epub", sourceId: "epub:book-a@u2:3" },
    };
    const { rerender } = render(<WordInspector {...props} />);

    expect(
      screen.queryByRole("button", { name: /usages/i }),
    ).not.toBeInTheDocument();
    const usagesTab = await screen.findByRole("button", {
      name: /usages \(1\)/i,
    });
    expect(getWordUsages).toHaveBeenCalledWith("tenacious", {
      learningLanguage: "en",
      limit: 10,
      excludeSentence: "She remained tenacious during practice.",
      sourceType: "epub",
      sourceId: "epub:book-a@u2:3",
      scope: "current_book",
    });
    await user.click(usagesTab);
    for (const title of screen.getAllByText("Usage book")) {
      expect(title).toBeVisible();
    }
    await user.click(screen.getByRole("button", { name: /free_ecdict/i }));
    await user.click(usagesTab);
    expect(getWordUsages).toHaveBeenCalledTimes(1);

    rerender(<WordInspector {...props} selectedWord="resilient" />);
    await waitFor(() => expect(getWordUsages).toHaveBeenCalledTimes(2));
    expect(
      screen.queryByRole("button", { name: /usages/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("the past")).toBeVisible();
  });

  it.each([false, true])(
    "uses arriving usages after a definition miss unless the learner chose a source (selected: %s)",
    async (selected) => {
      const usages =
        Promise.withResolvers<Awaited<ReturnType<typeof getWordUsages>>>();
      vi.mocked(getWordUsages).mockReturnValueOnce(usages.promise);
      render(
        <WordInspector
          {...baseProps}
          inspectorData={{
            lookupPolicy: "selected-online",
            found: false,
            sources: [
              {
                displayName: "Dictionary service",
                sourceId: "service",
                status: "unavailable",
              },
            ],
          }}
        />,
      );
      if (selected)
        fireEvent.click(
          screen.getByRole("button", { name: "Dictionary service" }),
        );
      await act(async () => usages.resolve([usageItem]));
      const usagesTab = await screen.findByRole("button", {
        name: /usages \(1\)/i,
      });
      if (selected) {
        expect(screen.queryByText("Other Usages")).not.toBeInTheDocument();
        fireEvent.click(usagesTab);
      }
      expect(screen.getByText("Other Usages")).toBeVisible();
    },
  );

  it("hides empty usages while keeping dictionary sources and history visible", async () => {
    const { container } = render(
      <WordInspector
        {...baseProps}
        inspectorData={{ found: true, sources: makeDictionarySources() }}
      />,
    );

    const dictionaryTabScroller = container.querySelector(
      ".reading-dictionary-tab-scrollbar",
    );
    expect(dictionaryTabScroller).not.toBeNull();
    expect(dictionaryTabScroller).toHaveClass(
      "overflow-x-auto",
      "border-e",
      "border-border-subtle",
    );
    expect(screen.getByRole("button", { name: /free_ecdict/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /local_collins/i })).toBeTruthy();
    await waitFor(() => expect(getWordUsages).toHaveBeenCalledTimes(1));
    expect(
      screen.queryByRole("button", { name: /usages/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /history/i })).toBeTruthy();
  });

  it("gives history the full tab bar when every dictionary misses and usages are empty", async () => {
    vi.mocked(getWordContexts).mockResolvedValueOnce([
      {
        word: "dysmorphia",
        learning_language: "en" as const,
        item_type: "word" as const,
        canonical_text: "dysmorphia",
        source_type: "epub",
        source_id: "epub:book-a@u2:3",
        source_title: "A Test Book",
        created_at: "2026-07-14T12:00:00Z",
        context_sentence: "The article discusses dysmorphia.",
      },
    ]);

    const { container } = render(
      <WordInspector
        {...baseProps}
        selectedWord="dysmorphia"
        inspectorData={{
          found: false,
          sources: dictionarySourceIds.map((sourceId) => ({
            sourceId,
            displayName: sourceId,
            found: false,
            entries: [],
          })),
        }}
      />,
    );

    const historyTab = await screen.findByRole("button", {
      name: /history \(1\)/i,
    });
    expect(
      screen.queryByRole("button", { name: /usages/i }),
    ).not.toBeInTheDocument();

    expect(
      container.querySelector(".reading-dictionary-tab-scrollbar"),
    ).toBeNull();
    expect(historyTab.parentElement).toHaveClass("flex-1");
    expect(historyTab).toHaveClass("flex-1");
  });

  it("renders Wiktextract source display labels from dictionary metadata", () => {
    render(
      <WordInspector
        {...baseProps}
        inspectorData={{
          found: true,
          sources: [
            {
              sourceId: "free_wiktextract_en",
              displayName: "Wiktextract",
              found: true,
              entries: [
                { headword: "history", senses: [{ definition: "the past" }] },
              ],
            },
          ],
        }}
      />,
    );

    expect(screen.getByRole("button", { name: /^Wiktextract$/i })).toBeTruthy();
  });

  it("rotates dictionary tabs and independently admits each visited source", async () => {
    const user = userEvent.setup();
    const onMeaningExposure = vi
      .fn<
        (
          word: string,
          sentence: string | null,
          kind: "full_meaning" | "follow_up",
          eventId: string,
        ) => Promise<boolean>
      >()
      .mockResolvedValue(true);
    const { container } = render(
      <WordInspector
        {...baseProps}
        meaningExposureKey="attempt-1"
        onMeaningExposure={onMeaningExposure}
        inspectorData={{ found: true, sources: makeDictionarySources() }}
      />,
    );
    const dictionaryTabScroller = container.querySelector(
      ".reading-dictionary-tab-scrollbar",
    );
    const tabLabels = () =>
      Array.from(dictionaryTabScroller?.querySelectorAll("button") || []).map(
        (button) => button.textContent?.trim(),
      );

    expect(tabLabels()).toEqual(dictionarySourceIds);
    await waitFor(() => expect(screen.getByText("the past")).toBeVisible());
    expect(onMeaningExposure).toHaveBeenCalledTimes(1);
    const firstEventId = onMeaningExposure.mock.calls[0][3];
    expect(firstEventId).toMatch(/^[a-f0-9-]{36}$/);
    let allow!: (accepted: boolean) => void;
    onMeaningExposure.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          allow = resolve;
        }),
    );

    await user.click(
      screen.getByRole("button", { name: /free_wiktextract_en/i }),
    );

    expect(tabLabels()).toEqual([
      "free_wiktextract_en",
      "local_ldoce",
      "local_collins",
      "free_ecdict",
    ]);
    expect(onMeaningExposure).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("the past")).not.toBeInTheDocument();
    await act(async () => allow(true));
    expect(screen.getByText("the past")).toBeVisible();

    await user.click(screen.getByRole("button", { name: /local_ldoce/i }));

    expect(tabLabels()).toEqual([
      "local_ldoce",
      "local_collins",
      "free_ecdict",
      "free_wiktextract_en",
    ]);
    expect(onMeaningExposure).toHaveBeenCalledTimes(3);
    expect(
      new Set(onMeaningExposure.mock.calls.map((call) => call[3])).size,
    ).toBe(3);
    await user.click(screen.getByRole("button", { name: /free_ecdict/i }));
    expect(onMeaningExposure).toHaveBeenCalledTimes(4);
    expect(onMeaningExposure.mock.calls[3]).toEqual([
      baseProps.selectedWord,
      baseProps.currentSentenceContext,
      "full_meaning",
      firstEventId,
    ]);
  });

  it("scrolls each typed follow-up to the newest user turn", () => {
    const requestAnimationFrameSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        callback(0);
        return 1;
      });
    const offsetTopSpy = vi
      .spyOn(HTMLElement.prototype, "offsetTop", "get")
      .mockImplementation(function getOffsetTop(this: HTMLElement) {
        if (this.dataset.testid === "contextual-conversation-scroll-anchor") {
          return 420;
        }
        if (this.dataset.testid === "contextual-latest-user-turn") {
          return this.textContent?.includes("second question") ? 180 : 40;
        }
        return 0;
      });

    try {
      const { container, rerender } = render(
        <WordInspector
          {...baseProps}
          contextualLookupSessionKey="session-1"
          conversation={makeConversation()}
        />,
      );
      const scroller = container.querySelector<HTMLDivElement>(
        "[data-word-inspector] .custom-scrollbar",
      );
      expect(scroller).not.toBeNull();
      const scrollTo = vi.fn();
      Object.defineProperty(scroller as HTMLDivElement, "scrollTo", {
        configurable: true,
        value: scrollTo,
      });

      rerender(
        <WordInspector
          {...baseProps}
          contextualLookupSessionKey="session-1"
          conversation={makeConversation({
            status: "streaming",
            canSubmit: false,
            messages: [
              {
                id: "user-1",
                role: "user",
                content: "first question",
                status: "complete",
              },
              {
                id: "assistant-1",
                role: "assistant",
                content: "first answer",
                status: "complete",
              },
            ],
          })}
        />,
      );
      expect(scrollTo).toHaveBeenLastCalledWith({
        top: 460,
        behavior: "smooth",
      });

      scrollTo.mockClear();
      rerender(
        <WordInspector
          {...baseProps}
          contextualLookupSessionKey="session-1"
          conversation={makeConversation({
            status: "streaming",
            canSubmit: false,
            messages: [
              {
                id: "user-1",
                role: "user",
                content: "first question",
                status: "complete",
              },
              {
                id: "assistant-1",
                role: "assistant",
                content: "first answer",
                status: "complete",
              },
              {
                id: "user-2",
                role: "user",
                content: "second question",
                status: "complete",
              },
              {
                id: "assistant-2",
                role: "assistant",
                content: "",
                status: "streaming",
              },
            ],
          })}
        />,
      );

      expect(scrollTo).toHaveBeenLastCalledWith({
        top: 600,
        behavior: "smooth",
      });
      expect(scrollTo).not.toHaveBeenCalledWith({
        top: 420,
        behavior: "smooth",
      });
    } finally {
      offsetTopSpy.mockRestore();
      requestAnimationFrameSpy.mockRestore();
    }
  });

  it("shows the composer only for contextual sessions and sends Enter", () => {
    const conversation = makeConversation();
    const { rerender } = render(<WordInspector {...baseProps} />);
    expect(
      screen.queryByLabelText("Ask a follow-up question"),
    ).not.toBeInTheDocument();

    rerender(
      <WordInspector
        {...baseProps}
        contextualLookupSessionKey="session-1"
        conversation={conversation}
      />,
    );
    const input = screen.getByLabelText("Ask a follow-up question");
    expect(input).toHaveAttribute(
      "placeholder",
      "Ask about this word or phrase…",
    );
    expect(input).toHaveAttribute("rows", "1");
    expect(input).toHaveClass("min-h-8", "text-base", "leading-6", "py-1");
    expect(
      screen.queryByText("10 questions remaining"),
    ).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: "What tone is this?" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(conversation.actions.submit).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(conversation.actions.submit).toHaveBeenCalledWith(
      "What tone is this?",
    );
    expect(input).toHaveValue("");
  });

  it("keeps the follow-up composer on a neutral surface", () => {
    render(
      <WordInspector
        {...baseProps}
        contextualLookupSessionKey="session-1"
        conversation={makeConversation()}
      />,
    );

    const input = screen.getByLabelText("Ask a follow-up question");
    expect(input.parentElement).toHaveClass("bg-surface-card");
    expect(input.parentElement).not.toHaveClass("bg-surface-raised");
  });

  it("toasts once when the configured limit is reached", () => {
    const conversation = makeConversation({
      status: "streaming",
      canSubmit: false,
      remainingTurns: 1,
      maxTurns: 4,
    });
    const { rerender, unmount } = render(
      <ContextualLookupConversation conversation={conversation} />,
    );

    rerender(
      <ContextualLookupConversation
        conversation={makeConversation({
          status: "limit_reached",
          canSubmit: false,
          remainingTurns: 0,
          maxTurns: 4,
        })}
      />,
    );
    rerender(
      <ContextualLookupConversation
        conversation={makeConversation({
          status: "limit_reached",
          canSubmit: false,
          remainingTurns: 0,
          maxTurns: 4,
        })}
      />,
    );
    unmount();
    render(
      <ContextualLookupConversation
        conversation={makeConversation({
          status: "limit_reached",
          canSubmit: false,
          remainingTurns: 0,
          maxTurns: 4,
        })}
      />,
    );

    expect(toastMocks.addToast).toHaveBeenCalledTimes(1);
    expect(toastMocks.addToast).toHaveBeenCalledWith(
      "This lookup reached the 4-question limit.",
      "warning",
    );
    expect(
      screen.queryByText("This lookup reached the 4-question limit."),
    ).not.toBeInTheDocument();
  });

  it("renders streamed messages and retries a failed assistant message", async () => {
    const user = userEvent.setup();
    const conversation = makeConversation({
      status: "error",
      messages: [
        {
          id: "user-1",
          role: "user",
          content: "Can I replace it?",
          status: "complete",
        },
        {
          id: "assistant-1",
          role: "assistant",
          content: "Only in",
          status: "error",
          error: {
            code: "upstream_error",
            retryable: true,
          },
        },
      ],
      error: {
        code: "upstream_error",
        retryable: true,
      },
    });
    render(
      <WordInspector
        {...baseProps}
        contextualLookupSessionKey="session-1"
        conversation={conversation}
      />,
    );

    expect(screen.getByText("Can I replace it?")).toBeInTheDocument();
    expect(getRenderedParagraph("Only in")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /try again/i }));
    expect(conversation.actions.retry).toHaveBeenCalledWith("assistant-1");
  });

  it("turns progressive actions into presets without replacing the original explanation", async () => {
    const user = userEvent.setup();
    const conversation = makeConversation({ canSubmit: false });
    const onExplainStyle = vi.fn();
    render(
      <WordInspector
        {...baseProps}
        contextExplanation="Original contextual explanation."
        currentStyle="default"
        onExplainStyle={onExplainStyle}
        contextualLookupSessionKey="session-1"
        conversation={conversation}
      />,
    );

    const simplify = screen.getByRole("button", { name: "Simplify" });
    const deepDive = screen.getByRole("button", { name: /deep dive/i });
    expect(simplify).toBeEnabled();
    expect(deepDive).toBeEnabled();
    await user.click(simplify);
    await user.click(deepDive);

    expect(
      getRenderedParagraph("Original contextual explanation."),
    ).toBeInTheDocument();
    expect(onExplainStyle).toHaveBeenNthCalledWith(1, "simple");
    expect(onExplainStyle).toHaveBeenNthCalledWith(2, "deep");
    expect(conversation.actions.submit).not.toHaveBeenCalled();
  });

  it("keeps the header review action usable when follow-up AI is unavailable", async () => {
    const user = userEvent.setup();
    const onAddToReview = vi.fn();
    const conversation = makeConversation({
      status: "error",
      canSubmit: false,
      error: {
        code: "provider_unavailable",
        retryable: false,
      },
    });
    render(
      <WordInspector
        {...baseProps}
        onAddToReview={onAddToReview}
        contextualLookupSessionKey="session-1"
        conversation={conversation}
      />,
    );

    expect(
      screen.getByText("We couldn't start this conversation. Try again."),
    ).toBeVisible();
    expect(screen.getByLabelText("Send follow-up question")).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Add to Review" }));
    expect(onAddToReview).toHaveBeenCalledWith("tenacious");
  });

  it("shows the contextual explanation without an AI label or sparkle header", () => {
    const { container } = render(
      <WordInspector
        {...baseProps}
        contextExplanation="A meaning grounded in the current sentence."
      />,
    );

    expect(
      getRenderedParagraph("A meaning grounded in the current sentence."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Context AI")).not.toBeInTheDocument();
    expect(screen.queryByText("Phrase Insight")).not.toBeInTheDocument();
    expect(container.querySelector("svg.lucide-sparkles")).toBeNull();
  });
});
