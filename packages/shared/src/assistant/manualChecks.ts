import {
  type Call,
  type Data,
  type Name,
  type Outcome,
  type Snapshot,
  type Target,
} from "./domain";
import { sentenceWords, type LessonView } from "./lesson";
import type { I18nRuntime } from "@noquitlingo/i18n";

type Option = { value: string; label: string };
export type FieldKey = "value" | "start" | "end" | "cursor";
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
  { t, formatter }: Pick<I18nRuntime, "t" | "formatter">,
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
        reason: t("settings:liveAssistant.lab.needsLesson"),
        next: "back",
      };
    if (needsPlayer && snapshot.scene === "listening")
      return {
        fields,
        reason: t("player:status.loadingAudio"),
        next: "episodes",
      };
    return {
      fields,
      reason: needsPlayer
        ? t("settings:liveAssistant.lab.needsPlayer")
        : name === "save_word"
          ? t("settings:liveAssistant.lab.needsTranscript")
          : t("settings:liveAssistant.lab.needsText"),
      next: "episodes",
    };
  }
  const learning_language = snapshot.learning_language;
  const source_id = snapshot.source_id ?? "";
  const text = (
    key: FieldKey,
    label: string,
    fallback = "",
    maxLength = 256,
  ) => {
    const value = draft[key] ?? fallback;
    fields.push({ key, kind: "text", label, value, maxLength });
    return value.trim();
  };
  const page = () =>
    text("cursor", t("settings:liveAssistant.lab.continuation"), "", 512) ||
    undefined;
  switch (name) {
    case "list_highlights": {
      const query = text(
        "value",
        t("settings:liveAssistant.lab.query"),
        "",
        96,
      );
      const source_id =
        text("start", t("settings:liveAssistant.lab.chapterOptional")) ||
        undefined;
      return {
        fields,
        action: learning_language
          ? { name, learning_language, query, source_id, cursor: page() }
          : undefined,
      };
    }
    case "read_chapter": {
      const source_id = text(
        "value",
        t("settings:liveAssistant.lab.chapter"),
        view.reader?.source,
      );
      const mode = draft.start ?? "sentences";
      fields.push({
        ...choice(t("settings:liveAssistant.lab.chapterView"), mode, [
          {
            value: "sentences",
            label: t("learning:sentenceStudy.completed.sentences"),
          },
          {
            value: "full_text",
            label: t("settings:liveAssistant.lab.fullText"),
          },
        ]),
        key: "start",
      });
      const around =
        mode === "sentences"
          ? text("end", t("settings:liveAssistant.lab.around"), "", 9)
          : "";
      const cursor = page();
      return {
        fields,
        action:
          source_id && (!around || /^\d+$/.test(around))
            ? {
                name,
                source_id,
                view: mode === "full_text" ? mode : "sentences",
                cursor,
                around_sentence: around ? Number(around) : undefined,
              }
            : undefined,
      };
    }
    case "word_activity": {
      const order = draft.value === "most_clicked" ? "most_clicked" : "recent";
      fields.push(
        choice(t("settings:liveAssistant.lab.order"), order, [
          { value: "recent", label: t("settings:liveAssistant.lab.lookups") },
          {
            value: "most_clicked",
            label: t("settings:liveAssistant.lab.most"),
          },
        ]),
      );
      const source_id =
        text("start", t("settings:liveAssistant.lab.sourceOptional")) ||
        undefined;
      return {
        fields,
        action: learning_language
          ? { name, learning_language, order, source_id, cursor: page() }
          : undefined,
      };
    }
    case "due_review_words": {
      const source_id =
        text("value", t("settings:liveAssistant.lab.chapterOptional")) ||
        undefined;
      return {
        fields,
        action: learning_language
          ? { name, learning_language, source_id, cursor: page() }
          : undefined,
      };
    }
    case "podcast_history":
      return { fields, action: { name, cursor: page() } };
    case "podcast_transcript": {
      const episode = text(
        "value",
        t("settings:liveAssistant.lab.episodeId"),
        view.lesson ? String(view.lesson.id) : "",
        10,
      );
      const position = text(
        "start",
        t("settings:liveAssistant.lab.positionOptional"),
        "",
        12,
      );
      const cursor = page();
      return {
        fields,
        action:
          /^\d+$/.test(episode) &&
          Number(episode) > 0 &&
          Number(episode) <= 2147483647 &&
          (!position ||
            (/^\d+(?:\.\d+)?$/.test(position) && Number(position) <= 604800))
            ? {
                name,
                episode_id: Number(episode),
                position_sec: position ? Number(position) : undefined,
                cursor,
              }
            : undefined,
      };
    }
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
          reason: t("settings:liveAssistant.lab.first"),
        };
      if (name === "next_sentence" && index >= length - 1)
        return {
          fields,
          reason: t("settings:liveAssistant.lab.last"),
        };
      return { fields, action: { name, source_id } };
    }
    case "repeat_segment": {
      const segment = snapshot.player?.segment;
      return segment && segment.end_sec - segment.start_sec <= 30
        ? { fields, action: { name, segment }, note: segment.text }
        : {
            fields,
            reason: t("settings:liveAssistant.lab.shortSegment"),
          };
    }
    case "set_speed": {
      const speeds = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
      const value = draft.value ?? "1.25";
      fields.push(
        choice(
          t("player:hotkeys.playbackSpeed"),
          value,
          speeds.map((n) => ({
            value: String(n),
            label: t("player:basket.rate", { rate: formatter.formatNumber(n) }),
          })),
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
        label: t("settings:liveAssistant.lab.position", {
          max: formatter.formatNumber(max),
        }),
        value,
        placeholder: t("settings:liveAssistant.lab.example", { value: "30" }),
      });
      return /^\d+(?:\.\d+)?$/.test(value.trim()) && Number(value) <= max
        ? { fields, action: { name, source_id, position_sec: Number(value) } }
        : { fields, reason: `Enter a time between 0 and ${max} seconds.` };
    }
    case "save_word":
    case "lookup_word": {
      const note = snapshot.sentence ?? "";
      const words = learning_language
        ? sentenceWords(note, learning_language).filter((w) => w.length <= 96)
        : [];
      const value = words.includes(draft.value ?? "") ? draft.value! : "";
      fields.push(
        choice(t("settings:liveAssistant.lab.sentenceWord"), value, [
          { value: "", label: t("settings:liveAssistant.lab.chooseWord") },
          ...words.map((w) => ({ value: w, label: w })),
        ]),
      );
      return {
        fields,
        note,
        action:
          value && learning_language
            ? { name, learning_language, source_id, word: value }
            : undefined,
        reason: !words.length
          ? t("settings:liveAssistant.lab.noSelectableWords")
          : undefined,
      };
    }
    case "find_highlight": {
      const value = draft.value ?? "";
      fields.push({
        key: "value",
        kind: "text",
        label: t("settings:liveAssistant.lab.query"),
        value,
        placeholder: t("settings:liveAssistant.lab.example", {
          value: "lantern",
        }),
        maxLength: 96,
      });
      return {
        fields,
        note: t("settings:liveAssistant.lab.blankQuery"),
        action: learning_language
          ? { name, learning_language, query: value.trim() }
          : undefined,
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
        choice(t("settings:liveAssistant.lab.range"), range, [
          { value: "today", label: t("learning:performance.memory.today") },
          {
            value: "yesterday",
            label: t("settings:liveAssistant.lab.yesterday"),
          },
          {
            value: "week",
            label: t("settings:liveAssistant.lab.lastDays", {
              days: formatter.formatNumber(7),
            }),
          },
          {
            value: "month",
            label: t("settings:liveAssistant.lab.lastDays", {
              days: formatter.formatNumber(30),
            }),
          },
          { value: "custom", label: t("settings:liveAssistant.lab.custom") },
        ]),
      );
      const start_date = range === "custom" ? (draft.start ?? start) : start,
        end_date = range === "custom" ? (draft.end ?? end) : end;
      if (range === "custom")
        fields.push(
          {
            key: "start",
            kind: "date",
            label: t("settings:liveAssistant.lab.start"),
            value: start_date,
          },
          {
            key: "end",
            kind: "date",
            label: t("settings:liveAssistant.lab.end"),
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
            reason: t("settings:liveAssistant.lab.dateLimit"),
          };
    }
    case "open_destination": {
      if (!view.destinations.length)
        return {
          fields,
          reason: t("settings:liveAssistant.lab.needsResult"),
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
        choice(
          t("settings:liveAssistant.lab.destination"),
          target ? value : "",
          [
            { value: "", label: t("settings:liveAssistant.lab.chooseResult") },
            ...options,
          ],
        ),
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
    case "list_highlights":
      return d.entries.length
        ? d.entries
            .map(
              (row) =>
                `${row.location.chapter_title} · ${row.text}${row.sentence ? `\n${row.sentence}` : ""}`,
            )
            .join("\n\n")
        : "No matching saved highlights.";
    case "read_chapter":
      return [
        d.location.chapter_title,
        ...d.entries.map((row) => row.text),
      ].join("\n\n");
    case "word_activity":
      return d.entries.length
        ? d.entries
            .map(
              (row) =>
                `${row.word} · ${d.order === "most_clicked" ? row.lookup_count : row.last_looked_up_at}`,
            )
            .join("\n")
        : "No recorded vocabulary lookups.";
    case "due_review_words":
      return d.entries.length
        ? d.entries
            .map(
              (row) =>
                `${row.word} · ${row.location.chapter_title}\n${row.sentence}`,
            )
            .join("\n\n")
        : "No words currently due.";
    case "podcast_history":
      return d.entries.length
        ? d.entries
            .map(
              (row) =>
                `${row.episode_title} · ${row.feed_title} · ${row.position_sec.toFixed(1)} s${row.is_finished ? " · Finished" : ""}`,
            )
            .join("\n")
        : "No recorded listening history.";
    case "podcast_transcript":
      return d.available
        ? d.entries
            .map(
              (row) =>
                `${row.start_sec.toFixed(1)}–${row.end_sec.toFixed(1)} s · ${row.text}`,
            )
            .join("\n\n")
        : "This episode has no timed transcript.";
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
