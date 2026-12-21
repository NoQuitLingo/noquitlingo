import React from "react";
import { render, screen } from "@testing-library/react-native";

import ImageLightbox from "./ImageLightbox";

jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default,
);
jest.mock("lucide-react-native", () => ({
  X: "X",
}));

describe("ImageLightbox under Jest", () => {
  it("renders caption and accessibility label for opened reading images", () => {
    render(
      <ImageLightbox
        visible={true}
        imageUrl="https://cdn.example.com/image.jpg"
        altText="Map of London"
        caption="A historical map."
        onClose={jest.fn()}
      />,
    );

    const image = screen.getByLabelText("Map of London");
    expect(image.props.source).toEqual({
      uri: "https://cdn.example.com/image.jpg",
    });
    expect(screen.getByText("A historical map.")).toBeTruthy();
  });

  it("does not render without an image URL", () => {
    const view = render(
      <ImageLightbox
        visible={true}
        imageUrl={null}
        altText="Missing image"
        caption="Hidden caption"
        onClose={jest.fn()}
      />,
    );

    expect(view.toJSON()).toBeNull();
  });
});
