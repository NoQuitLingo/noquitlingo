import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as core from "../dist/index.js";
import { isVocabularyLogRequest } from "../dist/contracts.js";

const cases = JSON.parse(
  await readFile(new URL("../fixtures/cases.json", import.meta.url), "utf8"),
);

test("preserves the original source while matching canonical text", () => {
  for (const [text, expected] of cases.canonical)
    assert.equal(core.canonicalizeText(text), expected);
  for (const [text, key, start, end, cpStart, cpEnd] of cases.ranges) {
    const range = core.resolveSelection(text, start, start, {
      revision: "original",
    });
    assert.deepEqual(
      [range.canonicalText, range.start, range.end],
      [key, start, end],
    );
    const note = core.toCodePointRange(text, range, "original");
    assert.deepEqual([note.start, note.end], [cpStart, cpEnd]);
    assert.deepEqual(core.fromCodePointRange(text, note, "original"), range);
    assert.throws(() => core.toCodePointRange(text, range, "changed"));
  }
  assert.throws(() => core.resolveSelection("🍞 pan.", 1));
  assert.deepEqual(
    core.segmentSentences(" Dr. Doe left!  Hello.").map((s) => s.text),
    ["Dr. Doe left!", "Hello."],
  );
  const hits = core.matchEntries("niño Take  care of bread.", {
    words: ["ni", "care"],
    phrases: ["take care", "take care of"],
  });
  assert.deepEqual(
    hits.map((h) => h.canonicalText),
    ["take care of", "take care", "care"],
  );
  assert.deepEqual(
    core.visibleMatches(hits).map((h) => h.text),
    ["Take  care of"],
  );
});

test("evidence priority, plurality and English-only release", () => {
  for (const [rawTag, weights, parent, expected] of cases.evidence)
    assert.equal(
      core.resolveContentLanguage({ rawTag, weights, parent }).contentLanguage,
      expected,
    );
  for (const [text, expected] of cases.samples)
    assert.equal(
      core.resolveContentLanguage({ text }).contentLanguage,
      expected,
    );
  assert.deepEqual(core.enabledLanguages, ["en"]);
  for (const contentLanguage of ["es-MX", "zh-Hant", "fr", "en-XZ"]) {
    assert.equal(
      core.resolveLanguageContext({ contentLanguage }).learningLanguage,
      null,
    );
  }
  assert.equal(
    core.resolveLanguageContext({ contentLanguage: "und" }).learningLanguage,
    "en",
  );
  assert.equal(
    core.resolveLanguageContext({ contentLanguage: "eng-GB" }).learningLanguage,
    "en",
  );
  const input = {
    learningLanguage: "en",
    resources: ["processor"],
    online: false,
  };
  assert.equal(core.resolveCapability("save", input).available, true);
  assert.equal(
    core.resolveCapability("speech", input).reason,
    "missing_resource",
  );
  assert.equal(
    core.resolveCapability("lookup", {
      ...input,
      resources: ["processor", "dictionary"],
      networkRequired: true,
    }).reason,
    "temporarily_unavailable",
  );
});

test("compiled standalone contracts enforce release language and operation identity", () => {
  const lookup = {
    operation_id: "ad4d189c-914d-4f30-94c1-874e384f88c2",
    learning_language: "en",
    item_type: "word",
    word: "pan",
  };
  assert.ok(
    isVocabularyLogRequest(lookup),
    JSON.stringify(isVocabularyLogRequest.errors),
  );
  assert.equal(
    isVocabularyLogRequest({ ...lookup, learning_language: "es" }),
    false,
  );
  assert.equal(
    isVocabularyLogRequest({ ...lookup, operation_id: undefined }),
    false,
  );
});
