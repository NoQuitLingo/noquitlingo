import assert from "node:assert/strict";
import test from "node:test";
import { toTimedTranscript } from "../src/main/podcastTranscription/timing.ts";

const complete = { aborted: false, truncated: false, timestampKind: "word" };

test("projects sentences from the verbatim text on the original audio clock", () => {
  const text = "  Dr. Lee said, “It’s   fine!”\nNext?  ";
  const result = {
    ...complete,
    text,
    segments: [{ text, t0Ms: 0, t1Ms: 241000 }],
    words: [
      { text: "dr", t0Ms: 150, t1Ms: 301 },
      { text: " LEE", t0Ms: 305, t1Ms: 588 },
      { text: "said", t0Ms: 600, t1Ms: 800 },
      { text: ",", t0Ms: 800, t1Ms: 800 },
      { text: "it's fine", t0Ms: 980, t1Ms: 1330 },
      { text: "Next", t0Ms: 240500, t1Ms: 241000 },
    ],
  };
  assert.deepEqual(toTimedTranscript(result, 241000), {
    text,
    segments: [
      {
        text: "Dr. Lee said, “It’s   fine!”",
        start_time: 0.15,
        end_time: 1.33,
        timed_spans: [
          { text_start: 0, text_end: 2, start_ms: 150, end_ms: 301 },
          { text_start: 4, text_end: 7, start_ms: 305, end_ms: 588 },
          { text_start: 8, text_end: 12, start_ms: 600, end_ms: 800 },
          { text_start: 15, text_end: 26, start_ms: 980, end_ms: 1330 },
        ],
      },
      {
        text: "Next?",
        start_time: 240.5,
        end_time: 241,
        timed_spans: [
          { text_start: 0, text_end: 4, start_ms: 240500, end_ms: 241000 },
        ],
      },
    ],
  });
});

test("counts source code points, not UTF-16 units, graphemes or folded letters", () => {
  const result = {
    ...complete,
    text: "𝄞 “Straße”, e\u0301 𐐀！  Naïve?",
    words: [
      { text: "STRASSE", t0Ms: 0, t1Ms: 410 },
      { text: "E\u0301", t0Ms: 410, t1Ms: 530 },
      { text: "𐐨", t0Ms: 600, t1Ms: 700 },
      { text: "NAÏVE", t0Ms: 800, t1Ms: 990 },
    ],
  };
  const { segments } = toTimedTranscript(result, 1000);
  assert.deepEqual(segments[0].timed_spans, [
    { text_start: 3, text_end: 9, start_ms: 0, end_ms: 410 },
    { text_start: 12, text_end: 14, start_ms: 410, end_ms: 530 },
    { text_start: 15, text_end: 16, start_ms: 600, end_ms: 700 },
  ]);
  assert.equal(segments[1].text, "Naïve?");
});

test("joins only the sentence ranges crossed by an indivisible timed word", () => {
  const result = {
    ...complete,
    text: "Are you sure? Yes. Great!",
    words: [
      { text: "Are you", t0Ms: 10, t1Ms: 270 },
      { text: "sure Yes", t0Ms: 290, t1Ms: 840 },
      { text: "Great", t0Ms: 910, t1Ms: 1230 },
    ],
  };
  const { segments } = toTimedTranscript(result, 1300);
  assert.deepEqual(
    segments.map((s) => s.text),
    ["Are you sure? Yes.", "Great!"],
  );
  assert.deepEqual(segments[0].timed_spans, [
    { text_start: 0, text_end: 7, start_ms: 10, end_ms: 270 },
    { text_start: 8, text_end: 17, start_ms: 290, end_ms: 840 },
  ]);
});

const first = { text: "One", t0Ms: 0, t1Ms: 300 };
const second = { text: "Two", t0Ms: 350, t1Ms: 610 };
const pair = { ...complete, text: "One! Two?", words: [first, second] };

test("rejects partial results, silence and incomplete or mismatched lexical coverage", () => {
  for (const change of [
    { aborted: true },
    { truncated: true },
    { timestampKind: "segment" },
    { words: [] },
    { text: "...", words: [{ text: ".", t0Ms: 0, t1Ms: 10 }] },
    { words: [first] },
    { text: "One!" },
    { text: "One! To?" },
    { text: "One! Two?\ud800" },
  ]) {
    assert.throws(() => toTimedTranscript({ ...pair, ...change }, 700));
  }
});

test("rejects missing, overlapping and out-of-bounds times without clamping", () => {
  for (const change of [
    { t0Ms: undefined },
    { t0Ms: 299 },
    { t0Ms: 350.5 },
    { t1Ms: 350 },
    { t1Ms: 349 },
    { t1Ms: NaN },
    { t1Ms: 701 },
  ]) {
    const words = [first, { ...second, ...change }];
    assert.throws(() => toTimedTranscript({ ...pair, words }, 700), /timing/);
  }
  const words = [{ ...first, t0Ms: -1 }, second];
  assert.throws(() => toTimedTranscript({ ...pair, words }, 700), /timing/);
  for (const duration of [0, NaN, Infinity]) {
    assert.throws(() => toTimedTranscript(pair, duration));
  }
});
