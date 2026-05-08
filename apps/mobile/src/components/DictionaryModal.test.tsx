import React from "react";
import { act, create } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";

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
