import React from "react";
import { View } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { vocabularyApi } from "@lumoralingo/api";
import { DictionaryModal } from "./DictionaryModal";
import type {
  LocalDictionaryRequest,
  LocalDictionaryResponse,
} from "@lumoralingo/shared/local-dictionaries";
import { presentationAssetBase } from "@lumoralingo/shared/local-dictionaries/presentation";
const mockRequest = jest.fn(
  async (r: LocalDictionaryRequest): Promise<LocalDictionaryResponse> => {
    if (r.operation === "presentation-begin")
      return {
        status: "ok",
        data: {
          presentationId: r.installationId,
          capability: "x".repeat(43),
          assetBase: presentationAssetBase(
            "android",
            r.installationId,
            "x".repeat(43),
          ),
        },
      };
    if (r.operation === "document")
      return {
        status: "ok",
        data: {
          installationId: r.installationId,
          revision: r.revision,
          documentId: r.documentId,
          headword: "US",
          text: '<p>US</p><a href="entry://A">A</a><script>fetch("https://bad")</script>',
          stylesheets: [],
        },
      };
    if (r.operation === "presentation-publish")
      return {
        status: "ok",
        data: {
          url:
            presentationAssetBase(
              "android",
              r.presentationId,
              r.capability,
            ).slice(0, -6) + "document",
        },
      };
    if (r.operation === "presentation-theme")
      return {
        status: "ok",
        data: { css: "body{color:red}", preserveColors: false },
      };
    if (r.operation === "presentation-action")
      return {
        status: "ok",
        data: { link: { id: r.linkId, kind: "entry", word: "A" } },
      };
    return { status: "ok", data: null };
  },
);
jest.mock("../../modules/local-dictionaries", () => ({
  localDictionaryPort: {
    available: true,
    request: (r: LocalDictionaryRequest) => mockRequest(r),
    subscribe: () => () => undefined,
  },
  isLocalDictionaryAvailable: () => true,
}));
const MockNativeView = (
  props: React.ComponentProps<typeof View> & { presentation: string },
) => <View {...props} testID="linked-native-view" />;
jest.mock("../../modules/local-dictionaries/src/LocalDictionaryView", () => ({
  getLocalDictionaryView: () => MockNativeView,
}));
jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 24, left: 0 }),
}));
const mockAdmission = { scope: "account-a", epoch: 0 };
jest.mock("../lib/mobileClientCache", () => ({
  getMobileClientCache: () => ({
    getAdmission: () => mockAdmission,
    subscribe: () => () => undefined,
  }),
}));
jest.mock("lucide-react-native", () =>
  Object.fromEntries(
    [
      "BookOpen",
      "Bookmark",
      "Calendar",
      "ChevronDown",
      "ChevronRight",
      "FileText",
      "Image",
      "Languages",
      "Loader2",
      "Mic",
      "Puzzle",
      "Volume2",
      "X",
    ].map((name) => [name, () => null]),
  ),
);
jest.mock("@lumoralingo/api", () => ({
  vocabularyApi: {
    getContexts: jest.fn().mockResolvedValue([]),
    getUsages: jest.fn().mockResolvedValue([]),
  },
}));
const source = (id: string) => ({
  sourceId: `device:${id}`,
  displayName: id,
  source: { origin: "device" as const, installationId: id },
  revision: "r1",
  found: true,
  entries: [],
  status: "found" as const,
  body: {
    kind: "html" as const,
    documents: [{ documentId: id + "doc", headword: "US" }],
    total: 1,
  },
});
const props = {
  visible: true,
  onClose: jest.fn(),
  inspectorData: {
    word: "US",
    found: true,
    lookupPolicy: "local-only",
    sources: [source("one"), source("two")],
  },
  contextExplanation: null,
  isInspecting: false,
  isExplaining: false,
  selectedWord: "us",
  explainStyle: "default",
  generatedImage: null,
  isGeneratingImage: false,
  imagePrompt: null,
  onExplainStyle: jest.fn(),
  onGenerateImage: jest.fn(),
  onMarkAsKnown: jest.fn(),
  onPlayAudio: jest.fn(),
  onLookupTerm: jest.fn(),
  currentSentenceContext: "US and us.",
};
beforeEach(() => jest.clearAllMocks());
it("mounts only the active native dictionary view outside the modal ScrollView and retires it on hide", async () => {
  const { rerender } = render(<DictionaryModal {...props} />);
  await screen.findByTestId("linked-native-view");
  expect(screen.queryByTestId("dictionary-modal-scroll")).toBeNull();
  expect(screen.queryAllByTestId("linked-native-view")).toHaveLength(1);
  expect(screen.getByTestId("dictionary-modal-title")).toHaveTextContent("US");
  expect(screen.queryByLabelText("Play pronunciation for US")).toBeNull();
  fireEvent.press(screen.getByRole("tab", { name: "two" }));
  await waitFor(() =>
    expect(
      JSON.parse(screen.getByTestId("linked-native-view").props.presentation)
        .presentationId,
    ).toBe("two"),
  );
  expect(
    screen.queryAllByTestId("linked-native-view", {
      includeHiddenElements: true,
    }),
  ).toHaveLength(1);
  expect(mockRequest).toHaveBeenCalledWith(
    expect.objectContaining({
      operation: "presentation-close",
      presentationId: "one",
    }),
  );
  rerender(<DictionaryModal {...props} visible={false} />);
  await waitFor(() =>
    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "presentation-close",
        presentationId: "two",
      }),
    ),
  );
  expect(
    screen.queryAllByTestId("linked-native-view", {
      includeHiddenElements: true,
    }),
  ).toHaveLength(0);
});
it("keeps exact-case local entry navigation and reading provenance without popup history/usages or cloud audio", async () => {
  render(<DictionaryModal {...props} />);
  const native = await screen.findByTestId("linked-native-view");
  fireEvent(native, "dictionaryEvent", {
    nativeEvent: {
      message: JSON.stringify({
        type: "action",
        presentationId: "one",
        capability: "wrong",
        value: "l0",
      }),
    },
  });
  expect(
    mockRequest.mock.calls.filter(
      ([r]) => r.operation === "presentation-action",
    ),
  ).toHaveLength(0);
  await act(async () => {
    fireEvent(native, "dictionaryEvent", {
      nativeEvent: {
        message: JSON.stringify({
          type: "action",
          presentationId: "one",
          capability: "x".repeat(43),
          value: "l0",
        }),
      },
    });
  });
  await waitFor(() =>
    expect(props.onLookupTerm).toHaveBeenCalledWith("A", {
      sourceTerm: "US",
      relation: "dictionary-entry",
      dictionarySourceId: "device:one",
    }),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 500));
  });
  expect(vocabularyApi.getContexts).not.toHaveBeenCalled();
  expect(vocabularyApi.getUsages).not.toHaveBeenCalled();
  expect(props.onPlayAudio).not.toHaveBeenCalled();
  const publication = mockRequest.mock.calls
    .map(([r]) => r)
    .find((r) => r.operation === "presentation-publish");
  expect(
    publication?.operation === "presentation-publish" &&
      publication.prepared.html,
  ).not.toContain("script");
});
