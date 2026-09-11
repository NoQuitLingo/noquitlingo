import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import {
  createReadingWordWise,
  ReadingWordWiseContext,
} from "@lumoralingo/shared";
import { NativeReadingRenderer } from "./NativeReadingRenderer";
import type { NativeParagraphNode } from "./types";

jest.mock("react-native-gesture-handler", () => ({
  GestureDetector: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("./ReadingContinuation", () => ({
  useReadingContinuation: () => ({ gesture: {} }),
}));

it("retains sentence and WordWise hosts when reader callbacks change, while reporting to the latest owner", () => {
  const nodes: NativeParagraphNode[] = [
    {
      kind: "paragraph",
      nodeId: "paragraph:0",
      blockIndex: 0,
      sentenceStartIndex: 0,
      sentenceEndIndex: 1,
      sentences: ["A fragile box.", "A sturdy box."],
    },
  ];
  const controller = createReadingWordWise(async (items) => ({
    items: items.map(({ id }) => ({ id, status: "ready", gloss: "a meaning" })),
  }));
  // Paused demand still permits explicit marker hints without any timers/provider.
  controller.configure({ autoEnabled: true, active: true, paused: true });
  controller.reveal("fragile", nodes[0].sentences[0]);
  controller.reveal("sturdy", nodes[0].sentences[1]);
  const previousReport = jest.fn();
  const nextReport = jest.fn();
  const renderReader = (onVisibleSentenceChange: (index: number) => void) => (
    <ReadingWordWiseContext.Provider value={controller}>
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 0, 1: 0 }}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />
    </ReadingWordWiseContext.Provider>
  );
  const view = render(renderReader(previousReport));
  const tokens = ["fragile", "sturdy"].map((term, index) =>
    screen.getByTestId(`token-${index}-${term}`),
  );
  const probes = screen.getAllByTestId(/^wordwise-measure-/, {
    includeHiddenElements: true,
  });
  expect(probes).toHaveLength(2);

  view.rerender(renderReader(nextReport));

  // A different CellRendererComponent type remounts every sentence and erases
  // their measured WordWise geometry together, even with stable node/token keys.
  ["fragile", "sturdy"].forEach((term, index) => {
    expect(screen.getByTestId(`token-${index}-${term}`) === tokens[index]).toBe(
      true,
    );
    expect(
      screen.getByTestId(`wordwise-measure-${index}-${term}`, {
        includeHiddenElements: true,
      }) === probes[index],
    ).toBe(true);
  });
  fireEvent(screen.getByTestId("sentence-1"), "layout", {
    nativeEvent: { layout: { y: 0, height: 40 } },
  });
  fireEvent(screen.getByTestId("native-reading-cell-0"), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 100 } },
  });
  expect(nextReport).toHaveBeenCalledWith(1);
  expect(previousReport).not.toHaveBeenCalled();
  view.unmount();
  act(() => controller.configure({ autoEnabled: false, active: false }));
});
