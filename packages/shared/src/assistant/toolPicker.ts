import { useState } from "react";
import type { AssistantController, View } from "./controller";
import { allTools, clientTools, serverTools, type Name } from "./domain";

export const labToolCopy: Record<Name, { title: string; description: string }> =
  {
    device_context: {
      title: "Read device details",
      description: "Get the platform, local time, time zone, and app language.",
    },
    read_context: {
      title: "Read current context",
      description:
        "Read the current sentence and, when available, the playback position.",
    },
    play: {
      title: "Play lesson audio",
      description: "Start playback at the current position.",
    },
    pause: {
      title: "Pause lesson audio",
      description: "Stop playback without losing your place.",
    },
    previous_sentence: {
      title: "Previous sentence",
      description: "Go back one sentence in the passage or transcript.",
    },
    next_sentence: {
      title: "Next sentence",
      description: "Move forward one sentence in the passage or transcript.",
    },
    seek: {
      title: "Jump to a time",
      description: "Move playback to a specific time in seconds.",
    },
    set_speed: {
      title: "Set playback speed",
      description: "Change the lesson playback rate (0.5–2×).",
    },
    repeat_segment: {
      title: "Replay a sentence",
      description: "Replay one timed sentence and stop at its end.",
    },
    lookup_word: {
      title: "Look up a word",
      description:
        "Find a dictionary definition for a word in the current sentence.",
    },
    save_word: {
      title: "Save a word",
      description:
        "Add a word from the current sentence to the lesson’s vocabulary.",
    },
    open_destination: {
      title: "Open a result",
      description: "Open the passage or study report returned by another tool.",
    },
    find_highlight: {
      title: "Find a highlight",
      description: "Find a passage in your synced Reading Review entries.",
    },
    recorded_study_time: {
      title: "Recorded study time",
      description: "Read the recorded study time for a date range.",
    },
    list_highlights: {
      title: "List saved highlights",
      description: "Read saved marks and their source locations.",
    },
    read_chapter: {
      title: "Read chapter text",
      description: "Read around a sentence or continue through a chapter.",
    },
    word_activity: {
      title: "Vocabulary history",
      description:
        "Read recent lookups or rank words by recorded lookup count.",
    },
    due_review_words: {
      title: "Words due for review",
      description: "Find words currently due and their source sentences.",
    },
    podcast_history: {
      title: "Podcast listening history",
      description: "Read past episodes and their last recorded positions.",
    },
    podcast_transcript: {
      title: "Read a podcast transcript",
      description:
        "Read timed lines for an episode, optionally near a position.",
    },
  };

const owners = [
  { label: "Front-end tools", names: clientTools },
  { label: "Back-end tools", names: serverTools },
];

const normalize = (text: string) =>
  text.toLowerCase().replace(/[_-]/g, " ").trim();

export type LabToolPickerProps = Pick<
  View,
  "state" | "actions" | "selected"
> & {
  controller: Pick<AssistantController, "setSelection">;
};

export function useLabToolPicker({
  state,
  actions,
  selected,
  controller,
}: LabToolPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const editable = state === "idle";
  const count = editable
    ? selected.length
    : actions.filter((name) => selected.includes(name)).length;
  const filtering = Boolean(query.trim());
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  const groups = open
    ? owners
        .map(({ label, names }) => {
          const tools = names.flatMap((name) => {
            const checked = selected.includes(name);
            const available = actions.includes(name);
            if (!editable && !(checked && available)) return [];
            const { title, description } = labToolCopy[name];
            const searchText = normalize(
              `${label} ${label.replace("-", "")} ${name} ${title} ${description}`,
            );
            if (!terms.every((term) => searchText.includes(term))) return [];
            const hint = available
              ? description
              : `${description} Unavailable in this scene.`;
            return [{ name, title, hint, checked }];
          });
          return { label, tools };
        })
        .filter((group) => group.tools.length > 0)
    : [];

  return {
    open,
    editable,
    filtering,
    query,
    setQuery,
    groups,
    summary: `${count} ${count === 1 ? "tool" : "tools"} selected`,
    allSelected: count === allTools.length,
    noneSelected: count === 0,
    selectAllLabel: filtering ? `Select all ${allTools.length}` : "Select all",
    selectNoneLabel: filtering
      ? `Deselect all ${allTools.length}`
      : "Select none",
    footer: editable
      ? "Connecting shares context and results for the selected tools with your provider."
      : "Disconnect to change the selection.",
    emptyText: filtering
      ? "No tools match your search."
      : "No tools are available in this session.",
    toggleOpen() {
      setOpen(!open);
      if (open) setQuery("");
    },
    toggle(name: Name) {
      if (!editable) return;
      controller.setSelection(
        selected.includes(name)
          ? selected.filter((n) => n !== name)
          : [...selected, name],
      );
    },
    selectAll() {
      controller.setSelection(allTools);
    },
    selectNone() {
      controller.setSelection([]);
    },
  };
}
