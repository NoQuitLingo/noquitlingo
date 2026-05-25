import React from "react";
import { render, screen } from "@testing-library/react-native";

import { DictionaryGeneratedImage } from "./DictionaryGeneratedImage";

describe("DictionaryGeneratedImage under Jest", () => {
  it("renders generated image data as an image source", () => {
    render(
      <DictionaryGeneratedImage
        imageUrl="data:image/png;base64,abc"
        altText="AI visualization for clarity"
      />,
    );

    const image = screen.getByTestId("dictionary-generated-image");

    expect(image.props.source).toEqual({ uri: "data:image/png;base64,abc" });
    expect(screen.getByLabelText("AI visualization for clarity")).toBe(image);
  });
});
