import React from "react";
import { Image } from "react-native";
import { render, screen } from "@testing-library/react-native";
import { NativeReadingRenderer } from "./NativeReadingRenderer";
import { NativePinnedReadingRenderer } from "./NativePinnedReadingRenderer";
import { NativePageReadingRenderer } from "./NativePageReadingRenderer";
import type { NativeImageNode } from "./types";

jest.mock("./NativeImageBlock", () => {
  const { View } = require("react-native");
  return {
    NativeImageBlock: (props: { imageUrl: string; node: NativeImageNode }) => (
      <View
        testID={`image-owner-${props.node.blockIndex}`}
        accessibilityLabel={props.imageUrl}
      />
    ),
  };
});
jest.mock("react-native-gesture-handler", () =>
  require("../../../test/reactNativeGestureHandlerMock"),
);
jest.mock("./ReadingContinuation", () => ({
  useReadingContinuation: () => ({ gesture: {} }),
  ReadingContinuationFooter: () => null,
}));
jest.mock("./LegendListAdapter", () => {
  const { FlatList } = require("react-native");
  return { LegendList: FlatList };
});
const revision = "a".repeat(64);
const delivery = `/api/content/delivery/image/42/images/${"b".repeat(64)}?revision=${revision}`;
const imageNode = (index: number): NativeImageNode => ({
  kind: "image",
  nodeId: `image:${index}`,
  blockIndex: index,
  imagePath: `Images/${index}.png`,
  imageWidth: 600,
  imageHeight: 800,
});
const props = {
  nodes: [imageNode(0)],
  sentenceToNodeIndex: {},
  sourceId: "epub:book@u8:0",
  baseUrl: "https://backend.test",
  accessToken: "raw-token",
  documentRevision: revision,
  imageDeliveryUrls: { "Images/0.png": delivery },
};
afterEach(() => jest.restoreAllMocks());

it.each([
  ["prose", NativeReadingRenderer],
  ["pinned", NativePinnedReadingRenderer],
  ["page", NativePageReadingRenderer],
] as const)(
  "threads actual metadata through the %s renderer and retires mismatched advertisements",
  (_name, Renderer) => {
    const mounted = render(<Renderer {...props} />);
    expect(screen.getByTestId("image-owner-0").props.accessibilityLabel).toBe(
      delivery,
    );
    mounted.rerender(<Renderer {...props} documentRevision={"c".repeat(64)} />);
    const raw = new URL(
      screen.getByTestId("image-owner-0").props.accessibilityLabel,
    );
    expect(raw.pathname).toBe("/api/content/asset");
    expect(raw.searchParams.get("document_revision")).toBe("c".repeat(64));
    expect(raw.searchParams.get("token")).toBe("raw-token");
  },
);

it("never hands negotiated originals to native adjacent prefetch and retains the bounded raw path", () => {
  const prefetch = jest.spyOn(Image, "prefetch").mockResolvedValue(true);
  const nextDelivery = delivery.replace("b".repeat(64), "d".repeat(64));
  const mounted = render(
    <NativePageReadingRenderer
      {...props}
      nodes={[imageNode(0), imageNode(1), imageNode(2)]}
      imageDeliveryUrls={{
        ...props.imageDeliveryUrls,
        "Images/1.png": nextDelivery,
      }}
    />,
  );
  expect(prefetch).not.toHaveBeenCalled();
  mounted.rerender(
    <NativePageReadingRenderer
      {...props}
      nodes={[imageNode(0), imageNode(1), imageNode(2)]}
    />,
  );
  expect(prefetch).toHaveBeenCalledTimes(1);
  const raw = new URL(prefetch.mock.calls[0][0] as string);
  expect(raw.pathname).toBe("/api/content/asset");
  expect(raw.searchParams.get("path")).toBe("Images/1.png");
});
