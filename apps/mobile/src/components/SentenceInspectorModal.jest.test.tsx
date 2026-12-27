import React from "react";
import { fireEvent, render } from "@testing-library/react-native";
import { createI18nRuntime } from "@noquitlingo/i18n";
import { I18nProvider } from "@noquitlingo/i18n/react";

const mockFetchExplanation = jest.fn();

jest.mock("../features/ai-consent/useAiPermissions", () => ({
  useAiFeaturePermission: () => ({
    allowed: true,
    canUse: () => true,
    confirm: async () => true,
  }),
}));

jest.mock("@noquitlingo/shared", () => ({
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

  it("renders stage controls from the active locale", async () => {
    const runtime = await createI18nRuntime({ locale: "zh-CN" });
    const view = render(
      <I18nProvider runtime={runtime}>
        <SentenceInspectorModalContent
          visible
          onClose={jest.fn()}
          sentence="This sentence needs more explanation."
          unclearType="meaning"
          currentStage={3}
          onSelectStage={jest.fn()}
          explanations={{ 3: "讲解内容" }}
          isLoading={false}
          error={null}
        />
      </I18nProvider>,
    );

    expect(view.getByText("第 3 阶段")).toBeTruthy();
    expect(view.getByText("深度讲解")).toBeTruthy();
    expect(view.getByText("已到最深入讲解阶段")).toBeTruthy();
  });

  it("keeps partial explanation with separate quota feedback and retries the same stage", () => {
    const onRetry = jest.fn(),
      onSelectStage = jest.fn();
    const view = render(
      <SentenceInspectorModalContent
        visible
        onClose={jest.fn()}
        sentence="A sentence."
        currentStage={3}
        onSelectStage={onSelectStage}
        explanations={{ 3: "Useful partial explanation" }}
        isLoading={false}
        error={null}
        errorDescriptor={{ id: "errors:usage.quotaExhausted" }}
        onRetry={onRetry}
      />,
    );
    expect(view.getByText("Useful partial explanation")).toBeTruthy();
    expect(
      view.getByText(
        "There isn\u0027t enough allowance to complete this action.",
      ),
    ).toBeTruthy();
    fireEvent.press(view.getByText("Try again"));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onSelectStage).not.toHaveBeenCalled();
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
