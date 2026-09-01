import React from "react";
import { fireEvent, render } from "@testing-library/react-native";

const mockFetchExplanation = jest.fn();

jest.mock("@lumoralingo/shared", () => ({
  useSentenceExplainer: () => ({
    currentStage: 1,
    setCurrentStage: jest.fn(),
    explanations: { 1: "Explanation" },
    isLoading: false,
    error: null,
    fetchExplanation: mockFetchExplanation,
  }),
}));

jest.mock("./ui/NativeBottomSheet", () => {
  const mockReact = require("react");
  const { View: MockView } = require("react-native");
  return {
    NativeBottomSheet: ({ children }: { children: any }) =>
      mockReact.createElement(MockView, null, children),
  };
});

jest.mock("lucide-react-native", () => ({
  BookOpenText: () => null,
  ChevronRight: () => null,
  HelpCircle: () => null,
  X: () => null,
}));

import {
  SentenceInspectorModal,
  SentenceInspectorModalContent,
} from "./SentenceInspectorModal";

describe("SentenceInspectorModalContent", () => {
  beforeEach(() => {
    mockFetchExplanation.mockClear();
  });

  it("reports inspector opening as stage-one assistance", () => {
    const onAssistanceRequested = jest.fn();
    render(
      <SentenceInspectorModal
        visible
        onClose={jest.fn()}
        sentence="This sentence needs more explanation."
        unclearType="meaning"
        onAssistanceRequested={onAssistanceRequested}
      />,
    );

    expect(onAssistanceRequested).toHaveBeenCalledWith(1, "inspector_opened");
    expect(mockFetchExplanation).toHaveBeenCalledWith(1);
  });

  it("reports semantic stage selection and go-deeper transitions", () => {
    const onSelectStage = jest.fn();
    const view = render(
      <SentenceInspectorModalContent
        visible
        onClose={jest.fn()}
        sentence="This sentence needs more explanation."
        unclearType="meaning"
        currentStage={1}
        onSelectStage={onSelectStage}
        explanations={{ 1: "Explanation" }}
        isLoading={false}
        error={null}
      />,
    );

    fireEvent.press(view.getByText("Stage 3"));
    expect(onSelectStage).toHaveBeenCalledWith(3, "stage_selected");

    fireEvent.press(view.getByText(/Still Unclear\? Go Deeper/i));
    expect(onSelectStage).toHaveBeenCalledWith(2, "go_deeper");
  });
});
