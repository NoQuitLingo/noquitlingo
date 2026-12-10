import {
  allTools,
  type Call,
  type Data,
  type Name,
  type Outcome,
  type Snapshot,
  type Target,
} from "./domain";
import { sentenceWords, type LessonView } from "./lesson";
import { labToolCopy } from "./toolPicker";

type Option = { value: string; label: string };
export const labCheckTools = allTools.map((value) => ({
  value,
  label: labToolCopy[value].title,
}));
export type FieldKey = "value" | "start" | "end";
export type LabDraft = Partial<Record<FieldKey, string>>;
export type LabCheckField = { key: FieldKey; label: string; value: string } & (
  | { kind: "choice"; options: Option[] }
  | {
      kind: "text" | "seconds" | "date";
      placeholder?: string;
      maxLength?: number;
    }
);
type Check = {
  fields: LabCheckField[];
  action?: Call["action"];
  reason?: string;
  next?: "episodes" | "back" | "find_highlight";
  note?: string;
};
const choice = (
  label: string,
  value: string,
  options: Option[],
): LabCheckField => ({ key: "value", kind: "choice", label, value, options });
const day = (date: Date, offset = 0) => {
  const d = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + offset,
  );
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const utcDay = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(+d) && d.toISOString().startsWith(value)
    ? +d / 86400000
    : NaN;
};
const targetKey = (t: Target) =>
  t.kind === "statistics"
    ? JSON.stringify([t.kind, t.start_date, t.end_date, t.timezone])
    : JSON.stringify([
        t.kind,
        t.source_id,
        t.revision,
        t.sentence_index,
        t.quote,
      ]);
const targetLabel = (t: Target) =>
  t.kind === "statistics"
    ? `Study time · ${t.start_date} – ${t.end_date}`
    : `Sentence ${t.sentence_index + 1} · ${t.quote}`;

/** Build only an action the current scene understands. Opening a form never executes it. */
export function describeLabCheck(
  name: Name,
  draft: LabDraft,
  view: LessonView,
  snapshot: Snapshot,
  now = new Date(),
): Check {
  const fields: LabCheckField[] = [];
  if (!snapshot.actions.includes(name)) {
    const needsPlayer = [
      "play",
      "pause",
      "set_speed",
      "seek",
      "repeat_segment",
    ].some((n) => n === name);
    if (view.lesson && (view.reader || view.statistics))
      return {
        fields,
        reason: "This tool needs the podcast lesson on screen.",
        next: "back",
      };
    if (needsPlayer && snapshot.scene === "listening")
      return {
        fields,
        reason:
          "Waiting for lesson audio. If it doesn’t load, choose another episode.",
        next: "episodes",
      };
    return {
      fields,
      reason: needsPlayer
        ? "Open a podcast episode with a transcript to use its player."
        : name === "save_word"
          ? "Open a podcast lesson to save a word from its transcript."
          : "Open a podcast lesson or a saved passage to work with its sentences.",
      next: "episodes",
    };
  }
  const source_id = snapshot.source_id ?? "";
  switch (name) {
    case "device_context":
    case "read_context":
      return { fields, action: { name } };
    case "play":
    case "pause":
      return { fields, action: { name, source_id } };
    case "next_sentence":
    case "previous_sentence": {
      const index = view.reader?.index ?? view.index,
        length =
          view.reader?.sentences.length ?? view.lesson?.segments.length ?? 0;
      if (name === "previous_sentence" && index <= 0)
        return {
          fields,
          reason: "You’re at the first sentence. Try Next sentence first.",
        };
      if (name === "next_sentence" && index >= length - 1)
        return {
          fields,
          reason:
            "You’re at the last sentence. Try Previous sentence or another lesson.",
        };
      return { fields, action: { name, source_id } };
    }
    case "repeat_segment": {
      const segment = snapshot.player?.segment;
      return segment && segment.end_sec - segment.start_sec <= 30
        ? { fields, action: { name, segment }, note: segment.text }
        : {
            fields,
            reason:
              "Move playback into a timed sentence of 30 seconds or less.",
          };
    }
    case "set_speed": {
      const speeds = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
      const value = draft.value ?? "1.25";
      fields.push(
        choice(
          "Playback speed",
          value,
          speeds.map((n) => ({ value: String(n), label: `${n}×` })),
        ),
      );
      return {
        fields,
        action: speeds.includes(Number(value))
          ? { name, source_id, speed: Number(value) }
          : undefined,
      };
    }
    case "seek": {
      const max = Math.min(604800, Math.floor(view.transport?.duration ?? 0));
      const value = draft.value ?? String(Math.min(30, max));
      fields.push({
        key: "value",
        kind: "seconds",
        label: `Position in seconds (0–${max})`,
        value,
        placeholder: "e.g. 30",
      });
      return /^\d+(?:\.\d+)?$/.test(value.trim()) && Number(value) <= max
        ? { fields, action: { name, source_id, position_sec: Number(value) } }
        : { fields, reason: `Enter a time between 0 and ${max} seconds.` };
    }
    case "save_word":
    case "lookup_word": {
      const note = snapshot.sentence ?? "";
      const words = sentenceWords(note).filter((w) => w.length <= 96);
      const value = words.includes(draft.value ?? "") ? draft.value! : "";
      fields.push(
        choice("Word from this sentence", value, [
          { value: "", label: "Choose a word…" },
          ...words.map((w) => ({ value: w, label: w })),
        ]),
      );
      return {
        fields,
        note,
        action: value ? { name, source_id, word: value } : undefined,
        reason: !words.length
          ? "This sentence has no selectable words."
          : undefined,
      };
    }
    case "find_highlight": {
      const value = draft.value ?? "";
      fields.push({
        key: "value",
        kind: "text",
        label: "Word or phrase (optional)",
        value,
        placeholder: "e.g. lantern",
        maxLength: 96,
      });
      return {
        fields,
        note: "Leave blank to browse your synced highlights.",
        action: { name, query: value.trim() },
      };
    }
    case "recorded_study_time": {
      const range = draft.value ?? "today",
        end = day(now, range === "yesterday" ? -1 : 0),
        start = day(
          now,
          range === "week"
            ? -6
            : range === "month"
              ? -29
              : range === "yesterday"
                ? -1
                : 0,
        );
      fields.push(
        choice("Date range", range, [
          { value: "today", label: "Today" },
          { value: "yesterday", label: "Yesterday" },
          { value: "week", label: "Last 7 days" },
          { value: "month", label: "Last 30 days" },
          { value: "custom", label: "Custom dates" },
        ]),
      );
      const start_date = range === "custom" ? (draft.start ?? start) : start,
        end_date = range === "custom" ? (draft.end ?? end) : end;
      if (range === "custom")
        fields.push(
          {
            key: "start",
            kind: "date",
            label: "Start date (YYYY-MM-DD)",
            value: start_date,
          },
          {
            key: "end",
            kind: "date",
            label: "End date (YYYY-MM-DD)",
            value: end_date,
          },
        );
      const a = utcDay(start_date),
        b = utcDay(end_date),
        today = utcDay(day(now));
      return a <= b && b <= today && b - a <= 30 && today - a < 365
        ? {
            fields,
            action: { name, start_date, end_date, timezone: snapshot.timezone },
          }
        : {
            fields,
            reason:
              "Choose up to 31 consecutive days within the past year, ending no later than today.",
          };
    }
    case "open_destination": {
      if (!view.destinations.length)
        return {
          fields,
          reason:
            "Find a highlight or check recorded study time first. The result gives you a passage or report to open.",
          next: "find_highlight",
        };
      const options = view.destinations.map((t) => ({
        value: targetKey(t),
        label: targetLabel(t),
      }));
      const value =
        draft.value ?? (options.length === 1 ? options[0].value : "");
      const target = view.destinations.find((t) => targetKey(t) === value);
      fields.push(
        choice("Passage or report", target ? value : "", [
          { value: "", label: "Choose a result…" },
          ...options,
        ]),
      );
      return { fields, action: target ? { name, target } : undefined };
    }
  }
}

