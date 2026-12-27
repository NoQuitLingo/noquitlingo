import {
  DEFAULT_LEARNING_LANGUAGE,
  isLearningLanguage,
  type LearningLanguage,
} from "@noquitlingo/language-core";
import type {
  StandaloneLookupExplainRequest,
  StandaloneLookupExplainResponse,
} from "@noquitlingo/api";
import type {
  DictionaryLookupOwner,
  DictionaryLookupState,
} from "./dictionaryLookupReader";
import {
  prepareStandaloneLookup,
  shouldLookupStandaloneDictionaries,
  type StandaloneLookupMode,
} from "./standaloneLookup";

export type StandaloneLookupAccess = "online" | "offline" | "guest";
type Stage = StandaloneLookupExplainResponse["stage"];
export interface StandaloneLookupState {
  epoch: number;
  text: string;
  mode: StandaloneLookupMode;
  requestedMode: StandaloneLookupMode;
  access: StandaloneLookupAccess;
  validation: "empty" | "too-long" | null;
  dictionary: DictionaryLookupState;
  brief: string | null;
  detail: string | null;
  briefComplete: boolean;
  detailComplete: boolean;
  pendingStage: Stage | null;
  explanationError: unknown;
  explanationErrorStage: Stage | null;
}
export interface StandaloneLookupDependencies {
  access(): StandaloneLookupAccess;
  canExplain?(): boolean;
  learningLanguage?(): string | null | undefined;
  explanationLocale(): StandaloneLookupExplainRequest["explanation_locale"];
  captureLocalGuard(): () => boolean;
  captureRemoteGuard(): () => boolean;
  observeDictionary(options: {
    text: string;
    learningLanguage: LearningLanguage;
    remote: boolean;
    onChange(state: DictionaryLookupState): void;
    onRetired(): void;
  }): DictionaryLookupOwner;
  explain(
    payload: StandaloneLookupExplainRequest,
    signal: AbortSignal,
    onChunk: (text: string) => void,
  ): Promise<StandaloneLookupExplainResponse>;
}

