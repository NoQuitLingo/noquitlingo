import type { ReactNode } from "react";
import { render } from "@testing-library/react-native/pure";
import { beforeEach, describe, expect, it, vi } from "vitest";

const touchableRenderCounts = vi.hoisted(() => ({
  saveSentence: 0,
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  const actual = await import("../../test/reactNativeModuleMock");

  const TouchableOpacity = ({
    children,
    ...props
  }: {
    children?: ReactNode;
    testID?: string;
  }) => {
    if (props.testID === "focus-save-sentence-button") {
      touchableRenderCounts.saveSentence += 1;
    }

    return React.createElement("TouchableOpacity", props, children);
  };

  return {
    ...actual,
    TouchableOpacity,
    default: {
      ...actual.default,
      TouchableOpacity,
    },
  };
});

vi.mock("lucide-react-native", async () => {
  const React = await import("react");
  const { View } = await import("react-native");
  const Icon = (props: Record<string, unknown>) =>
    React.createElement(View, { ...props, testID: "mock-icon" });

  return {
    Bookmark: Icon,
    Flag: Icon,
    Plus: Icon,
    Repeat: Icon,
    Trash2: Icon,
  };
});

import { CollocationPanel, FocusListeningPanel } from "./UnifiedPlayerPanels";

describe("FocusListeningPanel", () => {
  beforeEach(() => {
    touchableRenderCounts.saveSentence = 0;
  });

  it("does not rerender the save button when only the active sentence label changes", () => {
    const onSaveSentence = vi.fn();

    const view = render(
      <FocusListeningPanel
        currentTimeLabel="0:01"
        activeSentenceLabel="#1"
        unclearCount={0}
        replayLeadSeconds={3}
        replayCount={1}
        canUseActions
        sentenceSaved={false}
        onMarkUnclear={vi.fn()}
        onSaveSentence={onSaveSentence}
      />,
    );

    expect(touchableRenderCounts.saveSentence).toBe(1);

    view.rerender(
      <FocusListeningPanel
        currentTimeLabel="0:02"
        activeSentenceLabel="#2"
        unclearCount={0}
        replayLeadSeconds={3}
        replayCount={1}
        canUseActions
        sentenceSaved={false}
        onMarkUnclear={vi.fn()}
        onSaveSentence={onSaveSentence}
      />,
    );

    expect(touchableRenderCounts.saveSentence).toBe(1);
  });
});

describe("CollocationPanel", () => {
  it("omits explanatory copy in compact mode", () => {
    const view = render(
      <CollocationPanel
        collocationDisplayLevel="basic"
        onChange={vi.fn()}
        compact
      />,
    );

    expect(
      view.queryByText(
        "Applies level filtering to transcript collocation signals.",
      ),
    ).toBeNull();
  });
});
