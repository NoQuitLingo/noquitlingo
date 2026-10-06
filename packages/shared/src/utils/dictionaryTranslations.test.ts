import { describe, expect, it } from "vitest";
import { selectDictionaryTranslations } from "./dictionaryTranslations";
import { toDictionaryDisplayEntry } from "./dictionaryDisplay";
import { projectDictionaryEntry } from "../clientCache/resources/dictionary";

const translations = [
  { text: "苹果", language: "zh-Hans" },
  { text: "蘋果", language: "zh-Hant" },
  { text: "apple", language: "en" },
  { text: "りんご", language: "ja" },
];

describe("dictionary explanation language", () => {
  it("chooses locale/script/base without switching languages or converting scripts", () => {
    expect(selectDictionaryTranslations(translations, "zh-CN")).toEqual([
      "苹果",
    ]);
    expect(selectDictionaryTranslations(translations, "zh-TW")).toEqual([
      "蘋果",
    ]);
    expect(selectDictionaryTranslations(translations, "en-US")).toEqual([
      "apple",
    ]);
    expect(selectDictionaryTranslations(translations, "ja-JP")).toEqual([
      "りんご",
    ]);
    expect(selectDictionaryTranslations(translations, "ko-KR")).toEqual([]);
    expect(
      selectDictionaryTranslations(
        [{ text: "苹果", language: "zh-Hans" }],
        "zh-TW",
      ),
    ).toEqual([]);
    expect(
      selectDictionaryTranslations(
        [{ text: "Chinese original", language: "zh" }],
        "zh-TW",
      ),
    ).toEqual(["Chinese original"]);
    expect(
      selectDictionaryTranslations(
        [{ text: "Cantonese", language: "yue" }],
        "zh-CN",
      ),
    ).toEqual([]);
  });

  it("keeps the same sense ownership and selected content after cache projection", () => {
    const raw = {
      source_id: "free_test",
      word: "apple",
      headword: "apple",
      language: "en",
      etymology: { text: "Old English", format: "plain" },
      encyclopedia: { text: "**Botany**", format: "markdown" },
      senses: [
        {
          definitions: [{ text: "fruit", translations }],
          examples: [
            {
              text: "Eat an apple.",
              translations: [{ text: "吃一个苹果。", language: "zh" }],
            },
          ],
          note: {
            text: "Usage",
            translations: [{ text: "用法", language: "zh" }],
          },
          metadata: { upstream: { sense_id: "trace-only" } },
        },
        { definitions: [{ text: "tree" }] },
      ],
    };
    for (const locale of ["en-US", "zh-CN", "zh-TW", "ko-KR"]) {
      const live = toDictionaryDisplayEntry(raw, locale)!;
      const cached = toDictionaryDisplayEntry(
        projectDictionaryEntry(raw),
        locale,
      )!;
      expect(cached.senses).toEqual(live.senses);
      expect(cached.senses[1].primaryTranslation).toBeUndefined();
      expect(live.etymology).toBeUndefined();
    }
    const chinese = toDictionaryDisplayEntry(raw, "zh-CN")!;
    expect(chinese.senses[0].primaryTranslation).toBe("苹果");
    expect(chinese.senses[0].examples[0].translation).toBe("吃一个苹果。");
    expect(chinese.senses[0].note_translation).toBe("用法");
    const korean = toDictionaryDisplayEntry(raw, "ko-KR")!;
    expect(korean.senses[0].definition).toBe("fruit");
    expect(korean.senses[0].primaryTranslation).toBeUndefined();
  });
});