/** A single in-memory lookup lifetime. No storage, history, prefetch or retries. */
export function createStandaloneLookupSession(
  deps: StandaloneLookupDependencies,
) {
  const canExplain = () => deps.canExplain?.() !== false;
  let epoch = 0;
  let localAdmission = deps.captureLocalGuard();
  const empty = (): StandaloneLookupState => ({
    epoch,
    text: "",
    mode: "dictionary",
    requestedMode: "dictionary",
    access: deps.access(),
    validation: null,
    dictionary: { data: null, pending: false },
    brief: null,
    detail: null,
    briefComplete: false,
    detailComplete: false,
    pendingStage: null,
    explanationError: null,
    explanationErrorStage: null,
  });
  let state = empty();
  const listeners = new Set<() => void>();
  type Owner = {
    text: string;
    learningLanguage: LearningLanguage;
    localCurrent: () => boolean;
    remoteCurrent?: () => boolean;
    dictionary?: DictionaryLookupOwner;
    remoteDictionary: boolean;
    detailRequested: boolean;
    controller?: AbortController;
    request: number;
  };
  let active: Owner | undefined;
  const publish = (patch: Partial<StandaloneLookupState>) => {
    state = { ...state, ...patch, access: deps.access() };
    listeners.forEach((listener) => listener());
  };
  const current = (owner: Owner) => active === owner && owner.localCurrent();
  const cancelAI = (owner: Owner) => {
    owner.request++;
    owner.controller?.abort();
    owner.controller = undefined;
  };
  function stop() {
    const previous = active;
    active = undefined;
    if (previous) {
      cancelAI(previous);
      previous.dictionary?.dispose();
    }
  }
  function reset() {
    stop();
    epoch++;
    localAdmission = deps.captureLocalGuard();
    state = empty();
    listeners.forEach((listener) => listener());
  }
  function dictionaries(owner: Owner, remote: boolean) {
    owner.dictionary?.dispose();
    owner.dictionary = undefined;
    owner.remoteDictionary = false;
    if (!shouldLookupStandaloneDictionaries(owner.text)) return;
    owner.remoteDictionary = remote;
    const observer = deps.observeDictionary({
      text: owner.text,
      learningLanguage: owner.learningLanguage,
      remote,
      onChange: (dictionary) => {
        if (current(owner)) publish({ dictionary });
      },
      onRetired: () => {
        if (active !== owner) return;
        if (!owner.localCurrent()) reset();
        else accessChanged();
      },
    });
    if (active === owner) owner.dictionary = observer;
    else observer.dispose();
  }
  function accessChanged() {
    if (!localAdmission()) {
      reset();
      return;
    }
    const owner = active;
    if (!owner) {
      publish({});
      return;
    }
    if (!owner.localCurrent()) {
      reset();
      return;
    }
    if (state.mode === "explain" && !canExplain()) {
      cancelAI(owner);
      publish({
        mode: "dictionary",
        pendingStage: null,
        brief: null,
        detail: null,
        briefComplete: false,
        detailComplete: false,
        explanationError: null,
        explanationErrorStage: null,
      });
    }
    const withdrawn = owner.remoteCurrent && !owner.remoteCurrent();
    if (deps.access() !== "online" || withdrawn) {
      cancelAI(owner);
      owner.remoteCurrent = undefined;
      const retained = state.dictionary.data;
      const localSources = retained?.sources.filter(
        (source) =>
          source.source?.origin === "device" ||
          source.sourceId.startsWith("device:"),
      );
      publish({
        mode: state.briefComplete && !withdrawn ? state.mode : "dictionary",
        pendingStage: null,
        explanationError: null,
        explanationErrorStage: null,
        dictionary: {
          ...state.dictionary,
          data: retained
            ? {
                ...retained,
                sources: localSources ?? [],
                found: Boolean(localSources?.some((source) => source.found)),
              }
            : null,
        },
        brief: !withdrawn && state.briefComplete ? state.brief : null,
        detail: !withdrawn && state.detailComplete ? state.detail : null,
        briefComplete: !withdrawn && state.briefComplete,
        detailComplete: !withdrawn && state.detailComplete,
      });
      if (owner.remoteDictionary || withdrawn) dictionaries(owner, false);
    } else {
      // Regaining connectivity/authority updates controls only. It never sends
      // an old selection again; the learner must explicitly request assistance.
      publish({});
    }
  }
  function explain(stage: Stage) {
    const owner = active;
    if (
      !owner ||
      !current(owner) ||
      state.requestedMode !== "explain" ||
      state.pendingStage === stage
    )
      return;
    if (deps.access() !== "online" || !canExplain()) {
      accessChanged();
      return;
    }
    if (stage === "detail" && !state.briefComplete) return;
    owner.remoteCurrent = deps.captureRemoteGuard();
    if (!owner.remoteCurrent()) {
      accessChanged();
      return;
    }
    if (stage === "detail") owner.detailRequested = true;
    cancelAI(owner);
    const request = owner.request;
    const controller = new AbortController();
    owner.controller = controller;
    publish({
      pendingStage: stage,
      explanationError: null,
      explanationErrorStage: null,
      ...(stage === "brief"
        ? {
            brief: "",
            briefComplete: false,
            detail: null,
            detailComplete: false,
          }
        : { detail: "", detailComplete: false }),
    });
    const valid = () =>
      current(owner) &&
      owner.request === request &&
      !controller.signal.aborted &&
      canExplain() &&
      Boolean(owner.remoteCurrent?.());
    void deps
      .explain(
        {
          text: owner.text,
          learning_language: owner.learningLanguage,
          stage,
          explanation_locale: deps.explanationLocale(),
        },
        controller.signal,
        (text) => {
          if (valid())
            publish(stage === "brief" ? { brief: text } : { detail: text });
        },
      )
      .then((result) => {
        if (!valid()) return;
        publish({
          ...(stage === "brief"
            ? { brief: result.explanation, briefComplete: true }
            : { detail: result.explanation, detailComplete: true }),
          pendingStage: null,
        });
      })
      .catch((error: unknown) => {
        if (!valid()) {
          if (active === owner && !controller.signal.aborted) accessChanged();
          return;
        }
        publish({
          pendingStage: null,
          explanationError: error,
          explanationErrorStage: stage,
        });
      });
  }
  function submit(input: string) {
    stop();
    epoch++;
    localAdmission = deps.captureLocalGuard();
    state = empty();
    const selection = prepareStandaloneLookup(input);
    if (selection.ok === false) {
      publish({ validation: selection.code });
      return;
    }
    const requested = deps.learningLanguage?.();
    const learningLanguage =
      requested === undefined ? DEFAULT_LEARNING_LANGUAGE : requested;
    if (!isLearningLanguage(learningLanguage)) {
      publish({
        text: selection.text,
        dictionary: {
          data: {
            word: selection.text,
            sources: [],
            found: false,
            dictionaryState: "unavailable",
            dictionaryReason: "unsupported_language",
          },
          pending: false,
        },
      });
      return;
    }
    const online = deps.access() === "online";
    const owner: Owner = {
      text: selection.text,
      learningLanguage,
      localCurrent: localAdmission,
      remoteCurrent: online ? deps.captureRemoteGuard() : undefined,
      remoteDictionary: false,
      detailRequested: false,
      request: 0,
    };
    active = owner;
    const mode =
      selection.mode === "explain" && (!online || !canExplain())
        ? "dictionary"
        : selection.mode;
    publish({ text: selection.text, mode, requestedMode: selection.mode });
    // Start AI first, but never make a short-phrase dictionary lookup wait for
    // it. Both local and admitted remote sources still receive the full query.
    if (mode === "explain") explain("brief");
    if (current(owner))
      dictionaries(
        owner,
        deps.access() === "online" && Boolean(owner.remoteCurrent?.()),
      );
  }
  function retryExplanation() {
    if (!active || !current(active) || state.requestedMode !== "explain")
      return;
    if (deps.access() !== "online" || !canExplain()) {
      accessChanged();
      return;
    }
    publish({ mode: "explain" });
    explain(
      state.explanationErrorStage ?? (state.briefComplete ? "detail" : "brief"),
    );
  }
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    submit,
    accessChanged,
    reset,
    explainMore: () => {
      if (
        active &&
        !active.detailRequested &&
        state.briefComplete &&
        state.detail === null &&
        !state.pendingStage
      )
        explain("detail");
    },
    retryExplanation,
    retryDictionary: () => {
      if (active && current(active)) active.dictionary?.retry();
    },
    dispose() {
      reset();
      listeners.clear();
    },
  };
}
