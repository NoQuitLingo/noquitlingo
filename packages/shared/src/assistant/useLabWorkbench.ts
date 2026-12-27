import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { authService } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import type { AssistantController, View } from "./controller";
import { allTools, clientTools, type Name } from "./domain";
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

type Chooser = "lesson" | "check";
export function useLabWorkbench(
  lesson: AssistantLesson,
  controller: AssistantController,
  state: View,
  notice: (message: string) => void,
) {
  const i18n = useI18n();
  const { t, formatter } = i18n;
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
  const checkTools = useMemo(
    () =>
      allTools.map((value) => ({
        value,
        label: t(`settings:liveAssistant.tools.${value}`),
      })),
    [t],
  );
  const title = t(`settings:liveAssistant.tools.${name}`);
  const check = describeLabCheck(i18n, name, draft, view, snapshot);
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
      if (work.current()) notice(t("settings:liveAssistant.lab.episodeFailed"));
    } finally {
      work.end();
    }
  };
  const run = async () => {
    if (!controller.get().selected.includes(name)) return;
    const { action } = describeLabCheck(
      i18n,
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
        notice(`${title}: ${describeLabFailure(name, outcome)}`);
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
      if (work.current()) notice(t("settings:liveAssistant.lab.toolFailed"));
    } finally {
      work.end();
    }
  };
  const vocabulary = () =>
    void lesson
      .toggleVocabulary()
      .catch(() => notice(t("settings:liveAssistant.lab.vocabularyFailed")));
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
    sentenceLabel: t("podcast:review.sentence", {
      number: formatter.formatNumber(sentenceNumber),
    }),
    load,
    run,
    vocabulary,
    selectTool,
    changeField,
    checkTools,
    toolLabel: t("settings:liveAssistant.lab.toolToTry", {
      total: formatter.formatNumber(allTools.length),
    }),
    description: t(`settings:liveAssistant.lab.descriptions.${name}`),
    inputHint:
      check.note ??
      (check.action && !check.fields.length
        ? t("settings:liveAssistant.lab.noInput")
        : undefined),
    runLabel:
      name === "save_word" && check.action?.name === "save_word"
        ? t("settings:liveAssistant.lab.saveWord", { word: check.action.word })
        : name === "find_highlight"
          ? t("settings:liveAssistant.lab.findHighlights")
          : title,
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
