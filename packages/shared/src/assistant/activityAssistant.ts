import { useEffect, useRef } from "react";
import {
  apiGet,
  authService,
  dictionaryApi,
  studyBasketApi,
  type components,
} from "@lumoralingo/api";
import {
  canonicalizeText,
  type LearningLanguage,
} from "@lumoralingo/language-core";
import { studyBasketLexicalIdentity } from "../utils/audiobookStudyBasket";
import { getCurrentActivityContext } from "../currentActivity";
import { activityContext } from "./activity";
import {
  lexicalTools,
  playbackTools,
  type Call,
  type ClientPorts,
  type Data,
  type Name,
  type Outcome,
  type Segment,
  type Target,
} from "./domain";
import {
  readRecordedStudyTime,
  sentenceWords,
  type LessonPlayer,
} from "./lesson";

type Content = components["schemas"]["ReadingCoreResponse"];
type Definition = Extract<Data, { name: "lookup_word" }>;
type Device = Extract<Data, { name: "device_context" }>["platform"];
const invalid: Outcome = { status: "failed", code: "invalid_arguments" };
const stale: Outcome = { status: "stale", code: "target_changed" };
const unavailable: Outcome = { status: "unsupported", code: "not_available" };
const unconfirmed: Outcome = { status: "outcome_unknown", code: "unconfirmed" };
const success = (data: Data): Outcome => ({ status: "succeeded", data });
const sameSegment = (first: Segment | null | undefined, second: Segment) =>
  first?.source_id === second.source_id &&
  first.revision === second.revision &&
  first.index === second.index &&
  first.text === second.text &&
  first.start_sec === second.start_sec &&
  first.end_sec === second.end_sec;
const sameTarget = (a: Target, b: Target) =>
  a.kind === "statistics"
    ? b.kind === a.kind &&
      a.start_date === b.start_date &&
      a.end_date === b.end_date &&
      a.timezone === b.timezone
    : b.kind === a.kind &&
      a.source_id === b.source_id &&
      a.sentence_index === b.sentence_index &&
      a.quote === b.quote &&
      a.revision === b.revision;

interface AssistantPlayer extends LessonPlayer {
  learningLanguage?: LearningLanguage | null;
  saveWord?(word: string, segment: Segment): boolean;
}

const players = new Map<
  string,
  { player: AssistantPlayer; current(): boolean }
>();

/** Register only the mounted product player's existing command and observation port. */
export function useAssistantPlayback(
  owner: string,
  identity: string | null | undefined,
  port: AssistantPlayer,
) {
  const latest = useRef({ identity, port });
  latest.current = { identity, port };
  useEffect(() => {
    if (!identity) return;
    const guard = authService.captureRuntimeGuard();
    const current = () =>
      guard() &&
      latest.current.identity === identity &&
      players.get(owner) === entry;
    const player: AssistantPlayer = {
      observe: () => latest.current.port.observe(),
      play: () => {
        if (current()) return latest.current.port.play();
      },
      pause: () => {
        if (current()) return latest.current.port.pause();
      },
      rate: (speed: number) => {
        if (current()) return latest.current.port.rate(speed);
      },
      seek: (position: number) => {
        if (current()) return latest.current.port.seek(position);
      },
      get learningLanguage() {
        return latest.current.port.learningLanguage;
      },
      get saveWord() {
        const save = latest.current.port.saveWord;
        return save
          ? (word: string, segment: Segment) => current() && save(word, segment)
          : undefined;
      },
    };
    const entry = { current, player };
    players.set(owner, entry);
    return () => {
      if (players.get(owner) === entry) players.delete(owner);
    };
  }, [owner, identity]);
}

