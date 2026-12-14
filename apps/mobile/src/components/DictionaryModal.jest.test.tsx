import React from "react";
import {
  AccessibilityInfo,
  AppState,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
} from "react-native";
import type {
  ContextualLookupConversationViewModel,
  ContextualLookupStreamHandlers,
} from "@lumoralingo/shared";
import {
  MobileSentenceHelpPanel,
  MobileSentenceStudyHelpPanel,
  useMobileSentenceHelp,
} from "../features/reading/SentenceHelpPanel";
import { setupUser } from "../test/renderWithProviders";
import { Puzzle } from "lucide-react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { vocabularyApi, speechSynthesisApi } from "@lumoralingo/api";

import {
  DictionaryModal,
  DictionaryBodySection,
  DictionaryExplanationSection,
  DictionaryModalHeader,
  DictionaryTabBar,
  getLoopedDictionaryTabs,
  getSourceIcon,
} from "./DictionaryModal";
import {
  DictionaryConversationComposer,
  DictionaryConversationSection,
} from "./DictionaryConversationSection";
import { SimpleMarkdown } from "./SimpleMarkdown";
import { StreamingSimpleMarkdown } from "./StreamingSimpleMarkdown";
import { showNativeAlert } from "./ui/nativeDialog";
import { NativeNoticeHost } from "./ui/NativeNoticeHost";
import {
  getActiveNativeNotice,
  resetNativeNoticesForTests,
} from "./ui/nativeNotice";
import { createMobileExplanationStore } from "../contextualLookup/mobileExplanationStore";
import { colorTokensByTheme } from "../styles/tokens";

let mockAdmission = { scope: "account-a", epoch: 0 };
const mockAdmissionListeners = new Set<() => void>();
const mockCache = {
  getAdmission: () => mockAdmission,
  subscribe: (listener: () => void) => {
    mockAdmissionListeners.add(listener);
    return () => {
      mockAdmissionListeners.delete(listener);
    };
  },
};
jest.mock("react-native-gesture-handler", () =>
  require("../test/reactNativeGestureHandlerMock"),
);

jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useAnimatedRef: () => require("react").useRef(null),
  useSharedValue: (value: unknown) =>
    require("react").useRef({ value }).current,
}));
jest.mock("../lib/activeWordbookSnapshot", () => ({
  useEffectiveHighlightSets: () => ({
    learningLanguage: "en",
    studyWordSet: new Set(),
    studyPhraseSet: new Set(),
    wordbookWordSet: new Set(),
    wordbookPhraseSet: new Set(),
    masteredWordSet: new Set(),
    masteredPhraseSet: new Set(),
  }),
}));

jest.mock("../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));

// These modal tests run without an app account or remote permissions query.
jest.mock("../features/ai-consent/useAiPermissions", () => {
  const permission = {
    allowed: false,
    canUse: () => false,
    confirm: async () => false,
  };
  return { useAiFeaturePermission: () => permission };
});

jest.mock("./ui/nativeDialog", () => ({
  showNativeAlert: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("lucide-react-native", () => ({
  AlertTriangle: () => null,
  Check: () => null,
  Info: () => null,
  BookOpen: () => null,
  Bookmark: () => null,
  Brain: () => null,
  Calendar: () => null,
  FileText: () => null,
  Image: () => null,
  Languages: () => null,
  Loader2: () => null,
  Mic: () => null,
  Plus: () => null,
  Puzzle: () => null,
  RefreshCw: () => null,
  Send: () => null,
  Volume2: () => null,
  X: () => null,
}));

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: require("react-native").View,
  SafeAreaView: require("react-native").View,
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 24, left: 0 }),
}));

const mockNanoSpeech = {
  play: jest.fn().mockResolvedValue(undefined),
  stop: jest.fn(),
};
jest.mock("../services/NanoSpeechService", () => ({
  nativeNanoPreparation: {
    getStatus: () => "ready",
    subscribe: () => () => undefined,
    retry: jest.fn().mockResolvedValue(true),
  },
  NanoPlaybackSession: class {
    play(...args: unknown[]) {
      return mockNanoSpeech.play(...args);
    }
    stop() {
      return mockNanoSpeech.stop();
    }
  },
}));

jest.mock("@lumoralingo/api", () => ({
  ...jest.requireActual("@lumoralingo/api"),
  speechSynthesisApi: { synthesize: jest.fn() },
  vocabularyApi: {
    getContexts: jest.fn(),
    getUsages: jest.fn(),
  },
}));

let mockPhrasePermission = true;
const mockReviewExplanation = jest.fn<
  () => void,
  [Record<string, unknown>, ContextualLookupStreamHandlers]
>();

jest.mock("expo-router", () => ({
  ...jest.requireActual("expo-router"),
  useFocusEffect: jest.fn(),
}));

jest.mock("../features/ai-consent/useAiPermissions", () => ({
  useAiFeaturePermission: () => ({
    allowed: mockPhrasePermission,
    canUse: () => mockPhrasePermission,
  }),
}));

jest.mock("../contextualLookup/mobileContextualLookupStreamClient", () => ({
  createMobileFollowUpStreamClient: () => ({
    streamTurn: (...args: Parameters<typeof mockReviewExplanation>) =>
      mockReviewExplanation(...args),
  }),
  createMobileContextualLookupStreamClient: () => ({ streamTurn: jest.fn() }),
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
    submit: jest.fn(),
    retry: jest.fn(),
    cancel: jest.fn(),
    reset: jest.fn(),
  },
});

const contextualModalProps = {
  visible: true,
  onClose: jest.fn(),
  inspectorData: { found: false },
  contextExplanation: "Original contextual explanation.",
  isInspecting: false,
  isExplaining: false,
  selectedWord: "tenacious",
  explainStyle: "default",
  onExplainStyle: jest.fn(),
  onMarkAsKnown: jest.fn(),
  currentSentenceContext: "She remained tenacious during practice.",
};

it("uses the lookup sheet for contextual sentence help without dictionary controls or reads", async () => {
  jest.clearAllMocks();
  const regular = "He already had a decision in mind when Alice held back.";
  const simple = "Alice was unsure. Bob had already decided.";
  mockReviewExplanation.mockImplementation(({ stage }, handlers) => {
    handlers.onEvent({
      type: "chunk",
      content: stage === 3 ? simple : regular,
    });
    handlers.onEvent({ type: "done" });
    return jest.fn();
  });
  const target = {
    key: "review:one",
    learningLanguage: "en" as const,
    contentLanguage: "en-GB",
    text: "Although Alice hesitated, Bob had already made up his mind.",
    sourceId: "epub:book:0",
  };
  const onClose = jest.fn();
  const onHelpExposure = jest.fn(async () => true);
  try {
    const user = setupUser();
    const props = {
      target,
      beforeReveal: async () => true,
      onHelpExposure,
      reviewTargetKind: "sentence" as const,
      onClose,
    };
    const { rerender } = render(<MobileSentenceHelpPanel {...props} />);
    expect(screen.getByText(target.text)).toBeVisible();
    expect(await screen.findByText(regular)).toBeVisible();
    expect(screen.getByText("Deep dive")).toBeVisible();
    await user.press(screen.getByText("Simplify"));
    expect(await screen.findByText(simple)).toBeVisible();
    expect(screen.queryByText(regular)).toBeNull();
    expect(
      screen.getByPlaceholderText("Ask a follow-up question"),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", {
        name: /still unclear|pronunciation|mark known|add to review/i,
      }),
    ).toBeNull();
    expect(vocabularyApi.getContexts).not.toHaveBeenCalled();
    expect(vocabularyApi.getUsages).not.toHaveBeenCalled();
    expect(mockReviewExplanation.mock.calls.map(([body]) => body)).toEqual([
      expect.objectContaining({
        sentence: target.text,
        stage: 1,
        learning_language: "en",
        content_language: "en-GB",
      }),
      expect.objectContaining({
        sentence: target.text,
        stage: 3,
        learning_language: "en",
        content_language: "en-GB",
      }),
    ]);
    // Revoking phrase assistance withdraws the composer, not the sentence answer.
    mockPhrasePermission = false;
    rerender(<MobileSentenceHelpPanel {...props} />);
    expect(
      screen.queryByPlaceholderText("Ask a follow-up question"),
    ).toBeNull();
    expect(screen.getByText(simple)).toBeVisible();
    await user.press(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  } finally {
    mockPhrasePermission = true;
  }
});

