import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { authService } from "@lumoralingo/api";
import type { AssistantController, View } from "./controller";
import { clientTools, type Name } from "./domain";
import { useClientCapabilities } from "../client-policy";
import { getClientCapabilitiesSnapshot } from "../client-policy/runtime";
import { liveAssistantFeature } from "./useLiveAssistantModels";
import type { AssistantLesson } from "./lesson";
import {
  describeLabCheck,
  describeLabFailure,
  describeLabResult,
  type FieldKey,
  type LabDraft,
} from "./manualChecks";
import { labToolCopy } from "./toolPicker";

type Chooser = "lesson" | "check";
const runLabels: Partial<Record<Name, string>> = {
  find_highlight: "Find highlights",
  recorded_study_time: "Show study time",
  previous_sentence: "Go to previous sentence",
  next_sentence: "Go to next sentence",
  device_context: "Show device details",
};
export function useLabWorkbench(
  lesson: AssistantLesson,
  controller: AssistantController,
  state: View,
  notice: (message: string) => void,
) {
  const view = useSyncExternalStore(lesson.subscribe, lesson.get);
  const caps = useClientCapabilities();
  const surface = liveAssistantFeature(caps)?.surface;
  const [chooser, setChooser] = useState<Chooser | null>(null);
  const [checks, setChecks] = useState(false);
  const [name, setName] = useState<Name>("find_highlight");
  const [draft, setDraft] = useState<LabDraft>({});
  const [result, setResult] = useState<{
    text: string;
    canOpen: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const snapshot = lesson.readContext().snapshot;
  // A playback clock tick alone must not publish a new model turn.
  const sceneKey = [
    snapshot.scene,
    snapshot.source_id,
    snapshot.actions.join(","),
  ].join(":");
  useEffect(() => controller.refreshScene(), [controller, sceneKey]);
  const idle = state.state === "idle";
  useEffect(() => {
    setBusy(false);
    if (!idle) {
      setChooser(null);
      setChecks(false);
      setResult(null);
      setDraft({});
    }
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [idle, lesson]);
  const selectTool = (next: Name) => {
    setName(next);
    setDraft({});
    setResult(null);
    setChooser(null);
  };
  const changeField = (key: FieldKey, value: string) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setResult(null);
  };
  const check = describeLabCheck(name, draft, view, snapshot);
  const enabled = state.selected.includes(name);
  const begin = () => {
    if (controller.get().state !== "idle" || pending.current) return null;
    const abort = new AbortController();
    pending.current = abort;
    setBusy(true);
    const guard = authService.captureRuntimeGuard();
    return {
      signal: abort.signal,
      current: () =>
        !abort.signal.aborted && guard() && controller.get().state === "idle",
      end: () => {
        if (pending.current === abort) {
          pending.current = null;
          setBusy(false);
        }
      },
    };
  };
  const load = async (id: number) => {
    const work = begin();
    if (!work) return;
    try {
      await lesson.loadEpisode(id, work);
      if (work.current()) {
        setChooser(null);
        setResult(null);
        setDraft({});
      }
    } catch {
      if (work.current())
        notice(
          "This episode couldn’t be opened. Choose another episode with a timed transcript.",
        );
    } finally {
      work.end();
    }
  };
  const run = async () => {
    if (!controller.get().selected.includes(name)) return;
    const { action } = describeLabCheck(
      name,
      draft,
      lesson.get(),
      lesson.readContext().snapshot,
    );
    if (!action) return;
    const work = begin();
    if (!work) return;
    setResult(null);
    try {
      const outcome = await controller.runLocally(
        action,
        getClientCapabilitiesSnapshot() === caps ? surface : undefined,
      );
      if (!work.current()) return;
      if (outcome.status !== "succeeded") {
        notice(
          `${labToolCopy[name].title}: ${describeLabFailure(name, outcome)}`,
        );
        return;
      }
      const d = outcome.data;
      setResult({
        text: [
          describeLabResult(d),
          "next_cursor" in d && d.next_cursor
            ? `Continuation: ${d.next_cursor}`
            : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
        canOpen:
          d.name === "recorded_study_time" ||
          (d.name === "find_highlight" && d.entries.length > 0),
      });
    } catch {
      if (work.current())
        notice(
          "The tool could not finish. Check its requirements and try again.",
        );
    } finally {
      work.end();
    }
  };
  const vocabulary = () =>
    void lesson
      .toggleVocabulary()
      .catch(() => notice("Could not load this lesson’s vocabulary."));
  const sentence = view.reader
    ? view.reader.sentences[view.reader.index]
    : view.lesson?.segments[view.index]?.text;
  const sentenceNumber = view.reader
    ? view.reader.index + 1
    : (view.lesson?.segments[view.index]?.index ?? 0) + 1;
  return {
    view,
    idle,
    busy,
    checks,
    chooser,
    name,
    result,
    check,
    enabled,
    sentence,
    sentenceNumber,
    load,
    run,
    vocabulary,
    selectTool,
    changeField,
    title: labToolCopy[name].title,
    description: labToolCopy[name].description,
    inputHint:
      check.note ??
      (check.action && !check.fields.length ? "No input needed." : undefined),
    runLabel:
      name === "save_word" && check.action?.name === "save_word"
        ? `Save “${check.action.word}” to lesson vocabulary`
        : (runLabels[name] ?? labToolCopy[name].title),
    canRun:
      idle &&
      enabled &&
      !busy &&
      !!check.action &&
      (!!surface || clientTools.includes(name)),
    lobby: snapshot.scene === "lobby",
    toggleChooser: (at: Chooser) =>
      setChooser((prev) => (prev === at ? null : at)),
    toggleChecks: () => {
      setChecks(!checks);
      if (chooser === "check") setChooser(null);
    },
    back: () => lesson.backToLesson(),
    enable: () => controller.setSelection([...controller.get().selected, name]),
  };
}
export type LabWorkbench = ReturnType<typeof useLabWorkbench>;
