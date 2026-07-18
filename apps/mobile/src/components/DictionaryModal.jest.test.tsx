import React from "react";
import { ScrollView, StyleSheet, Text, TouchableOpacity } from "react-native";
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { vocabularyApi } from "@lumoralingo/api";

import {
  DictionaryModal,
  DictionaryActionFooter,
  DictionaryBodySection,
  DictionaryExplanationSection,
  DictionaryModalHeader,
  DictionaryTabBar,
  getLoopedDictionaryTabs,
  getSourceTabScrollX,
} from "./DictionaryModal";

jest.mock("lucide-react-native", () => ({
  BookOpen: () => null,
  Bookmark: () => null,
  Brain: () => null,
  Calendar: () => null,
  Languages: () => null,
  Loader2: () => null,
  Mic: () => null,
  Sparkles: () => null,
  Volume2: () => null,
  X: () => null,
}));

jest.mock("@lumoralingo/api", () => ({
  vocabularyApi: {
    getContexts: jest.fn(),
    getUsages: jest.fn(),
  },
}));

const expectMemoComponent = (component: unknown) => {
  expect((component as { $$typeof?: symbol }).$$typeof).toBe(
    Symbol.for("react.memo"),
  );
};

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
  it("shows the shared unavailable message when the dictionary is not configured", () => {
    render(
      <DictionaryBodySection
        hasInspectorData={true}
        inspectorFound={false}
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

    expect(screen.getByText("暂无可用词典")).toBeOnTheScreen();
    expect(screen.queryByText("Word not found")).toBeNull();
  });

  it("does not show direct phrase misses before fallback content settles", () => {
    render(
      <DictionaryBodySection
        hasInspectorData={true}
        inspectorFound={false}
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

describe("DictionaryExplanationSection layout", () => {
  it("renders context markdown with compact mobile line height", () => {
    const { UNSAFE_getAllByType } = render(
      <DictionaryExplanationSection
        contextExplanation={"A short **context** note."}
        isExplaining={false}
        isPhrase={false}
        generatedImage={null}
        isGeneratingImage={false}
        imagePrompt={null}
        selectedWord="context"
        explainStyle="default"
        onExplainStyle={jest.fn()}
        onGenerateImage={jest.fn()}
        onScrollToTop={jest.fn()}
      />,
    );

    const markdownLine = UNSAFE_getAllByType(Text).find((node) => {
      const style = StyleSheet.flatten(node.props.style);
      return style?.lineHeight === 22 && style?.fontSize === 16;
    });

    expect(markdownLine).toBeTruthy();
  });

  it("uses web-aligned progressive explanation labels", () => {
    render(
      <DictionaryExplanationSection
        contextExplanation={"A short context note."}
        isExplaining={false}
        isPhrase={false}
        generatedImage={null}
        isGeneratingImage={false}
        imagePrompt={null}
        selectedWord="context"
        explainStyle="default"
        onExplainStyle={jest.fn()}
        onGenerateImage={jest.fn()}
        onScrollToTop={jest.fn()}
      />,
    );

    expect(screen.getByText("Simpler")).toBeTruthy();
    expect(screen.getByText("Deep Dive (CN)")).toBeTruthy();
    expect(screen.queryByText("Chinese Deep")).toBeNull();
  });
});

describe("DictionaryTabBar layout", () => {
  it("keeps usages and history controls separate from many dictionary sources", () => {
    render(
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

    expect(screen.getAllByText("free_ecdict").length).toBeGreaterThan(0);
    expect(screen.getByText("local_collins")).toBeTruthy();
    expect(screen.getByText("Usages (0)")).toBeTruthy();
    expect(screen.getByText("History (0)")).toBeTruthy();
  });

  it("splits the tab bar between usages and history when every dictionary misses", () => {
    const { UNSAFE_queryAllByType, UNSAFE_getAllByType } = render(
      <DictionaryTabBar
        selectedWord="dysmorphia"
        dictionaryTabs={[]}
        effectiveTab="source:dictionary"
        usagesCount={0}
        historyCount={0}
        onTabChange={jest.fn()}
      />,
    );

    expect(UNSAFE_queryAllByType(ScrollView)).toHaveLength(0);

    const utilityTabs = UNSAFE_getAllByType(TouchableOpacity);
    expect(utilityTabs).toHaveLength(2);
    utilityTabs.forEach((tab) => {
      expect(StyleSheet.flatten(tab.props.style)).toMatchObject({
        flex: 1,
        minWidth: 0,
      });
    });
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

  it("aligns the active dictionary tab to the left edge after switching", () => {
    expect(getSourceTabScrollX(0)).toBe(0);
    expect(getSourceTabScrollX(1)).toBe(120);
    expect(getSourceTabScrollX(3)).toBe(360);
  });
});

describe("DictionaryModal usages", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(vocabularyApi.getContexts).mockResolvedValue([]);
    jest.mocked(vocabularyApi.getUsages).mockResolvedValue([]);
  });

  it("loads usages only after opening the usages tab with current-book scope", async () => {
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
        isPhrase={false}
        explainStyle="default"
        generatedImage={null}
        isGeneratingImage={false}
        imagePrompt={null}
        onExplainStyle={jest.fn()}
        onGenerateImage={jest.fn()}
        onMarkAsKnown={jest.fn()}
        onPlayAudio={jest.fn()}
        currentSentenceContext="She remained tenacious during practice."
        lookupSourceMeta={{
          sourceType: "epub",
          sourceId: "epub:book-a@u2:3",
        }}
      />,
    );

    expect(vocabularyApi.getUsages).not.toHaveBeenCalled();

    fireEvent.press(screen.getByText("Usages (0)"));

    await waitFor(() => {
      expect(vocabularyApi.getUsages).toHaveBeenCalledWith("tenacious", {
        limit: 10,
        excludeSentence: "She remained tenacious during practice.",
        sourceType: "epub",
        sourceId: "epub:book-a@u2:3",
        scope: "current_book",
      });
    });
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
        isPhrase={false}
        explainStyle="default"
        generatedImage={null}
        isGeneratingImage={false}
        imagePrompt={null}
        onExplainStyle={jest.fn()}
        onGenerateImage={jest.fn()}
        onMarkAsKnown={jest.fn()}
        onPlayAudio={jest.fn()}
        onUserActivity={onUserActivity}
        currentSentenceContext="She remained tenacious during practice."
      />,
    );

    fireEvent.press(screen.getByText("Collins"));
    fireEvent.scroll(screen.getByTestId("dictionary-modal-scroll"));

    expect(onUserActivity).toHaveBeenCalledTimes(2);
  });
});