describe("Sentence Study help feedback", () => {
  const studyTarget = {
    key: "study:one",
    learningLanguage: "en" as const,
    contentLanguage: "en-US",
    text: "We made a plan to get the ball rolling before noon.",
    sourceId: "epub:study:0",
  };

  function StudyHelpRequest() {
    const [target, setTarget] = React.useState<typeof studyTarget | null>(
      studyTarget,
    );
    const close = React.useCallback(() => setTarget(null), []);
    const isCurrent = React.useCallback(() => Boolean(target), [target]);
    const help = useMobileSentenceHelp({
      target,
      sceneKind: "sentence_study",
      beforeReveal: async () => true,
      isCurrent,
      onClose: close,
    });
    return (
      <>
        {target ? (
          <MobileSentenceStudyHelpPanel
            sentence={target.text}
            help={help}
            isCurrent={isCurrent}
            onClose={close}
          />
        ) : null}
        <NativeNoticeHost />
      </>
    );
  }

  let previousAppState: typeof AppState.currentState;
  beforeEach(() => {
    previousAppState = AppState.currentState;
    AppState.currentState = "active";
    mockPhrasePermission = false;
    mockReviewExplanation.mockReset().mockReturnValue(jest.fn());
  });

  afterEach(() => {
    AppState.currentState = previousAppState;
    mockPhrasePermission = true;
    act(() => resetNativeNoticesForTests());
  });

  it("shows only an iconless notice for an uncached explanation without permission", async () => {
    render(<StudyHelpRequest />);
    await waitFor(() =>
      expect(mockReviewExplanation).toHaveBeenCalledWith(
        expect.objectContaining({
          cache_only: true,
          learning_language: "en",
          content_language: "en-US",
        }),
        expect.any(Object),
      ),
    );
    expect(screen.queryByText("Sentence help")).toBeNull();

    await act(async () => {
      mockReviewExplanation.mock.calls[0][1].onEvent({
        type: "error",
        code: "ai.consent.required",
        message: "AI permission is required.",
        retryable: false,
      });
    });

    const notice = await screen.findByTestId("native-notice");
    expect(
      within(notice).getByText("Please turn on AI explanations in Settings."),
    ).toBeOnTheScreen();
    expect(screen.queryByText("Sentence help")).toBeNull();
    expect(screen.queryByText("Explanation unavailable")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("shows a saved explanation without a notice when permission is off", async () => {
    const answer = "We planned to start before noon.";
    mockReviewExplanation.mockImplementation((_, handlers) => {
      handlers.onEvent({ type: "chunk", content: answer });
      handlers.onEvent({ type: "done" });
      return jest.fn();
    });
    render(<StudyHelpRequest />);

    expect(await screen.findByText(answer)).toBeVisible();
    expect(screen.queryByTestId("native-notice")).toBeNull();
  });

  it("keeps the sheet open and retries a genuine connection failure", async () => {
    mockReviewExplanation.mockImplementationOnce((_, handlers) => {
      handlers.onTransportError({ code: "network_error", retryable: true });
      return jest.fn();
    });
    render(<StudyHelpRequest />);

    await setupUser().press(
      await screen.findByRole("button", { name: "Try again" }),
    );
    await waitFor(() => expect(mockReviewExplanation).toHaveBeenCalledTimes(2));
    expect(screen.getByText("Sentence help")).toBeVisible();
    expect(screen.queryByTestId("native-notice")).toBeNull();
  });
});

describe("DictionaryModal feedback layer", () => {
  it("shows a one-line pronunciation failure notice in the modal, not the header", async () => {
    resetNativeNoticesForTests();
    const originalAppState = Object.getOwnPropertyDescriptor(
      AppState,
      "currentState",
    );
    Object.defineProperty(AppState, "currentState", {
      configurable: true,
      value: "active",
    });
    try {
      mockNanoSpeech.play.mockRejectedValueOnce(new Error("Playback failed"));
      const view = render(<DictionaryModal {...contextualModalProps} />);
      fireEvent.press(
        screen.getByRole("button", {
          name: "Play pronunciation for tenacious",
        }),
      );

      const notice = await within(screen.UNSAFE_getByType(Modal)).findByTestId(
        "native-notice",
      );
      expect(within(notice).getByText("Audio unavailable")).toBeOnTheScreen();
      expect(getActiveNativeNotice()?.singleLine).toBe(true);
      expect(
        within(screen.getByTestId("dictionary-modal-drag-area")).queryByRole(
          "alert",
        ),
      ).toBeNull();

      await act(async () => {
        view.rerender(
          <DictionaryModal {...contextualModalProps} selectedWord="rational" />,
        );
      });
      expect(getActiveNativeNotice()).toBeNull();
    } finally {
      act(() => resetNativeNoticesForTests());
      if (originalAppState)
        Object.defineProperty(AppState, "currentState", originalAppState);
    }
  });
});

describe("DictionaryModal lookup recovery", () => {
  it("shows loading rather than a failure while unavailable definitions are pending", () => {
    render(
      <DictionaryModal
        {...contextualModalProps}
        isInspecting
        onRetryDictionary={jest.fn()}
        inspectorData={{
          found: false,
          sources: [],
          dictionaryState: "unavailable",
        }}
      />,
    );
    expect(screen.queryByText("Couldn't load definitions.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByRole("progressbar")).toBeTruthy();
  });

  it("keeps usable definitions quiet and offers retry only for an unavailable lookup", () => {
    const retry = jest.fn();
    const { rerender } = render(
      <DictionaryModal
        {...contextualModalProps}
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
    expect(screen.getByText("A saved definition.")).toBeTruthy();
    expect(
      screen.queryByText(
        "Couldn't refresh definitions. Showing saved definitions.",
      ),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    rerender(
      <DictionaryModal
        {...contextualModalProps}
        onRetryDictionary={retry}
        inspectorData={{
          found: false,
          sources: [],
          dictionaryState: "unavailable",
        }}
      />,
    );
    fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});

describe("DictionaryModal dictionary rendering", () => {
  beforeEach(() => {
    jest.mocked(vocabularyApi.getContexts).mockResolvedValue([]);
    jest.mocked(vocabularyApi.getUsages).mockResolvedValue([]);
  });

  it("never shows a named source while its lookup is pending or after a miss", () => {
    const modal = (status: "pending" | "not-found") => (
      <DictionaryModal
        {...contextualModalProps}
        isInspecting={status === "pending"}
        inspectorData={{
          found: false,
          sources: [
            {
              sourceId: "device:example",
              displayName: "Example",
              source: { origin: "device", installationId: "example" },
              found: false,
              status,
              entries: [],
            },
          ],
        }}
      />
    );
    const { rerender } = render(modal("pending"));
    const exampleTab = () => screen.queryByRole("tab", { name: "Example" });
    expect(exampleTab()).toBeNull();
    expect(screen.queryByText("Preparing lookup…")).toBeNull();
    fireEvent.press(screen.getByRole("tab", { name: /^History/i }));
    expect(
      screen.getByRole("tab", { name: /^History/i, selected: true }),
    ).toBeOnTheScreen();

    rerender(modal("not-found"));
    expect(exampleTab()).toBeNull();
    expect(
      screen.getByRole("tab", { name: /^History/i, selected: true }),
    ).toBeOnTheScreen();
  });

  it.each(["error", "unavailable"] as const)(
    "keeps an actionable %s local tab, then switches to a useful result after a final miss",
    (status) => {
      const inspectorData = (localStatus: string) => ({
        found: true,
        sources: [
          {
            sourceId: "device:local",
            displayName: "Device Dictionary",
            source: { origin: "device", installationId: "local" },
            found: false,
            status: localStatus,
            entries: [],
          },
          {
            sourceId: "online",
            displayName: "Online Dictionary",
            found: true,
            entries: [
              {
                headword: "tenacious",
                senses: [{ definition: "A useful definition." }],
              },
            ],
          },
        ],
      });
      const { rerender } = render(
        <DictionaryModal
          {...contextualModalProps}
          inspectorData={inspectorData(status)}
        />,
      );
      expect(
        screen.getByRole("tab", { name: "Device Dictionary", selected: true }),
      ).toBeOnTheScreen();

      rerender(
        <DictionaryModal
          {...contextualModalProps}
          inspectorData={inspectorData("not-found")}
        />,
      );
      expect(
        screen.queryByRole("tab", { name: "Device Dictionary" }),
      ).toBeNull();
      expect(
        screen.getByRole("tab", { name: "Online Dictionary", selected: true }),
      ).toBeOnTheScreen();
      expect(screen.getByText("A useful definition.")).toBeOnTheScreen();
      expect(screen.queryByText("Word not found")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Open Settings" }),
      ).toBeNull();
    },
  );

  it("hides a local dictionary with no result without hiding the original phrase or explanation", () => {
    render(
      <DictionaryModal
        {...contextualModalProps}
        selectedWord="stone sarcophagus"
        inspectorData={{
          found: false,
          sources: [
            {
              sourceId: "device:local",
              displayName: "Device Dictionary",
              source: { origin: "device", installationId: "local" },
              status: "not-found",
              found: false,
              entries: [],
            },
          ],
        }}
      />,
    );
    expect(screen.queryByRole("tab", { name: "Device Dictionary" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open Settings" })).toBeNull();
    expect(screen.getByText("stone sarcophagus")).toBeOnTheScreen();
    expect(
      screen.getByText("Original contextual explanation."),
    ).toBeOnTheScreen();
  });

  it("renders the bounded real dictionary result while AI is still streaming", () => {
    render(
      <DictionaryModal
        {...contextualModalProps}
        contextExplanation="A partial explanation "
        inspectorData={{
          found: true,
          sources: [
            {
              sourceId: "local_ldoce",
              displayName: "Local LDOCE",
              found: true,
              entries: [
                {
                  headword: "uncached",
                  senses: Array.from({ length: 8 }, (_, index) => ({
                    definition: `Definition ${index + 1}`,
                  })),
                },
              ],
            },
          ],
        }}
        isExplaining
        selectedWord="uncached"
      />,
    );

    expect(screen.getByText("Definition 1")).toBeTruthy();
    expect(screen.getByText("Definition 5")).toBeTruthy();
    expect(screen.queryByText("Definition 6")).toBeNull();
    expect(
      screen.getByLabelText("Show next 3 senses, 3 remaining"),
    ).toBeTruthy();
    expect(screen.queryByText("More dictionary details loading…")).toBeNull();
  });
});

describe("DictionaryModal semantic interactions", () => {
  it("pronounces the selected collocation locally rather than a normalized dictionary headword", async () => {
    Object.defineProperty(require("react-native").AppState, "currentState", {
      configurable: true,
      writable: true,
      value: "active",
    });
    mockNanoSpeech.play.mockClear();
    const view = render(
      <DictionaryModal
        {...contextualModalProps}
        selectedWord="take care"
        inspectorData={{ word: "care", found: false }}
      />,
    );
    fireEvent.press(
      view.getByRole("button", { name: "Play pronunciation for take care" }),
    );
    await waitFor(() =>
      expect(mockNanoSpeech.play).toHaveBeenCalledWith(
        "take care",
        "eleanor",
        expect.any(Function),
      ),
    );
    expect(speechSynthesisApi.synthesize).not.toHaveBeenCalled();
    view.unmount();
  });

  it("reports pronunciation before starting audio", () => {
    const onPlayAudio = jest.fn();
    const onPronunciationRequested = jest.fn();
    const view = render(
      <DictionaryModalHeader
        selectedWord="tenacious"
        isPlaying={false}
        onPlayAudio={onPlayAudio}
        onPronunciationRequested={onPronunciationRequested}
      />,
    );

    expect(view.queryByRole("button", { name: "Close dictionary" })).toBeNull();
    fireEvent.press(
      view.getByRole("button", { name: "Play pronunciation for tenacious" }),
    );

    expect(onPronunciationRequested).toHaveBeenCalledTimes(1);
    expect(onPlayAudio).toHaveBeenCalledWith("tenacious");
  });

  it("remeasures wrapped phrase titles inside a shrinkable container", () => {
    const view = render(
      <DictionaryModalHeader
        selectedWord="tinkering away"
        isPlaying={false}
        onPlayAudio={jest.fn()}
      />,
    );

    expect(
      StyleSheet.flatten(
        screen.getByTestId("dictionary-modal-title-container").props.style,
      ),
    ).toMatchObject({
      flexShrink: 1,
      minWidth: 0,
    });

    const title = screen.getByTestId("dictionary-modal-title");
    expect(title.props).toMatchObject({
      children: "tinkering away",
      numberOfLines: 2,
    });
    expect(StyleSheet.flatten(title.props.style)?.flexShrink).not.toBe(1);

    for (const action of view.UNSAFE_getAllByType(TouchableOpacity)) {
      expect(StyleSheet.flatten(action.props.style)).toMatchObject({
        flexShrink: 0,
      });
    }
  });
});

describe("DictionaryModal review actions", () => {
  it("adds and marks the selected phrase from a single header control", async () => {
    const onMarkAsKnown = jest.fn().mockResolvedValue(true);
    const onAddToReview = jest.fn().mockResolvedValue(true);
    const onClose = jest.fn();
    render(
      <DictionaryModal
        {...contextualModalProps}
        onClose={onClose}
        selectedWord="take care"
        inspectorData={{ word: "care", found: false }}
        onMarkAsKnown={onMarkAsKnown}
        onAddToReview={onAddToReview}
      />,
    );

    const header = within(screen.getByTestId("dictionary-modal-drag-area"));
    expect(screen.queryByRole("button", { name: "Mark Known" })).toBeNull();
    fireEvent.press(header.getByRole("button", { name: "Add to Review" }));
    expect(onAddToReview).toHaveBeenCalledWith("take care");
    expect(onMarkAsKnown).not.toHaveBeenCalled();

    fireEvent.press(await header.findByRole("button", { name: "Mark Known" }));
    expect(onMarkAsKnown).toHaveBeenCalledWith("take care");
    expect(
      await header.findByRole("button", { name: "Add to Review" }),
    ).toBeOnTheScreen();
    expect(screen.queryByRole("button", { name: "Mark Known" })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("offers only Mark Known for a Review lookup, even without a highlight", async () => {
    const onMarkAsKnown = jest.fn().mockResolvedValue(true);
    const onAddToReview = jest.fn();
    render(
      <DictionaryModal
        {...contextualModalProps}
        showVocabularyActions="mark-known"
        onMarkAsKnown={onMarkAsKnown}
        onAddToReview={onAddToReview}
      />,
    );
    await setupUser().press(screen.getByRole("button", { name: "Mark Known" }));
    expect(onMarkAsKnown).toHaveBeenCalledWith("tenacious");
    expect(onAddToReview).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Add to Review" })).toBeNull();
  });

  it("hides the review control when mutation actions are unavailable", () => {
    const view = render(<DictionaryModal {...contextualModalProps} />);
    expect(screen.queryByRole("button", { name: "Add to Review" })).toBeNull();

    view.rerender(
      <DictionaryModal
        {...contextualModalProps}
        onAddToReview={jest.fn()}
        showVocabularyActions={false}
      />,
    );
    expect(screen.queryByRole("button", { name: "Add to Review" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mark Known" })).toBeNull();
  });
});

describe("DictionaryBodySection fallback states", () => {
  it("does not show a redundant definition miss and selects History when it is the only tab", () => {
    jest.mocked(vocabularyApi.getContexts).mockResolvedValue([]);
    jest.mocked(vocabularyApi.getUsages).mockResolvedValue([]);
    render(<DictionaryModal {...contextualModalProps} />);
    expect(
      screen.getByRole("tab", { name: /history/i, selected: true }),
    ).toBeOnTheScreen();
    expect(screen.queryByText("Word not found")).toBeNull();
  });

  it("shows a brief iconless notice and keeps an accessible retry for a read failure", () => {
    const retry = jest.fn();
    render(
      <DictionaryModal
        {...contextualModalProps}
        inspectorData={{ found: false, dictionaryState: "unavailable" }}
        onRetryDictionary={retry}
      />,
    );
    const notice = screen.getByTestId("native-notice");
    expect(
      within(notice).getByText("Couldn't load definitions."),
    ).toBeOnTheScreen();
    fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("shows the shared unavailable message when the dictionary is not configured", () => {
    render(
      <DictionaryBodySection
        dictionaryState="unconfigured"
        effectiveTab="source:dictionary"
        selectedWord="clarity"
        dictionaryTabs={[]}
        history={[]}
        groupedUsages={[]}
        isHistoryLoading={false}
        isUsagesLoading={false}
        isInspecting={false}
      />,
    );

    expect(screen.getByText("No dictionary is available")).toBeOnTheScreen();
    expect(screen.queryByText("Word not found")).toBeNull();
  });

  it("does not show direct phrase misses before fallback content settles", () => {
    render(
      <DictionaryBodySection
        effectiveTab="LDOCE"
        selectedWord="proved to be"
        dictionaryTabs={[]}
        history={[]}
        groupedUsages={[]}
        isHistoryLoading={false}
        isUsagesLoading={false}
        isInspecting={false}
      />,
    );

    expect(screen.queryByText("Word not found")).toBeNull();
    expect(screen.queryByText("Failed to load definition")).toBeNull();
  });
});

describe("Dictionary history presentation", () => {
  it("uses the extension puzzle icon for browser-extension history", () => {
    expect(getSourceIcon("browser_extension")).toBe(Puzzle);
  });

  it("shows both the book and chapter for reading lookup history", () => {
    render(
      <DictionaryBodySection
        effectiveTab="HISTORY"
        selectedWord="perennial"
        dictionaryTabs={[]}
        history={[
          {
            id: 2,
            source_type: "epub",
            source_id: "epub:book-a@u2:3",
            source_title: "A Test Book",
            chapter_title: "Chapter 2",
            context_sentence: "These perennial plants return every spring.",
            created_at: "2026-08-20T12:30:51.255Z",
          },
        ]}
        groupedUsages={[]}
        isHistoryLoading={false}
        isUsagesLoading={false}
        isInspecting={false}
      />,
    );

    expect(screen.getByText("A Test Book")).toBeOnTheScreen();
    expect(screen.getByText("Chapter 2")).toBeOnTheScreen();
    expect(screen.queryByText(/lookup history/i)).toBeNull();
    expect(screen.queryByText(/1 encounter/i)).toBeNull();
  });

  it("renders a normalized collocation as Markdown strong emphasis", () => {
    const { UNSAFE_getByType } = render(
      <DictionaryBodySection
        effectiveTab="HISTORY"
        selectedWord="take care"
        dictionaryTabs={[]}
        history={[
          {
            id: 1,
            source_type: "browser_extension",
            source_id: "https://example.com/article",
            source_title: "Example article",
            context_sentence: "Please take\u00a0care when crossing the road.",
            created_at: "2026-08-20T10:00:00.000Z",
          },
        ]}
        groupedUsages={[]}
        isHistoryLoading={false}
        isUsagesLoading={false}
        isInspecting={false}
      />,
    );

    expect(UNSAFE_getByType(SimpleMarkdown).props.children).toBe(
      "Please **take\u00a0care** when crossing the road.",
    );
  });
});

describe("DictionaryExplanationSection layout", () => {
  it("renders context markdown with compact mobile line height", () => {
    const { UNSAFE_getAllByType, UNSAFE_getByType } = render(
      <DictionaryExplanationSection
        contextExplanation={"A short **context** note."}
        isExplaining={false}
        selectedWord="context"
        explainStyle="default"
        onExplainStyle={jest.fn()}
        onScrollToTop={jest.fn()}
      />,
    );

    const markdownLine = UNSAFE_getAllByType(Text).find((node) => {
      const style = StyleSheet.flatten(node.props.style);
      return style?.lineHeight === 22 && style?.fontSize === 16;
    });

    expect(markdownLine).toBeTruthy();
    expect(UNSAFE_getByType(StreamingSimpleMarkdown).props).toMatchObject({
      isStreaming: false,
      revealKey: "context:default",
    });
  });

  it("subscribes the explanation leaf directly to live mobile chunks", () => {
    const explanationStore = createMobileExplanationStore();
    explanationStore.reset("previous-response");
    explanationStore.append("Unrelated old content");
    const view = render(
      <DictionaryExplanationSection
        contextExplanation=""
        explanationResponseId="current-response"
        explanationStore={explanationStore}
        isExplaining
        selectedWord="context"
        explainStyle="default"
        onExplainStyle={jest.fn()}
        onScrollToTop={jest.fn()}
      />,
    );

    expect(screen.getByText("Analyzing…")).toBeTruthy();

    expect(screen.queryByText("Unrelated old content")).toBeNull();
    act(() => {
      explanationStore.reset("current-response");
      explanationStore.append("Live words ");
    });

    expect(screen.queryByText("Analyzing…")).toBeNull();
    expect(view.UNSAFE_getByType(StreamingSimpleMarkdown).props.children).toBe(
      "Live words ",
    );
  });

  it("uses the web-aligned neutral explanation surface", () => {
    render(
      <DictionaryExplanationSection
        contextExplanation={"A short context note."}
        isExplaining={false}
        selectedWord="context"
        explainStyle="default"
        onExplainStyle={jest.fn()}
        onScrollToTop={jest.fn()}
      />,
    );

    const sectionStyle = StyleSheet.flatten(
      screen.getByTestId("dictionary-explanation-section").props.style,
    );

    expect(sectionStyle).toMatchObject({
      backgroundColor: colorTokensByTheme.light.surface.card,
      borderColor: colorTokensByTheme.light.border.default,
    });
  });

  it("shows the explanation without a redundant context heading", () => {
    render(
      <DictionaryExplanationSection
        contextExplanation={"A short context note."}
        isExplaining={false}
        selectedWord="context"
        explainStyle="default"
        onExplainStyle={jest.fn()}
        onScrollToTop={jest.fn()}
      />,
    );

    expect(screen.getByLabelText("A short context note.")).toBeTruthy();
    expect(screen.queryByText("In This Context")).toBeNull();
    expect(screen.queryByText("Phrase Explanation")).toBeNull();
  });

  it("uses web-aligned progressive explanation labels", () => {
    render(
      <DictionaryExplanationSection
        contextExplanation={"A short context note."}
        isExplaining={false}
        selectedWord="context"
        explainStyle="default"
        onExplainStyle={jest.fn()}
        onScrollToTop={jest.fn()}
      />,
    );

    expect(screen.getByText("Simplify")).toBeTruthy();
    expect(screen.getByText("Deep dive")).toBeTruthy();
    expect(screen.queryByText("Chinese Deep")).toBeNull();
  });
});

describe("DictionaryTabBar layout", () => {
  it("hides empty usages while keeping dictionary sources and history visible", () => {
    const view = render(
      <DictionaryTabBar
        selectedWord="history"
        dictionaryTabs={[
          { key: "source:free_ecdict", label: "free_ecdict", entries: [{}] },
          {
            key: "source:free_wiktextract_en",
            label: "free_wiktextract_en",
            entries: [{}],
          },
          { key: "source:local_ldoce", label: "local_ldoce", entries: [{}] },
          {
            key: "source:local_collins",
            label: "local_collins",
            entries: [{}],
          },
        ]}
        effectiveTab="source:free_ecdict"
        usagesCount={0}
        historyCount={0}
        onTabChange={jest.fn()}
      />,
    );

    expect(
      StyleSheet.flatten(view.UNSAFE_getByType(ScrollView).props.style),
    ).toMatchObject({
      borderEndWidth: StyleSheet.hairlineWidth,
      borderEndColor: colorTokensByTheme.light.border.subtle,
    });
    expect(screen.getAllByText("free_ecdict").length).toBeGreaterThan(0);
    expect(screen.getByText("local_collins")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /usages/i })).toBeNull();
    expect(screen.getByText("History (0)")).toBeTruthy();
  });

  it.each([0, 2])(
    "shares the tab bar evenly with one dictionary and %i usages",
    (usagesCount) => {
      const { UNSAFE_queryAllByType, UNSAFE_getAllByType } = render(
        <DictionaryTabBar
          selectedWord="tenacious"
          dictionaryTabs={[
            {
              key: "source:free_ecdict",
              label: "Free ECDICT",
              entries: [{}],
            },
          ]}
          effectiveTab="source:free_ecdict"
          usagesCount={usagesCount}
          historyCount={1}
          onTabChange={jest.fn()}
        />,
      );

      expect(UNSAFE_queryAllByType(ScrollView)).toHaveLength(0);

      const tabs = UNSAFE_getAllByType(TouchableOpacity);
      expect(tabs).toHaveLength(usagesCount > 0 ? 3 : 2);
      expect(StyleSheet.flatten(tabs[0].props.style)).toMatchObject({
        borderEndWidth: StyleSheet.hairlineWidth,
      });
      tabs.forEach((tab) => {
        expect(StyleSheet.flatten(tab.props.style)).toMatchObject({
          flex: 1,
          minWidth: 0,
        });
      });
    },
  );

  it("marks the only History tab with an underline without a fill", () => {
    const { UNSAFE_queryAllByType, UNSAFE_getAllByType } = render(
      <DictionaryTabBar
        selectedWord="dysmorphia"
        dictionaryTabs={[]}
        effectiveTab="HISTORY"
        usagesCount={0}
        historyCount={0}
        onTabChange={jest.fn()}
      />,
    );

    expect(UNSAFE_queryAllByType(ScrollView)).toHaveLength(0);

    expect(UNSAFE_getAllByType(TouchableOpacity)).toHaveLength(1);
    expect(screen.queryByRole("tab", { name: /usages/i })).toBeNull();
    const history = screen.getByRole("tab", {
      name: "History (0)",
      selected: true,
    });
    const style = StyleSheet.flatten(history.props.style);
    expect(style).toMatchObject({ flex: 1, minWidth: 0, borderBottomWidth: 2 });
    expect(style.backgroundColor).toBeUndefined();
    expect(style.borderEndWidth).toBeUndefined();
  });

  it("repeats the first dictionary after the last source for circular switching", () => {
    const dictionaryTabs = [
      { key: "source:first", label: "First", entries: [{}] },
      { key: "source:second", label: "Second", entries: [{}] },
      { key: "source:third", label: "Third", entries: [{}] },
      { key: "source:fourth", label: "Fourth", entries: [{}] },
    ];

    expect(
      getLoopedDictionaryTabs(dictionaryTabs).map((tab) => tab.label),
    ).toEqual(["First", "Second", "Third", "Fourth", "First"]);
  });

  it("reveals variable-width selected sources after native layout, without resetting manual scrolling", () => {
    const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo");
    const dictionaryTabs = [
      { key: "first", label: "First", entries: [{}] },
      { key: "second", label: "A longer dictionary title", entries: [{}] },
      { key: "third", label: "Third", entries: [{}] },
      { key: "fourth", label: "Selected dictionary", entries: [{}] },
    ];
    const props = {
      selectedWord: "apple",
      dictionaryTabs,
      effectiveTab: "fourth",
      usagesCount: 0,
      historyCount: 0,
      onTabChange: jest.fn(),
    };
    const layout = (x: number, width: number) => ({
      nativeEvent: { layout: { x, y: 0, width, height: 40 } },
    });
    try {
      const view = render(<DictionaryTabBar {...props} />);
      const sources = view.UNSAFE_getByType(ScrollView);
      expect(scrollTo).not.toHaveBeenCalledWith(
        expect.objectContaining({ x: expect.any(Number) }),
      );
      scrollTo.mockClear();
      fireEvent(
        screen.getByRole("tab", { name: "Selected dictionary" }),
        "layout",
        layout(444, 160),
      );
      fireEvent(sources, "layout", layout(0, 180));
      expect(scrollTo).not.toHaveBeenCalled();
      // Native content sizing can arrive after the selected tab's own layout.
      fireEvent(sources, "contentSizeChange", 500, 40);
      expect(scrollTo).toHaveBeenLastCalledWith({ x: 320, animated: true });
      fireEvent(sources, "contentSizeChange", 800, 40);
      expect(scrollTo).toHaveBeenLastCalledWith({ x: 444, animated: true });

      scrollTo.mockClear();
      // Progressive result updates and duplicate native size events must not
      // pull the source strip back after the user scrolls it themselves.
      view.rerender(
        <DictionaryTabBar {...props} dictionaryTabs={[...dictionaryTabs]} />,
      );
      fireEvent(sources, "contentSizeChange", 800, 40);
      expect(scrollTo).not.toHaveBeenCalled();

      const first = screen.getByRole("tab", { name: "First" });
      fireEvent(first, "layout", layout(0, 112));
      view.rerender(<DictionaryTabBar {...props} effectiveTab="first" />);
      expect(scrollTo).toHaveBeenLastCalledWith({ x: 0, animated: true });
      scrollTo.mockClear();
      const loop = view
        .UNSAFE_getAllByType(TouchableOpacity)
        .find(
          (tab) =>
            tab.props.importantForAccessibility === "no-hide-descendants",
        )!;
      fireEvent(loop, "layout", layout(640, 112));
      fireEvent(sources, "contentSizeChange", 800, 40);
      expect(scrollTo).not.toHaveBeenCalled();

      view.rerender(<DictionaryTabBar {...props} effectiveTab="second" />);
      expect(scrollTo).not.toHaveBeenCalled();
      fireEvent(
        screen.getByRole("tab", { name: "A longer dictionary title" }),
        "layout",
        layout(120, 160),
      );
      expect(scrollTo).toHaveBeenLastCalledWith({ x: 120, animated: true });
    } finally {
      scrollTo.mockRestore();
    }
  });
});

describe("DictionaryModal contextual conversation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(vocabularyApi.getContexts).mockResolvedValue([]);
    jest.mocked(vocabularyApi.getUsages).mockResolvedValue([]);
  });

  it("renders completed follow-up answers with the original explanation's text color", () => {
    render(
      <DictionaryModal
        {...contextualModalProps}
        contextualLookupSessionKey="session-1"
        conversation={makeConversation({
          messages: [
            {
              id: "user-1",
              role: "user",
              content: "What does it mean?",
              status: "complete",
            },
            {
              id: "assistant-1",
              role: "assistant",
              content: "It means persistence.",
              status: "complete",
            },
          ],
        })}
      />,
    );

    const initialText = screen.getByLabelText(
      "Original contextual explanation.",
    );
    const answerText = screen.getByLabelText("It means persistence.");
    expect(StyleSheet.flatten(answerText.props.style).color).toBe(
      StyleSheet.flatten(initialText.props.style).color,
    );
    expect(StyleSheet.flatten(answerText.props.style).color).toBe(
      colorTokensByTheme.light.text.primary,
    );
  });

  it("renders keyboard avoidance, persistent taps, accessible input, and send", () => {
    const conversation = makeConversation();
    const { UNSAFE_getByType } = render(
      <DictionaryModal
        {...contextualModalProps}
        contextualLookupSessionKey="session-1"
        conversation={conversation}
      />,
    );

    // iOS applies native insets to the sheet; only Android wraps it with padding.
    expect(
      screen.getByTestId("dictionary-modal-keyboard-avoiding").props.behavior,
    ).toBeUndefined();
    expect(UNSAFE_getByType(ScrollView).props.keyboardShouldPersistTaps).toBe(
      "handled",
    );
    const input = screen.getByLabelText("Ask a follow-up question");
    const send = screen.getByLabelText("Send follow-up question");
    expect(input.props.placeholder).toBe("Ask about this word or phrase…");
    expect(StyleSheet.flatten(input.props.style)).toEqual(
      expect.objectContaining({
        minHeight: 24,
        paddingVertical: 2,
        fontSize: 16,
        lineHeight: 22,
        alignSelf: "center",
        textAlignVertical: "center",
      }),
    );
    expect(StyleSheet.flatten(send.props.style)).toEqual(
      expect.objectContaining({ width: 34, height: 34 }),
    );
    expect(screen.queryByText("10 questions remaining")).toBeNull();
    expect(send.props.accessibilityRole).toBe("button");

    fireEvent.changeText(input, "What tone is this?");
    fireEvent.press(send);
    expect(conversation.actions.submit).toHaveBeenCalledWith(
      "What tone is this?",
    );
  });

  it("dismisses the keyboard after sending a valid follow-up", () => {
    const dismissSpy = jest
      .spyOn(Keyboard, "dismiss")
      .mockImplementation(() => undefined);

    try {
      const conversation = makeConversation();
      render(
        <DictionaryModal
          {...contextualModalProps}
          contextualLookupSessionKey="session-1"
          conversation={conversation}
        />,
      );

      fireEvent.changeText(
        screen.getByLabelText("Ask a follow-up question"),
        "What tone is this?",
      );
      fireEvent.press(screen.getByLabelText("Send follow-up question"));

      expect(conversation.actions.submit).toHaveBeenCalledWith(
        "What tone is this?",
      );
      expect(dismissSpy).toHaveBeenCalledTimes(1);
    } finally {
      dismissSpy.mockRestore();
    }
  });

  it("drops Android keyboard padding after Back dismisses the IME", () => {
    const originalPlatform = Platform.OS;
    const keyboardListeners = new Map<string, (event: unknown) => void>();
    Object.defineProperty(Platform, "OS", {
      configurable: true,
      value: "android",
    });
    const addListenerSpy = jest
      .spyOn(Keyboard, "addListener")
      .mockImplementation((eventName, listener) => {
        keyboardListeners.set(eventName, listener as (event: unknown) => void);
        return {
          remove: jest.fn(),
        } as unknown as ReturnType<typeof Keyboard.addListener>;
      });

    try {
      const { UNSAFE_getByType, unmount } = render(
        <DictionaryModal
          {...contextualModalProps}
          contextualLookupSessionKey="session-1"
          conversation={makeConversation()}
        />,
      );

      expect(UNSAFE_getByType(KeyboardAvoidingView).props.enabled).toBe(false);

      act(() => {
        keyboardListeners.get("keyboardDidShow")?.({
          endCoordinates: { screenY: 519, height: 269 },
        });
      });
      expect(UNSAFE_getByType(KeyboardAvoidingView).props.enabled).toBe(true);

      act(() => {
        keyboardListeners.get("keyboardDidHide")?.({
          endCoordinates: { screenY: 751.33, height: 0 },
        });
      });
      expect(UNSAFE_getByType(KeyboardAvoidingView).props.enabled).toBe(false);
      unmount();
    } finally {
      addListenerSpy.mockRestore();
      Object.defineProperty(Platform, "OS", {
        configurable: true,
        value: originalPlatform,
      });
    }
  });

  it("scrolls each typed follow-up to the newest user turn", () => {
    jest.useFakeTimers();
    let scrollToSpy: jest.SpyInstance | undefined;

    try {
      const { UNSAFE_getByType, rerender } = render(
        <DictionaryModal
          {...contextualModalProps}
          contextualLookupSessionKey="session-1"
          conversation={makeConversation()}
        />,
      );
      const scrollView = UNSAFE_getByType(ScrollView).instance as ScrollView;
      scrollToSpy = jest.spyOn(scrollView, "scrollTo");
      fireEvent(
        screen.getByTestId("dictionary-conversation-scroll-anchor"),
        "layout",
        {
          nativeEvent: {
            layout: { x: 0, y: 420, width: 360, height: 0 },
          },
        },
      );

      rerender(
        <DictionaryModal
          {...contextualModalProps}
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
      fireEvent(screen.getByLabelText("Follow-up conversation"), "layout", {
        nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 120 } },
      });
      fireEvent(screen.getByTestId("dictionary-latest-user-turn"), "layout", {
        nativeEvent: { layout: { x: 0, y: 40, width: 320, height: 30 } },
      });
      act(() => jest.advanceTimersByTime(0));
      expect(scrollToSpy).toHaveBeenLastCalledWith({ y: 460, animated: true });

      scrollToSpy.mockClear();
      rerender(
        <DictionaryModal
          {...contextualModalProps}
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
      fireEvent(screen.getByLabelText("Follow-up conversation"), "layout", {
        nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 260 } },
      });
      fireEvent(screen.getByTestId("dictionary-latest-user-turn"), "layout", {
        nativeEvent: { layout: { x: 0, y: 180, width: 320, height: 30 } },
      });
      act(() => jest.advanceTimersByTime(0));

      expect(scrollToSpy).toHaveBeenLastCalledWith({ y: 600, animated: true });
      expect(scrollToSpy).not.toHaveBeenCalledWith({ y: 420, animated: true });
    } finally {
      scrollToSpy?.mockRestore();
      jest.useRealTimers();
    }
  });

  it("does not show follow-up controls for standalone dictionary lookups", () => {
    render(
      <DictionaryModal {...contextualModalProps} contextExplanation={null} />,
    );

    expect(screen.queryByLabelText("Ask a follow-up question")).toBeNull();
    expect(screen.queryByLabelText("Send follow-up question")).toBeNull();
  });

  it("streams presets in the original explanation without creating turns", () => {
    const conversation = makeConversation({ canSubmit: false });
    render(
      <DictionaryModal
        {...contextualModalProps}
        contextualLookupSessionKey="session-1"
        conversation={conversation}
      />,
    );

    const simplify = screen.getByText("Simplify");
    const deepDive = screen.getByText("Deep dive");
    expect(simplify.parent?.props.disabled).toBeFalsy();
    expect(deepDive.parent?.props.disabled).toBeFalsy();
    fireEvent.press(simplify);
    fireEvent.press(deepDive);

    expect(
      screen.getByLabelText("Original contextual explanation."),
    ).toBeTruthy();
    expect(contextualModalProps.onExplainStyle).toHaveBeenNthCalledWith(
      1,
      "simple",
    );
    expect(contextualModalProps.onExplainStyle).toHaveBeenNthCalledWith(
      2,
      "deep",
    );
    expect(conversation.actions.submit).not.toHaveBeenCalled();
  });

  it("alerts once when the configured limit is reached", () => {
    const conversation = makeConversation({
      status: "streaming",
      canSubmit: false,
      remainingTurns: 1,
      maxTurns: 4,
    });
    const { rerender, unmount } = render(
      <DictionaryConversationSection conversation={conversation} />,
    );

    rerender(
      <DictionaryConversationSection
        conversation={makeConversation({
          status: "limit_reached",
          canSubmit: false,
          remainingTurns: 0,
          maxTurns: 4,
        })}
      />,
    );
    rerender(
      <DictionaryConversationSection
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
      <DictionaryConversationSection
        conversation={makeConversation({
          status: "limit_reached",
          canSubmit: false,
          remainingTurns: 0,
          maxTurns: 4,
        })}
      />,
    );

    expect(showNativeAlert).toHaveBeenCalledTimes(1);
    expect(showNativeAlert).toHaveBeenCalledWith({
      title: { id: "dictionary:conversation.limitTitle" },
      message: {
        id: "dictionary:conversation.limitMessage",
        values: { maxTurns: 4 },
      },
      dedupeKey: "contextual-lookup-limit-reached",
    });
    expect(
      screen.queryByText("This lookup reached the 4-question limit."),
    ).toBeNull();
  });

  it("gives long assistant answers a stable readable width", () => {
    const answer =
      "This longer assistant answer should wrap by words instead of one character per line.";
    const conversation = makeConversation({
      messages: [
        {
          id: "assistant-long",
          role: "assistant",
          content: answer,
          status: "complete",
        },
      ],
    });
    const { UNSAFE_getByType } = render(
      <DictionaryConversationSection conversation={conversation} />,
    );

    const markdown = UNSAFE_getByType(StreamingSimpleMarkdown);
    expect(markdown.props.isStreaming).toBe(false);
    let bubble = markdown.parent;
    while (bubble && !bubble.props.style) {
      bubble = bubble.parent;
    }
    expect(StyleSheet.flatten(bubble?.props.style)).toEqual(
      expect.objectContaining({ width: "90%" }),
    );
  });

  it("announces completion without rendering a visible footer status", () => {
    const announceSpy = jest
      .spyOn(AccessibilityInfo, "announceForAccessibility")
      .mockImplementation(() => {});
    const streamingConversation = makeConversation({
      status: "streaming",
      canSubmit: false,
      messages: [
        {
          id: "assistant-completion",
          role: "assistant",
          content: "A complete answer.",
          status: "streaming",
        },
      ],
    });
    const { rerender } = render(
      <DictionaryConversationSection conversation={streamingConversation} />,
    );

    rerender(
      <DictionaryConversationSection
        conversation={makeConversation({
          status: "idle",
          messages: [
            {
              id: "assistant-completion",
              role: "assistant",
              content: "A complete answer.",
              status: "complete",
            },
          ],
        })}
      />,
    );

    expect(announceSpy).toHaveBeenCalledWith("Follow-up answer complete.");
    expect(screen.queryByText("Follow-up answer complete.")).toBeNull();
    announceSpy.mockRestore();
  });

  it("keeps partial errors and exposes an accessible retry", () => {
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
    render(<DictionaryConversationSection conversation={conversation} />);

    expect(screen.getByLabelText("Only in")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Retry follow-up answer"));
    expect(conversation.actions.retry).toHaveBeenCalledWith("assistant-1");
  });

  it.each(["backdrop", "back", "drag"])(
    "closes through owner cleanup from %s without a header close button",
    (action) => {
      const onClose = jest.fn();
      const { UNSAFE_getByType } = render(
        <DictionaryModal {...contextualModalProps} onClose={onClose} />,
      );
      const dragArea = screen.getByTestId("dictionary-modal-drag-area");
      expect(dragArea).toHaveStyle({ minHeight: 44 });
      expect(
        within(dragArea).getByTestId("dictionary-modal-title"),
      ).toBeTruthy();
      expect(screen.queryByLabelText("Close dictionary")).toBeNull();

      if (action === "backdrop") {
        fireEvent.press(screen.getByTestId("dictionary-modal-backdrop"));
      } else if (action === "back") {
        fireEvent(UNSAFE_getByType(Modal), "requestClose");
      } else {
        act(() => {
          const gesture = dragArea.props.gesture;
          gesture.__handlers.onStart();
          gesture.__handlers.onUpdate({ translationY: 130 });
          gesture.__handlers.onEnd({ translationY: 130, velocityY: 0 });
          gesture.__handlers.onFinalize();
        });
      }
      expect(onClose).toHaveBeenCalledTimes(1);
    },
  );
});

describe("DictionaryModal usages", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(vocabularyApi.getContexts).mockResolvedValue([]);
    jest.mocked(vocabularyApi.getUsages).mockResolvedValue([]);
  });

  it.each([false, true])(
    "keeps History pending through logging, delay and acquisition (saved=%s)",
    async (saved) => {
      jest.useFakeTimers();
      const inspectorData = {
        found: true,
        sources: [
          {
            sourceId: "free_ecdict",
            displayName: "Dictionary",
            found: true,
            entries: [
              {
                headword: "tenacious",
                senses: [{ definition: "Saved meaning" }],
              },
            ],
          },
        ],
      };
      let complete!: (
        items: Awaited<ReturnType<typeof vocabularyApi.getContexts>>,
      ) => void;
      jest.mocked(vocabularyApi.getContexts).mockReturnValueOnce(
        new Promise((resolve) => {
          complete = resolve;
        }),
      );
      try {
        const { rerender } = render(
          <DictionaryModal
            {...contextualModalProps}
            inspectorData={inspectorData}
            isInspecting
          />,
        );
        expect(screen.getByText("Saved meaning")).toBeTruthy();
        fireEvent.press(screen.getByRole("tab", { name: "History (0)" }));
        expect(screen.getByText("Loading lookup history…")).toBeVisible();
        expect(screen.queryByText(/^No history yet\./)).toBeNull();
        await act(async () => {
          jest.advanceTimersByTime(1_000);
        });
        expect(vocabularyApi.getContexts).not.toHaveBeenCalled();
        expect(vocabularyApi.getUsages).not.toHaveBeenCalled();
        expect(screen.getByText("Loading lookup history…")).toBeVisible();
        rerender(
          <DictionaryModal
            {...contextualModalProps}
            inspectorData={inspectorData}
            isInspecting={false}
          />,
        );
        await act(async () => {
          jest.advanceTimersByTime(449);
        });
        expect(vocabularyApi.getContexts).not.toHaveBeenCalled();
        expect(screen.getByText("Loading lookup history…")).toBeVisible();
        expect(screen.queryByText(/^No history yet\./)).toBeNull();
        await act(async () => {
          jest.advanceTimersByTime(1);
        });
        expect(vocabularyApi.getContexts).toHaveBeenCalledTimes(1);
        expect(vocabularyApi.getContexts).toHaveBeenCalledWith("tenacious", {
          learningLanguage: "en",
          limit: 30,
        });
        expect(screen.getByText("Loading lookup history…")).toBeVisible();
        await act(async () =>
          complete(
            saved
              ? [
                  {
                    id: 1,
                    word: "tenacious",
                    learning_language: "en",
                    item_type: "word",
                    canonical_text: "tenacious",
                    context_sentence: "A tenacious learner kept going.",
                    source_type: "epub",
                    source_title: "Saved history",
                    created_at: "2026-09-01T00:00:00Z",
                  },
                ]
              : [],
          ),
        );
        expect(screen.queryByText("Loading lookup history…")).toBeNull();
        if (saved) {
          expect(screen.getByText("Saved history")).toBeVisible();
          expect(screen.queryByText(/^No history yet\./)).toBeNull();
        } else {
          expect(screen.getByText(/^No history yet\./)).toBeVisible();
        }
        expect(vocabularyApi.getUsages).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole("tab", { name: /usages/i })).toBeNull();
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it("discovers usages in the background with current-book scope and shows the tab only when populated", async () => {
    jest.mocked(vocabularyApi.getUsages).mockResolvedValueOnce([
      {
        id: 1,
        word: "tenacious",
        learning_language: "en",
        item_type: "word",
        canonical_text: "tenacious",
        created_at: "2026-07-14T12:00:00Z",
        source_type: "epub",
        source_title: "Usage book",
        context_sentence: "A tenacious learner kept going.",
      },
    ]);
    render(
      <DictionaryModal
        visible={true}
        onClose={jest.fn()}
        inspectorData={{
          found: true,
          sources: [
            {
              sourceId: "free_ecdict",
              displayName: "Free ECDICT",
              found: true,
              entries: [{ headword: "tenacious" }],
            },
            {
              sourceId: "local_collins",
              displayName: "Collins",
              found: true,
              entries: [{ headword: "tenacious" }],
            },
          ],
        }}
        contextExplanation={null}
        isInspecting={false}
        isExplaining={false}
        selectedWord="tenacious"
        explainStyle="default"
        onExplainStyle={jest.fn()}
        onMarkAsKnown={jest.fn()}
        currentSentenceContext="She remained tenacious during practice."
        lookupSourceMeta={{
          sourceType: "epub",
          sourceId: "epub:book-a@u2:3",
        }}
      />,
    );

    expect(screen.queryByRole("tab", { name: /usages/i })).toBeNull();
    const usagesTab = await screen.findByRole("tab", { name: "Usages (1)" });
    expect(vocabularyApi.getUsages).toHaveBeenCalledWith("tenacious", {
      learningLanguage: "en",
      limit: 10,
      excludeSentence: "She remained tenacious during practice.",
      sourceType: "epub",
      sourceId: "epub:book-a@u2:3",
      scope: "current_book",
    });
    fireEvent.press(usagesTab);
    expect(screen.getByText("Usage book")).toBeVisible();
  });

  it("reports activity for interactions inside the dictionary modal", () => {
    const onUserActivity = jest.fn();
    render(
      <DictionaryModal
        visible={true}
        onClose={jest.fn()}
        inspectorData={{
          found: true,
          sources: [
            {
              sourceId: "free_ecdict",
              displayName: "Free ECDICT",
              found: true,
              entries: [{ headword: "tenacious" }],
            },
            {
              sourceId: "local_collins",
              displayName: "Collins",
              found: true,
              entries: [{ headword: "tenacious" }],
            },
          ],
        }}
        contextExplanation={null}
        isInspecting={false}
        isExplaining={false}
        selectedWord="tenacious"
        explainStyle="default"
        onExplainStyle={jest.fn()}
        onMarkAsKnown={jest.fn()}
        onUserActivity={onUserActivity}
        currentSentenceContext="She remained tenacious during practice."
      />,
    );

    fireEvent.press(screen.getByText("Collins"));
    fireEvent.scroll(screen.getByTestId("dictionary-modal-scroll"));

    expect(onUserActivity).toHaveBeenCalledTimes(2);
  });
});
