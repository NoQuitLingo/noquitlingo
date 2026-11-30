import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => {
  const React = await import("react");

  const createHostComponent = (name: string) => {
    const Component = React.forwardRef<any, any>((props, ref) =>
      React.createElement(name, { ...props, ref }, props.children),
    );
    Component.displayName = name;
    return Component;
  };

  return {
    View: createHostComponent("View"),
    Text: createHostComponent("Text"),
    Pressable: createHostComponent("Pressable"),
    StyleSheet: {
      create: (styles: Record<string, unknown>) => styles,
    },
  };
});

import {
  getNativeInlineSemanticStyle as getNativeInlineSemanticStyleForTheme,
  getNativeSentenceTokenJoinStyle,
  getNativeSentenceTokenStyle as getNativeSentenceTokenStyleForTheme,
  isNativeSentenceStudyHighlightEmphasized,
} from "./NativeSentence";
import { colorTokensByTheme, rgbaToken } from "../../../styles/tokens";

const getNativeInlineSemanticStyle = (
  semantics: Parameters<typeof getNativeInlineSemanticStyleForTheme>[0],
) => getNativeInlineSemanticStyleForTheme(semantics, "light");

const getNativeSentenceTokenStyle = (
  variant: Parameters<typeof getNativeSentenceTokenStyleForTheme>[0],
  emphasizeStudyHighlight = false,
) =>
  getNativeSentenceTokenStyleForTheme(
    variant,
    "light",
    emphasizeStudyHighlight,
  );

describe("getNativeInlineSemanticStyle", () => {
  it("renders every approved EPUB CSS semantic with native styles", () => {
    expect(
      getNativeInlineSemanticStyle([
        "emphasis",
        "strong",
        "underline",
        "strikethrough",
      ]),
    ).toMatchObject({
      fontStyle: "italic",
      fontWeight: "700",
      textDecorationLine: "underline line-through",
    });
    expect(getNativeInlineSemanticStyle(["superscript"])).toMatchObject({
      fontSize: 12,
      transform: [{ translateY: -5 }],
    });
    expect(getNativeInlineSemanticStyle(["subscript"])).toMatchObject({
      fontSize: 12,
      transform: [{ translateY: 4 }],
    });
  });
});

