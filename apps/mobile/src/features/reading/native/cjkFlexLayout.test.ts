import { describe, expect, it } from "vitest";

import { buildNativeSentenceTokenSpans } from "./renderSentenceTokens";
import { buildNativeCjkFlexLayoutUnits } from "./cjkFlexLayout";

const unitText = (
  unit: ReturnType<typeof buildNativeCjkFlexLayoutUnits>[number],
) => unit.spans.map((span) => span.text).join("");

describe("buildNativeCjkFlexLayoutUnits", () => {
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

  it("keeps lookup metadata and stable join edges on split highlighted words", () => {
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
      lookupText: "拜此之赐",
      variant: "study-word",
      layoutContinuesToNext: true,
    });
    expect(second).toMatchObject({
      text: "之赐",
      lookupText: "拜此之赐",
      variant: "study-word",
      layoutContinuesFromPrevious: true,
    });
    expect(unitText(unitAfterBreak)).toBe("之赐，");
  });
});
