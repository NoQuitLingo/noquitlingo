import { isValidElement, type ReactElement } from "react";
import { StyleSheet, type TextStyle } from "react-native";

import { colorTokens, rgbaToken } from "../../styles/tokens";
import { renderHighlightedText } from "./unifiedPlayerUtils";

describe("renderHighlightedText", () => {
  it("applies one static explicit style to matching words", () => {
    const rendered = renderHighlightedText(
      "Careful listeners stay focused.",
      new Set(["careful"]),
    );

    expect(Array.isArray(rendered)).toBe(true);
    if (!Array.isArray(rendered)) {
      throw new Error("expected highlighted transcript parts");
    }
    const highlightedElements = rendered.filter(
      isValidElement,
    ) as ReactElement<{
      children: string;
      style: TextStyle;
    }>[];

    expect(highlightedElements).toHaveLength(1);
    expect(highlightedElements[0]?.props.children).toBe("Careful");
    expect(
      StyleSheet.flatten(highlightedElements[0]?.props.style),
    ).toMatchObject({
      backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.1),
      color: colorTokens.text.primary,
    });
  });

  it("returns plain text when there are no highlights", () => {
    expect(renderHighlightedText("Plain transcript", new Set())).toBe(
      "Plain transcript",
    );
  });
});