describe("getNativeSentenceTokenStyle", () => {
  it("keeps queried study-word highlights visible with an orange native border", () => {
    expect(getNativeSentenceTokenStyle("study-word")).toMatchObject({
      backgroundColor: rgbaToken(
        colorTokensByTheme.light.learning.wordHighlightBgRgb,
        0.1,
      ),
      borderBottomColor: colorTokensByTheme.light.learning.wordHighlightBorder,
      borderBottomWidth: 1.5,
      borderStyle: "solid",
    });
    expect(getNativeSentenceTokenStyle("study-word")).not.toHaveProperty(
      "textDecorationLine",
    );
  });

  it("deepens study highlights only when review emphasis is enabled", () => {
    expect(getNativeSentenceTokenStyle("study-word", true)).toMatchObject({
      backgroundColor: rgbaToken(
        colorTokensByTheme.light.learning.wordHighlightBgRgb,
        0.28,
      ),
    });
    expect(getNativeSentenceTokenStyle("study-phrase", true)).toMatchObject({
      backgroundColor: rgbaToken(
        colorTokensByTheme.light.learning.phraseHighlightBgRgb,
        0.28,
      ),
    });
    expect(getNativeSentenceTokenStyle("vocab", true)).toMatchObject({
      backgroundColor: rgbaToken(
        colorTokensByTheme.light.action.primaryBgRgb,
        0.05,
      ),
    });
  });

  it("enables stronger emphasis only for current review targets", () => {
    const targetWords = new Set(["opaque"]);
    const targetPhrases = new Set(["big deal"]);

    expect(
      isNativeSentenceStudyHighlightEmphasized(
        {
          key: "opaque",
          text: "opaque",
          lookupText: "opaque",
          variant: "study-word",
        },
        targetWords,
        targetPhrases,
      ),
    ).toBe(true);
    expect(
      isNativeSentenceStudyHighlightEmphasized(
        {
          key: "legacy",
          text: "legacy",
          lookupText: "legacy",
          variant: "study-word",
        },
        targetWords,
        targetPhrases,
      ),
    ).toBe(false);
    expect(
      isNativeSentenceStudyHighlightEmphasized(
        {
          key: "big-deal",
          text: "big deal",
          lookupText: "a big deal today",
          variant: "study-phrase",
        },
        targetWords,
        targetPhrases,
      ),
    ).toBe(true);
  });

  it("keeps vocab and collocation emphasis distinct", () => {
    expect(getNativeSentenceTokenStyle("vocab")).toMatchObject({
      backgroundColor: rgbaToken(
        colorTokensByTheme.light.action.primaryBgRgb,
        0.05,
      ),
      borderBottomColor: rgbaToken(
        colorTokensByTheme.light.action.primaryBgRgb,
        0.7,
      ),
      borderBottomWidth: 1.5,
      borderStyle: "dotted",
    });
    expect(getNativeSentenceTokenStyle("vocab")).not.toHaveProperty(
      "textDecorationLine",
    );

    expect(getNativeSentenceTokenStyle("collocation")).toMatchObject({
      borderBottomColor: colorTokensByTheme.light.learning.collocationUnderline,
      borderBottomWidth: 1.5,
      borderStyle: "solid",
    });
    expect(getNativeSentenceTokenStyle("collocation")).not.toHaveProperty(
      "textDecorationLine",
    );
    expect(getNativeSentenceTokenStyle("collocation")).not.toHaveProperty(
      "backgroundColor",
    );
  });

  it("uses the theme-specific semantic collocation underline in dark mode", () => {
    const darkStyle = getNativeSentenceTokenStyleForTheme(
      "collocation",
      "dark",
    );

    expect(darkStyle).toMatchObject({
      borderBottomColor: colorTokensByTheme.dark.learning.collocationUnderline,
      borderBottomWidth: 1.5,
    });
    expect(darkStyle.borderBottomColor).not.toBe(
      rgbaToken(colorTokensByTheme.dark.overlay.scrimRgb, 0.7),
    );
  });

  it("keeps per-word interactive tokens from shrinking inside wrapped rows", () => {
    expect(getNativeSentenceTokenStyle("collocation")).toMatchObject({
      flexShrink: 0,
      maxWidth: "100%",
    });
    expect(getNativeSentenceTokenStyle("study-phrase")).toMatchObject({
      flexShrink: 0,
      maxWidth: "100%",
    });
  });

  it("keeps queried phrase highlights visible with an orange native border", () => {
    expect(getNativeSentenceTokenStyle("study-phrase")).toMatchObject({
      backgroundColor: rgbaToken(
        colorTokensByTheme.light.learning.phraseHighlightBgRgb,
        0.1,
      ),
      borderBottomColor:
        colorTokensByTheme.light.learning.phraseHighlightBorder,
      borderBottomWidth: 1.5,
      borderStyle: "solid",
    });
    expect(getNativeSentenceTokenStyle("study-phrase")).not.toHaveProperty(
      "textDecorationLine",
    );
  });

  it("squares and overlaps connected collocation edges to avoid underline gaps", () => {
    expect(
      getNativeSentenceTokenJoinStyle({
        key: "coll-start",
        text: "threatening ",
        lookupText: "threatening to block",
        variant: "collocation",
        continuesToNext: true,
      }),
    ).toMatchObject({
      borderTopRightRadius: 0,
      borderBottomRightRadius: 0,
    });

    expect(
      getNativeSentenceTokenJoinStyle({
        key: "coll-middle",
        text: "to ",
        lookupText: "threatening to block",
        variant: "collocation",
        continuesFromPrevious: true,
        continuesToNext: true,
      }),
    ).toMatchObject({
      marginLeft: -1,
      borderTopLeftRadius: 0,
      borderBottomLeftRadius: 0,
      borderTopRightRadius: 0,
      borderBottomRightRadius: 0,
    });

    expect(
      getNativeSentenceTokenJoinStyle({
        key: "word",
        text: "Focus",
        lookupText: "focus",
        variant: "word",
        continuesToNext: true,
      }),
    ).toEqual({});
  });

  it("uses opaque tint over the dark Android Review page and selected row", () => {
    expect(
      getNativeSentenceTokenStyleForTheme(
        "study-phrase",
        "dark",
        false,
        "page",
      ),
    ).toMatchObject({ backgroundColor: "rgba(36, 30, 14, 1)" });
    expect(
      getNativeSentenceTokenStyleForTheme(
        "study-phrase",
        "dark",
        true,
        "selected",
      ),
    ).toMatchObject({ backgroundColor: "rgba(88, 70, 19, 1)" });
  });

  it("squares and overlaps study-phrase spacer edges without adding horizontal padding", () => {
    const spacer = getNativeSentenceTokenJoinStyle({
      key: "ws-1",
      text: " ",
      lookupText: "came in",
      variant: "study-phrase",
      continuesFromPrevious: true,
      continuesToNext: true,
    });

    expect(spacer).toMatchObject({
      marginLeft: -1,
      borderTopLeftRadius: 0,
      borderBottomLeftRadius: 0,
      borderTopRightRadius: 0,
      borderBottomRightRadius: 0,
      paddingHorizontal: 0,
    });
  });
});
