import { describe, expect, it } from "vitest";

import { buildNativeSentenceTokenSpans } from "./renderSentenceTokens";
import { buildNativeCjkFlexLayoutUnits } from "./cjkFlexLayout";

const unitText = (
  unit: ReturnType<typeof buildNativeCjkFlexLayoutUnits>[number],
) => unit.spans.map((span) => span.text).join("");

describe("buildNativeCjkFlexLayoutUnits", () => {
  it("keeps Latin quotation punctuation attached without changing lexical spans", () => {
    const text =
      "he said, “Well, John, are you satisfied with being a farmer?”";
    const spans = buildNativeSentenceTokenSpans({
      text,
      preserveWordBoundaries: true,
    });
    const units = buildNativeCjkFlexLayoutUnits(spans);
    const renderedUnits = units.map(unitText);

    expect(renderedUnits.join("")).toBe(text);
    expect(renderedUnits).toEqual(
      expect.arrayContaining(["said,", "“Well,", "John,", "farmer?”"]),
    );
    expect(units.flatMap((unit) => unit.spans)).toEqual(spans);
  });

  it("adds bounded CJK wrap opportunities without orphaning closing punctuation", () => {
    const text =
      "这也是全世界国际企业欲进军亚洲时，选择在新加坡成立第一家海外公司的关键因素；拜此之赐，也顺便化解了当地的失业浪潮。";
    const units = buildNativeCjkFlexLayoutUnits(
      buildNativeSentenceTokenSpans({ text, preserveWordBoundaries: true }),
    );
    const renderedUnits = units.map(unitText);

    expect(renderedUnits.join("")).toBe(text);
    expect(renderedUnits).not.toContain("；");
    expect(renderedUnits).not.toContain("，");
    expect(renderedUnits.some((unit) => unit.endsWith("；"))).toBe(true);
    expect(
      renderedUnits.filter((unit) => /[\p{Script=Han}]/u.test(unit)),
    ).toEqual(expect.arrayContaining(["拜此", "之赐，"]));
    expect(
      renderedUnits.every(
        (unit) => !/^[，。；：！？、）》」』】〕〉”’]/u.test(unit),
      ),
    ).toBe(true);
  });

  it("drops Han lookup metadata while keeping stable join edges", () => {
    const [unitBeforeBreak, unitAfterBreak] = buildNativeCjkFlexLayoutUnits(
      buildNativeSentenceTokenSpans({
        text: "拜此之赐，",
        studyWordSet: new Set(["拜此之赐"]),
        preserveWordBoundaries: true,
      }),
    );
    const first = unitBeforeBreak.spans[0];
    const second = unitAfterBreak.spans[0];

    expect(first).toMatchObject({
      text: "拜此",
      lookupText: undefined,
      variant: "study-word",
      layoutContinuesToNext: true,
    });
    expect(second).toMatchObject({
      text: "之赐",
      lookupText: undefined,
      variant: "study-word",
      layoutContinuesFromPrevious: true,
    });
    expect(unitText(unitAfterBreak)).toBe("之赐，");
  });

  it("sanitizes decorated mixed-script spans without adding layout spans", () => {
    const sourceSpans = buildNativeSentenceTokenSpans({
      text: "使用 ChatGPT 生成",
      studyPhraseSet: new Set(["使用 ChatGPT 生成"]),
      preserveWordBoundaries: true,
    });
    const renderedSpans = buildNativeCjkFlexLayoutUnits(sourceSpans).flatMap(
      (unit) => unit.spans,
    );

    expect(renderedSpans).toHaveLength(sourceSpans.length);
    expect(renderedSpans.map((span) => span.key)).toEqual(
      sourceSpans.map((span) => span.key),
    );
    expect(
      renderedSpans.find((span) => span.text === "ChatGPT")?.lookupText,
    ).toBe("chatgpt");
    expect(
      renderedSpans
        .filter((span) => /\p{Script=Han}/u.test(span.text))
        .every((span) => span.lookupText === undefined),
    ).toBe(true);
  });

  it("strips punctuation at a Han-to-Latin lookup boundary", () => {
    const spans = buildNativeCjkFlexLayoutUnits(
      buildNativeSentenceTokenSpans({
        text: "中文-English",
        preserveWordBoundaries: true,
      }),
    ).flatMap((unit) => unit.spans);

    expect(
      spans.find((span) => span.text.includes("English"))?.lookupText,
    ).toBe("english");
  });
});