export async function lookupDictionaryWord(
  word: string,
  source_id: string,
  signal: AbortSignal,
  live: () => boolean,
  learningLanguage: LearningLanguage,
): Promise<Definition | null> {
  const sources = await dictionaryApi.listSources({ signal, learningLanguage });
  const ids = sources.items
    .filter(
      (s) =>
        s.status === "ready" && !s.is_synthetic && s.license?.redistributable,
    )
    .map((s) => s.source_id);
  if (!live() || !ids.length) return null;
  const matches = await dictionaryApi.lookupSources(word, ids, {
    signal,
    learningLanguage,
  });
  if (!live()) return null;
  for (const hit of matches.results) {
    const entry = hit.entry;
    if (!hit.found || !entry) continue;
    const definition =
      entry.definitions?.find((d) => d.text)?.text ??
      entry.senses?.flatMap((s) => s.definitions ?? []).find((d) => d.text)
        ?.text ??
      entry.translations?.find((t) => t.text)?.text;
    if (definition)
      return {
        name: "lookup_word",
        learning_language: learningLanguage,
        source_id,
        word,
        dictionary: hit.source_id,
        definition: definition.slice(0, 768),
      };
  }
  return null;
}

function readChapterCore(sourceId: string, signal: AbortSignal) {
  const query = new URLSearchParams({
    source_id: sourceId,
    include_sentences: "true",
  });
  return apiGet<Content>(`/api/content/reading/core?${query}`, { signal });
}

function currentPlayer() {
  const { primary, companions } = getCurrentActivityContext().ongoing;
  if (!primary?.resource?.id) return undefined;
  const companion = companions.find(
    (item) =>
      item.resource?.type === primary.resource?.type &&
      item.resource?.id === primary.resource?.id &&
      item.source.attention !== "stale" &&
      players.has(item.source.sourceId),
  );
  const entry =
    players.get(primary.source.sourceId) ??
    (companion && players.get(companion.source.sourceId));
  return entry?.current() ? entry.player : undefined;
}

export class ActivityAssistant implements ClientPorts {
  private destinations: Target[] = [];
  private moving = false;
  constructor(
    private platform: Device,
    private language: () => string,
    private route: () => string,
    private open: (target: Target, recordedSeconds?: number) => void,
  ) {}

  readContext = () => {
    const context = activityContext(this.route());
    const { snapshot } = context;
    if (this.destinations.length) snapshot.actions.push("open_destination");
    if (
      snapshot.page?.domain === "reading" &&
      snapshot.page.activity === "reading" &&
      snapshot.source_id?.startsWith("epub:") &&
      snapshot.page.source_revision &&
      snapshot.page.sentence_index != null &&
      snapshot.sentence
    ) {
      snapshot.actions.push("previous_sentence", "next_sentence");
    }
    const player = currentPlayer();
    if (snapshot.player && player?.learningLanguage !== undefined)
      snapshot.learning_language = player.learningLanguage;
    if (!snapshot.learning_language)
      snapshot.actions = snapshot.actions.filter(
        (name) => !lexicalTools.includes(name),
      );
    if (!snapshot.player || !player?.observe().ready) return context;
    snapshot.actions.push(
      ...playbackTools.filter(
        (name) => name !== "repeat_segment" || !!snapshot.player?.segment,
      ),
    );
    if (snapshot.player.segment && context.segments.length > 1)
      snapshot.actions.push("previous_sentence", "next_sentence");
    if (
      player.saveWord &&
      snapshot.learning_language &&
      snapshot.player.segment &&
      /^podcast:\d+$/.test(snapshot.player.source_id)
    )
      snapshot.actions.push("save_word");
    return context;
  };

  observeResult = (outcome: Outcome) => {
    if (outcome.status !== "succeeded") return;
    const result = outcome.data;
    const found =
      result.name === "find_highlight"
        ? result.entries.map((row) => row.target)
        : result.name === "recorded_study_time"
          ? [result.target]
          : [];
    if (found.length)
      this.destinations = [...found, ...this.destinations].slice(0, 64);
  };
  clearEvidence() {
    this.destinations = [];
  }

  private async openPassage(
    target: Extract<Target, { kind: "passage" }>,
    live: () => boolean,
  ) {
    this.open(target);
    while (live()) {
      await new Promise((resolve) => setTimeout(resolve, 80));
      const reader = getCurrentActivityContext().ongoing.primary;
      const state = reader?.state;
      if (
        live() &&
        reader?.resource?.id === target.source_id &&
        reader.resource.revision === target.revision &&
        state?.type === "reading" &&
        state.visibleRange &&
        state.visibleRange.start <= target.sentence_index &&
        state.visibleRange.end >= target.sentence_index
      )
        return true;
    }
    return false;
  }

