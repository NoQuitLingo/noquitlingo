import React from "react";
import { Text, TouchableOpacity } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";

import type { SourceCard } from "../navTypes";
import { NavSourceGrid } from "./NavSourceGrid";

jest.mock("../../../components/nav/NavCards", () => ({
  CoverCard: () => null,
}));

const makeSource = (index: number): SourceCard => ({
  id: `epub:local:book-${index}`,
  sourceType: "epub",
  itemId: `book-${index}`,
  collectionId: "reading",
  title: `Book ${index}`,
  subtitle: "Local EPUB Library",
  summary: "Ready",
  stat: "Ready",
  coverGlyph: "BK",
  toneIndex: index,
});

describe("NavSourceGrid behavior", () => {
  it("renders source labels", () => {
    render(
      <NavSourceGrid
        sources={[makeSource(1)]}
        sourceCardWidth={160}
        resolveRenderCoverUri={(uri) => uri}
        onOpenSource={jest.fn()}
      />,
    );

    expect(screen.getAllByText("Book 1").length).toBeGreaterThan(0);
    expect(screen.getByText("Local EPUB Library")).toBeTruthy();
  });

  it("reports and reapplies the collection scroll offset", () => {
    const onScrollOffsetChange = jest.fn();
    const { unmount } = render(
      <NavSourceGrid
        sources={[makeSource(1)]}
        sourceCardWidth={160}
        resolveRenderCoverUri={(uri) => uri}
        onOpenSource={jest.fn()}
        onScrollOffsetChange={onScrollOffsetChange}
      />,
    );

    fireEvent.scroll(screen.getByTestId("nav-source-grid"), {
      nativeEvent: {
        contentOffset: { x: 0, y: 560 },
        contentSize: { width: 320, height: 1_200 },
        layoutMeasurement: { width: 320, height: 640 },
      },
    });
    expect(onScrollOffsetChange).toHaveBeenCalledWith(560);

    unmount();
    render(
      <NavSourceGrid
        initialScrollOffset={560}
        sources={[makeSource(1)]}
        sourceCardWidth={160}
        resolveRenderCoverUri={(uri) => uri}
        onOpenSource={jest.fn()}
      />,
    );

    expect(screen.getByTestId("nav-source-grid").props.contentOffset).toEqual({
      x: 0,
      y: 560,
    });
  });

  it("uses a custom source card renderer", () => {
    const onOpenSource = jest.fn();

    render(
      <NavSourceGrid
        sources={[makeSource(1)]}
        sourceCardWidth={160}
        resolveRenderCoverUri={(uri) => uri}
        onOpenSource={onOpenSource}
        renderSourceCard={({ source, onOpenSource }) => (
          <TouchableOpacity onPress={() => onOpenSource(source)}>
            <Text>{`custom:${source.title}`}</Text>
          </TouchableOpacity>
        )}
      />,
    );

    fireEvent.press(screen.getByText("custom:Book 1"));

    expect(onOpenSource).toHaveBeenCalledWith(makeSource(1));
  });

  it("keeps failed source details behind the cover badge tooltip", () => {
    const source = {
      ...makeSource(1),
      isProblem: true,
      problemTitle: "Conversion failed",
      problemText: "AZW3 conversion failed. Import a DRM-free EPUB instead.",
    };

    render(
      <NavSourceGrid
        sources={[source]}
        sourceCardWidth={160}
        resolveRenderCoverUri={(uri) => uri}
        onOpenSource={jest.fn()}
      />,
    );

    expect(screen.getByText("FAILED")).toBeTruthy();
    expect(screen.queryByText("Conversion failed")).toBeNull();
    expect(
      screen.queryByText(
        "AZW3 conversion failed. Import a DRM-free EPUB instead.",
      ),
    ).toBeNull();

    const failureBadge = screen.getByTestId(
      "source-problem-badge-epub-local-book-1",
    );
    expect(failureBadge.props.style).toMatchObject({ elevation: 6 });
    fireEvent.press(failureBadge);

    expect(screen.getByText("Conversion failed")).toBeTruthy();
    expect(
      screen.getByText(
        "AZW3 conversion failed. Import a DRM-free EPUB instead.",
      ),
    ).toBeTruthy();
  });

  it("shows a single source action directly on the cover", () => {
    render(
      <NavSourceGrid
        sources={[makeSource(1)]}
        sourceCardWidth={160}
        resolveRenderCoverUri={(uri) => uri}
        onOpenSource={jest.fn()}
        renderCoverActions={(source) => (
          <TouchableOpacity accessibilityLabel={`Download ${source.title}`}>
            <Text>Download</Text>
          </TouchableOpacity>
        )}
      />,
    );

    expect(screen.getByLabelText("Download Book 1")).toBeTruthy();
    expect(screen.queryByLabelText("Actions for Book 1")).toBeNull();
  });
});
