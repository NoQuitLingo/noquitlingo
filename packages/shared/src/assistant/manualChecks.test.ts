import { expect, it } from "vitest";
import { allTools, type Snapshot, type Target } from "./domain";
import type { LessonView } from "./lesson";
import { createI18nRuntime } from "@lumoralingo/i18n";
import { describeLabCheck as buildCheck } from "./manualChecks";

const runtime = await createI18nRuntime({ locale: "en-US" });
const describeLabCheck = buildCheck.bind(null, {
  t: runtime.t.bind(runtime),
  formatter: runtime.formatter,
});

const source_id = "podcast:42",
  segment = {
    source_id,
    revision: "r1",
    index: 0,
    start_sec: 0,
    end_sec: 4,
    text: "The lantern glows.",
  };
const view: LessonView = {
  lesson: {
    learningLanguage: "en",
    id: 42,
    source: source_id,
    title: "Lights",
    revision: "r1",
    audio: "",
    segments: [segment],
    resume: 0,
  },
  reader: null,
  statistics: null,
  index: 0,
  transport: {
    ready: true,
    playing: false,
    position: 1,
    duration: 80,
    speed: 1,
  },
  definition: null,
  vocabulary: null,
  destinations: [],
};
const snapshot: Snapshot = {
  learning_language: "en",
  revision: 0,
  observed_ms: 0,
  timezone: "UTC",
  scene: "listening",
  source_id,
  sentence: segment.text,
  selection: null,
  player: { source_id, playing: false, position_sec: 1, speed: 1, segment },
  actions: allTools,
};

it("uses playback units and the actual sentence instead of dispatching arbitrary text", () => {
  expect(
    describeLabCheck("seek", { value: "25.5" }, view, snapshot).action,
  ).toEqual({ name: "seek", source_id, position_sec: 25.5 });
  expect(
    describeLabCheck("seek", { value: "81" }, view, snapshot).action,
  ).toBeUndefined();
  expect(
    describeLabCheck("set_speed", { value: "1.5" }, view, snapshot).action,
  ).toEqual({ name: "set_speed", source_id, speed: 1.5 });
  expect(describeLabCheck("repeat_segment", {}, view, snapshot).action).toEqual(
    { name: "repeat_segment", segment },
  );
  expect(
    describeLabCheck("previous_sentence", {}, view, snapshot).action,
  ).toBeUndefined();
  expect(
    describeLabCheck("lookup_word", { value: "absent" }, view, snapshot).action,
  ).toBeUndefined();
});

it("translates a local calendar preset and rejects impossible or reversed custom dates", () => {
  const now = new Date(2026, 2, 3, 12);
  expect(
    describeLabCheck(
      "recorded_study_time",
      { value: "week" },
      view,
      snapshot,
      now,
    ).action,
  ).toEqual({
    name: "recorded_study_time",
    start_date: "2026-02-25",
    end_date: "2026-03-03",
    timezone: "UTC",
  });
  for (const [start, end] of [
    ["2026-02-30", "2026-03-01"],
    ["2026-03-03", "2026-03-01"],
    ["2026-02-01", "2026-03-04"],
  ])
    expect(
      describeLabCheck(
        "recorded_study_time",
        { value: "custom", start, end },
        view,
        snapshot,
        now,
      ).action,
    ).toBeUndefined();
});

it("opens the chosen returned target, not an implicit last result", () => {
  const targets: Target[] = [
    {
      kind: "passage",
      source_id: "epub:one",
      revision: "r",
      sentence_index: 2,
      quote: "Harbor lights",
    },
    {
      kind: "statistics",
      start_date: "2026-03-03",
      end_date: "2026-03-03",
      timezone: "UTC",
    },
  ];
  expect(describeLabCheck("open_destination", {}, view, snapshot).next).toBe(
    "find_highlight",
  );
  const withTargets = { ...view, destinations: targets };
  const form = describeLabCheck("open_destination", {}, withTargets, snapshot);
  expect(form.action).toBeUndefined();
  const field = form.fields[0];
  if (field.kind !== "choice") throw Error("Expected a result picker");
  const value = field.options.find((o) =>
    o.label.includes("Harbor lights"),
  )!.value;
  expect(
    describeLabCheck("open_destination", { value }, withTargets, snapshot)
      .action,
  ).toEqual({ name: "open_destination", target: targets[0] });
  expect(
    describeLabCheck(
      "open_destination",
      { value },
      { ...view, destinations: [targets[1]] },
      snapshot,
    ).action,
  ).toBeUndefined();
});