  async executeTool(
    { action, deadline_ms }: Call,
    signal: AbortSignal,
  ): Promise<Outcome> {
    const current = authService.captureRuntimeGuard();
    const live = () => current() && !signal.aborted && Date.now() < deadline_ms;
    const { snapshot, segments } = this.readContext();
    if (!live() || !snapshot.actions.includes(action.name)) return stale;
    if (action.name === "device_context") {
      const language = this.language(),
        timezone = snapshot.timezone;
      return success({
        name: action.name,
        platform: this.platform,
        local_time: new Date().toLocaleString(language, { timeZone: timezone }),
        timezone,
        language,
      });
    }
    if (action.name === "open_destination") {
      const { target } = action;
      if (!this.destinations.some((candidate) => sameTarget(candidate, target)))
        return stale;
      if (target.kind === "passage") {
        if (!target.source_id.startsWith("epub:")) return unavailable;
        const core = await readChapterCore(target.source_id, signal);
        if (
          !live() ||
          core.id !== target.source_id ||
          core.core_revision !== target.revision ||
          core.sentences?.find((row) => row.index === target.sentence_index)
            ?.text !== target.quote
        )
          return stale;
        if (!(await this.openPassage(target, live))) return unconfirmed;
      } else {
        const seconds = await readRecordedStudyTime(target, signal);
        if (!live()) return stale;
        if (seconds === undefined) return unavailable;
        this.open(target, seconds);
      }
      return success({ name: action.name, target });
    }
    const source =
      action.name === "repeat_segment"
        ? action.segment.source_id
        : "source_id" in action
          ? action.source_id
          : undefined;
    if (!source || source !== snapshot.source_id) return stale;
    if (action.name === "lookup_word" || action.name === "save_word") {
      if (!snapshot.learning_language) return unavailable;
      if (snapshot.learning_language !== action.learning_language) return stale;
      const word = canonicalizeText(action.word, action.learning_language);
      if (
        !sentenceWords(
          snapshot.sentence ?? snapshot.selection ?? "",
          action.learning_language,
        ).includes(word)
      )
        return invalid;
      if (action.name === "lookup_word") {
        const definition = await lookupDictionaryWord(
          word,
          source,
          signal,
          live,
          action.learning_language,
        );
        const current = this.readContext().snapshot;
        return definition &&
          current.source_id === source &&
          current.learning_language === action.learning_language
          ? success(definition)
          : live()
            ? unavailable
            : stale;
      }
      const segment = snapshot.player?.segment;
      const player = currentPlayer();
      if (
        !segment ||
        !player?.saveWord ||
        !player.learningLanguage ||
        !/^podcast:\d+$/.test(source)
      )
        return unavailable;
      if (!sentenceWords(segment.text, action.learning_language).includes(word))
        return invalid;
      const id = source.slice("podcast:".length);
      const { key } = studyBasketLexicalIdentity(word, player.learningLanguage);
      const readSavedWord = async () => {
        const basket = await studyBasketApi.get("podcast", id, { signal });
        return basket.lookup_items?.find((item) => item.key === key);
      };
      let saved = await readSavedWord();
      if (
        !live() ||
        player !== currentPlayer() ||
        player.learningLanguage !== action.learning_language ||
        !sameSegment(this.readContext().snapshot.player?.segment, segment)
      )
        return stale;
      if (!saved && !player.saveWord?.(word, segment)) return unavailable;
      // Let the mounted player's existing persistence path publish the edit.
      // A receipt means the authenticated Study Basket independently observed it.
      while (!saved && live() && player === currentPlayer()) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        if (live()) saved = await readSavedWord();
      }
      return live() && saved
        ? success({
            name: action.name,
            source_id: source,
            word: saved.text,
            learning_language: action.learning_language,
            sentence_index: saved.sentence_index ?? segment.index,
          })
        : unconfirmed;
    }
    if (
      !snapshot.player &&
      (action.name === "previous_sentence" || action.name === "next_sentence")
    ) {
      const index = snapshot.page?.sentence_index;
      const revision = snapshot.page?.source_revision;
      if (index == null || !revision) return unavailable;
      const core = await readChapterCore(source, signal);
      const now = this.readContext().snapshot;
      if (
        !live() ||
        now.source_id !== source ||
        now.page?.sentence_index !== index ||
        core.id !== source ||
        core.core_revision !== revision
      )
        return stale;
      const destinationIndex =
        index + (action.name === "previous_sentence" ? -1 : 1);
      const destination = core.sentences?.find(
        (row) => row.index === destinationIndex,
      );
      if (!destination?.text || destination.text.length > 768)
        return unavailable;
      const target = {
        kind: "passage" as const,
        source_id: source,
        revision: core.core_revision,
        sentence_index: destinationIndex,
        quote: destination.text,
      };
      return (await this.openPassage(target, live))
        ? success({ name: action.name, target })
        : unconfirmed;
    }
    const player = currentPlayer();
    if (!player || this.moving) return unavailable;
    const active = () => live() && player === currentPlayer();
    const wait = async (
      condition: (state: ReturnType<LessonPlayer["observe"]>) => boolean,
    ) => {
      while (active()) {
        const state = player.observe();
        if (state.ready && condition(state)) return true;
        await new Promise((resolve) => setTimeout(resolve, 35));
      }
      return false;
    };
    this.moving = true;
    try {
      if (action.name === "play" || action.name === "pause") {
        const playing = action.name === "play";
        if (playing) await player.play();
        else await player.pause();
        return (await wait((state) => state.playing === playing))
          ? success({
              name: action.name,
              source_id: source,
              playing,
              position_sec: player.observe().position,
            })
          : unconfirmed;
      }
      if (action.name === "set_speed") {
        await player.rate(action.speed);
        return (await wait(
          (state) => Math.abs(state.speed - action.speed) < 0.001,
        ))
          ? success({
              name: action.name,
              source_id: source,
              applied_speed: player.observe().speed,
            })
          : unconfirmed;
      }
      const previous = snapshot.player?.segment;
      const index = segments.findIndex(
        (segment) => previous && sameSegment(segment, previous),
      );
      const step =
        action.name === "previous_sentence"
          ? -1
          : action.name === "next_sentence"
            ? 1
            : 0;
      const adjacent = step && index >= 0 ? segments[index + step] : undefined;
      const repeated =
        action.name === "repeat_segment" ? action.segment : undefined;
      if (
        repeated &&
        (!sameSegment(previous, repeated) ||
          repeated.end_sec - repeated.start_sec > 30)
      )
        return stale;
      const seconds =
        action.name === "seek"
          ? action.position_sec
          : (adjacent?.start_sec ?? repeated?.start_sec);
      const duration = player.observe().duration;
      if (
        seconds === undefined ||
        seconds > duration ||
        (repeated && repeated.end_sec > duration)
      )
        return unavailable;
      if (repeated) await player.pause();
      if (!active()) return stale;
      await player.seek(seconds);
      if (!(await wait((state) => Math.abs(state.position - seconds) <= 0.35)))
        return unconfirmed;
      if (repeated) {
        const end = repeated.end_sec;
        try {
          await player.play();
          if (!(await wait((state) => state.position >= end - 0.025)))
            return unconfirmed;
        } finally {
          await player.pause();
        }
        if (!(await wait((state) => !state.playing))) return unconfirmed;
        // The native clock and JavaScript pause can settle on opposite sides of the boundary.
        if (Math.abs(player.observe().position - end) > 0.4) {
          if (!active()) return stale;
          await player.seek(end);
          if (
            !(await wait(
              (state) =>
                !state.playing && Math.abs(state.position - end) <= 0.4,
            ))
          )
            return unconfirmed;
        }
        const stopped = player.observe();
        return success({
          name: "repeat_segment",
          segment: repeated,
          stopped_at_sec: stopped.position,
          applied_speed: stopped.speed,
        });
      }
      if (
        adjacent &&
        (action.name === "previous_sentence" || action.name === "next_sentence")
      ) {
        return success({
          name: action.name,
          target: {
            kind: "passage",
            source_id: source,
            revision: adjacent.revision,
            sentence_index: adjacent.index,
            quote: adjacent.text,
          },
        });
      }
      return success({
        name: "seek",
        source_id: source,
        position_sec: player.observe().position,
      });
    } finally {
      this.moving = false;
    }
  }
}
