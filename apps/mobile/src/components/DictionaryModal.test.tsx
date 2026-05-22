import React from "react";
import { TouchableOpacity } from "react-native";
import { act, create } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { vocabularyApi } from "@lumoralingo/api";

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Modal: "Modal",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: {
    absoluteFillObject: {},
    create: (styles: unknown) => styles,
  },
  Text: "Text",
  TouchableOpacity: "TouchableOpacity",
  View: "View",
}));

vi.mock("lucide-react-native", () => ({
  BookOpen: "BookOpen",
  Bookmark: "Bookmark",
  Brain: "Brain",
  Calendar: "Calendar",
  Loader2: "Loader2",
  Mic: "Mic",
  Sparkles: "Sparkles",
  Volume2: "Volume2",
  X: "X",
}));

vi.mock("@lumoralingo/api", () => ({
  vocabularyApi: {
    getContexts: vi.fn(),
    getUsages: vi.fn(),
  },
}));

import {
  DictionaryModal,
  DictionaryActionFooter,
  DictionaryBodySection,
  DictionaryExplanationSection,
  DictionaryModalHeader,
  DictionaryTabBar,
} from "./DictionaryModal";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const expectMemoComponent = (component: unknown) => {
  expect((component as { $$typeof?: symbol }).$$typeof).toBe(
    Symbol.for("react.memo"),
  );
};

const getRenderedText = (value: unknown): string => {
  if (Array.isArray(value)) {
    return value.map(getRenderedText).join("");
  }
  if (typeof value === "string" || typeof value === "number") {
    return String(value);
  }
  return "";
};

afterEach(() => {
  vi.useRealTimers();
});

describe("DictionaryModal memo sections", () => {
  it("keeps heavy modal sections memoized", () => {
    expectMemoComponent(DictionaryModalHeader);
    expectMemoComponent(DictionaryExplanationSection);
    expectMemoComponent(DictionaryTabBar);
    expectMemoComponent(DictionaryBodySection);
    expectMemoComponent(DictionaryActionFooter);
  });
});

describe("DictionaryBodySection fallback states", () => {
  it("does not show direct phrase misses before fallback content settles", async () => {
    let renderer: ReturnType<typeof create> | null = null;

    await act(async () => {
      renderer = create(
        <DictionaryBodySection
          hasInspectorData={true}
          inspectorFound={false}
          ldoceFound={false}
          collinsFound={false}
          effectiveTab="LDOCE"
          selectedWord="proved to be"
          ldoceEntries={[]}
          collinsEntries={[]}
          history={[]}
          groupedUsages={[]}
          isHistoryLoading={false}
          isUsagesLoading={false}
          isInspecting={false}
        />,
      );
    });

    const renderedText = JSON.stringify(renderer!.toJSON());
    expect(renderedText).not.toContain("Word not found");
    expect(renderedText).not.toContain("Failed to load definition");
  });
});

describe("DictionaryModal usages", () => {
  it("loads usages only after opening the usages tab with current-book scope", async () => {
    vi.useFakeTimers();
    vi.mocked(vocabularyApi.getContexts).mockResolvedValue([]);
    vi.mocked(vocabularyApi.getUsages).mockResolvedValue([]);

    let renderer: ReturnType<typeof create> | null = null;
    await act(async () => {
      renderer = create(
        <DictionaryModal
          visible={true}
          onClose={vi.fn()}
          inspectorData={{ found: true, ldoce: { found: true, entries: [] } }}
          contextExplanation={null}
          isInspecting={false}
          isExplaining={false}
          selectedWord="tenacious"
          isPhrase={false}
          explainStyle="default"
          generatedImage={null}
          isGeneratingImage={false}
          imagePrompt={null}
          onExplainStyle={vi.fn()}
          onGenerateImage={vi.fn()}
          onMarkAsKnown={vi.fn()}
          onPlayAudio={vi.fn()}
          currentSentenceContext="She remained tenacious during practice."
          lookupSourceMeta={{
            sourceType: "epub",
            sourceId: "epub:book-a@u2:3",
          }}
        />,
      );
    });

    expect(vocabularyApi.getUsages).not.toHaveBeenCalled();

    const usagesButton = renderer!.root
      .findAllByType(TouchableOpacity)
      .find((node) =>
        node
          .findAllByType("Text")
          .some((textNode) =>
            getRenderedText(textNode.props.children).includes("Usages"),
          ),
      );

    await act(async () => {
      usagesButton!.props.onPress();
    });

    expect(vocabularyApi.getUsages).toHaveBeenCalledWith("tenacious", {
      limit: 10,
      excludeSentence: "She remained tenacious during practice.",
      sourceType: "epub",
      sourceId: "epub:book-a@u2:3",
      scope: "current_book",
    });
  });
});