export function describeLabFailure(
  name: Name,
  failure: Exclude<Outcome, { status: "succeeded" }>,
): string {
  switch (failure.code) {
    case "unconfirmed":
      return name === "save_word"
        ? "The save couldn’t be confirmed. Check the lesson’s vocabulary before trying again."
        : "The tool didn’t confirm its result.";
    case "not_available":
      return name === "lookup_word"
        ? "No definition was available from a ready dictionary."
        : "This tool couldn’t get the data it needs right now.";
    case "target_changed":
      return "The lesson or result changed. Choose it again.";
    case "invalid_arguments":
      return "The tool didn’t accept this input. Check the values and try again.";
    case "not_admitted":
      return "Enable the tool and check that its required screen is open.";
    case "cancelled":
    case "scope_retired":
      return "The check was cancelled.";
    case "capacity":
      return "The tool is busy. Try again later.";
    case "deadline":
      return "The tool didn’t finish in time.";
  }
}

export function describeLabResult(d: Data): string {
  switch (d.name) {
    case "find_highlight":
      return d.entries.length
        ? `${d.entries.length} ${d.entries.length === 1 ? "highlight" : "highlights"} found${d.coverage === "partial" ? " in this page of results" : ""}.`
        : "No matching passages. Try another word or leave the search blank.";
    case "recorded_study_time":
      return `${Math.floor(d.recorded_seconds / 60)} min ${d.recorded_seconds % 60} s recorded · ${d.target.start_date} – ${d.target.end_date}`;
    case "device_context":
      return `${d.platform} · ${d.local_time} · ${d.timezone} · ${d.language}`;
    case "read_context":
      return [
        d.snapshot.scene,
        d.snapshot.sentence ?? "No sentence on screen.",
        ...(d.snapshot.player
          ? [
              `${d.snapshot.player.playing ? "Playing" : "Paused"} at ${d.snapshot.player.position_sec.toFixed(1)} seconds.`,
            ]
          : []),
      ].join(" · ");
    case "open_destination":
      return `Opened ${targetLabel(d.target)}`;
    case "seek":
      return `Playback position: ${d.position_sec.toFixed(1)} seconds.`;
    case "set_speed":
      return `Playback speed: ${d.applied_speed}×.`;
    case "play":
    case "pause":
      return `${d.playing ? "Playing" : "Paused"} at ${d.position_sec.toFixed(1)} seconds.`;
    case "previous_sentence":
    case "next_sentence":
      return targetLabel(d.target);
    case "repeat_segment":
      return `Replayed “${d.segment.text}” at ${d.applied_speed}×.`;
    case "lookup_word":
      return `${d.word}: ${d.definition}`;
    case "save_word":
      return `“${d.word}” is in this lesson’s vocabulary.`;
  }
}
