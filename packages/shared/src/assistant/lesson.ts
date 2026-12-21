import { createLocaleFormatter, type RuntimeLocale } from "@lumoralingo/i18n";
import {
  apiGet,
  authService,
  dictionaryApi,
  podcastApi,
  readingApi,
  studyBasketApi,
} from "@lumoralingo/api";
import {
  tokenize,
  materialLanguage,
  DEFAULT_LEARNING_LANGUAGE,
  canonicalizeText,
  type LearningLanguage,
} from "@lumoralingo/language-core";
import { studyBasketLexicalIdentity } from "../utils/audiobookStudyBasket";
import { subtitleLanguage } from "../utils/mediaLanguage";
import { learningContentRevision } from "../localData/features/learning";
import {
  serverTools,
  lexicalTools,
  type Call,
  type ClientPorts,
  type ContextWindow,
  type Data,
  type Name,
  type Outcome,
  type Passage,
  type Segment,
  type Target,
} from "./domain";

type Device = Extract<Data, { name: "device_context" }>["platform"];
type Recorded = Extract<Data, { name: "recorded_study_time" }>;
type Definition = Extract<Data, { name: "lookup_word" }>;

export function deviceContext(
  platform: Device,
  language: RuntimeLocale,
  timezone: string,
): Extract<Data, { name: "device_context" }> {
  return {
    name: "device_context",
    platform,
    local_time: createLocaleFormatter(language).formatInstant(new Date(), {
      dateStyle: "short",
      timeStyle: "medium",
      timeZone: timezone,
    }),
    timezone,
    language,
  };
}

export async function readRecordedStudyTime(
  target: Recorded["target"],
  signal: AbortSignal,
) {
  const elapsed = Date.now() - Date.parse(`${target.start_date}T00:00:00Z`);
  const params = new URLSearchParams({
    days: String(Math.min(365, Math.max(7, Math.ceil(elapsed / 86400000) + 2))),
    tz: target.timezone,
  });
  const report = await apiGet<{
    daily: { date: string; total: number }[];
    meta?: { db_error?: boolean };
  }>(`/api/performance/study-time?${params}`, { signal });
  if (report.meta?.db_error) return undefined;
  return report.daily
    .filter(
      (row) => target.start_date <= row.date && row.date <= target.end_date,
    )
    .reduce((total, row) => total + row.total, 0);
}
export type TransportState = {
  /** Native players can keep a seekable item at EOF until explicitly rewound. */
  ended?: boolean;
  /** A native pause is still releasing the session; seeking remains available. */
  settling?: boolean;
  playing: boolean;
  position: number;
  duration: number;
  speed: number;
  ready: boolean;
};
export interface LessonPlayer {
  observe(): TransportState;
  play(): void | Promise<void>;
  pause(): void | Promise<void>;
  seek(seconds: number): void | Promise<void>;
  rate(speed: number): void | Promise<void>;
}
interface Lesson {
  learningLanguage: LearningLanguage | null;
  id: number;
  source: string;
  title: string;
  revision: string;
  audio: string;
  segments: Segment[];
  resume: number;
}
interface Reader {
  learningLanguage: LearningLanguage | null;
  title: string;
  source: string;
  revision: string;
  sentences: string[];
  index: number;
}
export interface LessonView {
  lesson: Lesson | null;
  reader: Reader | null;
  statistics: Recorded | null;
  index: number;
  transport: TransportState | null;
  definition: Definition | null;
  vocabulary: string[] | null;
  destinations: Target[];
}
const empty = (): LessonView => ({
  lesson: null,
  reader: null,
  statistics: null,
  index: 0,
  transport: null,
  definition: null,
  vocabulary: null,
  destinations: [],
});
const success = (data: Data): Outcome => ({ status: "succeeded", data });
const unavailable: Outcome = { status: "unsupported", code: "not_available" };
const stale: Outcome = { status: "stale", code: "target_changed" };
const unconfirmed: Outcome = { status: "outcome_unknown", code: "unconfirmed" };
const timezone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
export const sentenceWords = (
  sentence: string,
  learningLanguage: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
) => [
  ...new Set(
    tokenize(sentence, { learningLanguage }).map(
      (token) => token.canonicalText,
    ),
  ),
];
export function isLabAudioUrl(value: unknown): value is string {
  if (typeof value !== "string" || !/^https:\/\//i.test(value)) return false;
  try {
    return Boolean(new URL(value).hostname);
  } catch {
    return false;
  }
}
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 35));
const sameSegment = (a: Segment | undefined, b: Segment) =>
  a?.source_id === b.source_id &&
  a.revision === b.revision &&
  a.index === b.index &&
  a.start_sec === b.start_sec &&
  a.end_sec === b.end_sec &&
  a.text === b.text;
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

/** Real account material and a mounted physical player. Never substitute a sample lesson. */
export class AssistantLesson implements ClientPorts {
  private state = empty();
  private listeners = new Set<() => void>();
  private player: LessonPlayer | null = null;
  private edit = 0;
  private moving = false;
  constructor(
    private device: Device,
    private language: () => RuntimeLocale,
  ) {}
  get = () => this.state;
  subscribe = (cb: () => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };
  private publish(delta: Partial<LessonView>) {
    this.state = { ...this.state, ...delta };
    for (const f of this.listeners) f();
  }
  clearEvidence() {
    if (this.state.destinations.length || this.state.statistics)
      this.publish({ destinations: [], statistics: null });
  }
  close() {
    ++this.edit;
    this.player?.pause();
    this.player = null;
    this.publish(empty());
  }
  async loadEpisode(
    id: number,
    work?: { signal: AbortSignal; current(): boolean },
  ) {
    if (!Number.isSafeInteger(id) || id <= 0)
      throw Error("Select an episode from the library.");
    const epoch = ++this.edit,
      current = authService.captureRuntimeGuard();
    const b = await podcastApi.getPlayerContent(id, { signal: work?.signal });
    const revision = b.metadata?.transcript_revision;
    if (
      typeof revision !== "string" ||
      !revision ||
      !isLabAudioUrl(b.audio_url)
    )
      throw Error(
        "No playable, transcribed lesson is available for this episode.",
      );
    const source = `podcast:${id}`;
    const segments = b.blocks.flatMap((v, index): Segment[] =>
      v.type === "audio_segment" &&
      v.text.trim() &&
      v.text.length <= 768 &&
      v.start_time >= 0 &&
      v.end_time > v.start_time
        ? [
            {
              source_id: source,
              revision,
              index,
              start_sec: v.start_time,
              end_sec: v.end_time,
              text: v.text,
            },
          ]
        : [],
    );
    if (!segments.length) throw Error("This lesson has no timed sentences.");
    if (epoch !== this.edit || !current() || (work && !work.current())) return;
    this.player?.pause();
    this.player = null;
    const resume = Number(b.metadata?.position_seconds) || 0;
    const index = Math.max(
      0,
      segments.findIndex((s) => s.end_sec > resume),
    );
    this.publish({
      ...empty(),
      destinations: this.state.destinations,
      index,
      lesson: {
        learningLanguage: subtitleLanguage(b.metadata, segments)
          .learningLanguage,
        id,
        source,
        title: b.title,
        revision,
        audio: b.audio_url,
        segments,
        resume,
      },
    });
  }
  attach(lesson: Lesson, player: LessonPlayer) {
    if (lesson !== this.state.lesson) return () => {};
    this.player = player;
    this.observe();
    return () => {
      if (this.player === player) {
        this.player = null;
        this.publish({ transport: null });
      }
    };
  }
  observe = () => {
    const p = this.player,
      l = this.state.lesson;
    if (!p || !l) return;
    const t = p.observe();
    const current = l.segments.findIndex(
      (s) => s.start_sec <= t.position && t.position < s.end_sec,
    );
    this.publish({
      transport: t,
      index: current < 0 ? this.state.index : current,
    });
  };
  private passage(): Passage | null {
    const { reader, index, lesson, statistics } = this.state;
    if (statistics) return null;
    if (reader)
      return {
        kind: "passage",
        source_id: reader.source,
        revision: reader.revision,
        sentence_index: reader.index,
        quote: reader.sentences[reader.index],
      };
    const s = lesson?.segments[index];
    return s
      ? {
          kind: "passage",
          source_id: s.source_id,
          revision: s.revision,
          sentence_index: s.index,
          quote: s.text,
        }
      : null;
  }
  readContext = (): ContextWindow => {
    const { lesson, reader, index, statistics } = this.state,
      passage = this.passage();
    const active = !!lesson && !reader && !statistics;
    const t = active ? this.player?.observe() : null;
    const p =
      t?.ready && lesson
        ? {
            source_id: lesson.source,
            playing: t.playing,
            position_sec: t.position,
            speed: t.speed,
            segment:
              lesson.segments.find(
                (s) => s.start_sec <= t.position && t.position < s.end_sec,
              ) ?? null,
          }
        : null;
    const learningLanguage = reader
      ? reader.learningLanguage
      : active
        ? lesson.learningLanguage
        : DEFAULT_LEARNING_LANGUAGE;
    const actions: Name[] = [
      "device_context",
      "read_context",
      ...serverTools,
      "open_destination",
    ];
    if (passage)
      actions.push("previous_sentence", "next_sentence", "lookup_word");
    if (active) actions.push("save_word");
    if (p) actions.push("play", "pause", "seek", "set_speed", "repeat_segment");
    return {
      name: "read_context",
      segments: active
        ? lesson.segments.slice(Math.max(0, index - 2), index + 3)
        : [],
      snapshot: {
        learning_language: learningLanguage,
        revision: 0,
        observed_ms: Date.now(),
        timezone: timezone(),
        scene: statistics
          ? "statistics"
          : reader
            ? "reading"
            : active
              ? "listening"
              : "lobby",
        source_id: passage?.source_id ?? null,
        sentence: passage?.quote ?? null,
        selection: null,
        player: p,
        actions: learningLanguage
          ? actions
          : actions.filter((name) => !lexicalTools.includes(name)),
      },
    };
  };
  observeResult = (result: Outcome) => {
    if (result.status !== "succeeded") return;
    const d = result.data;
    const found =
      d.name === "recorded_study_time"
        ? [d.target]
        : d.name === "find_highlight"
          ? d.entries.map((e) => e.target)
          : [];
    if (found.length)
      this.publish({
        destinations: [...found, ...this.state.destinations]
          .filter(
            (target, i, all) =>
              all.findIndex((t) => sameTarget(t, target)) === i,
          )
          .slice(0, 64),
      });
  };
  /** Read again on every open; the list is not a cached tool receipt. */
  async toggleVocabulary() {
    const l = this.state.lesson;
    if (!l) return;
    if (this.state.vocabulary) {
      this.publish({ vocabulary: null });
      return;
    }
    const current = authService.captureRuntimeGuard();
    const basket = await studyBasketApi.get("podcast", String(l.id));
    if (current() && this.state.lesson === l)
      this.publish({
        vocabulary: (basket.lookup_items ?? []).map((item) => item.text),
      });
  }
  backToLesson() {
    ++this.edit;
    this.publish({ reader: null, statistics: null, definition: null });
  }
  async executeTool(
    { action, deadline_ms }: Call,
    signal: AbortSignal,
  ): Promise<Outcome> {
    const scope = authService.captureRuntimeGuard(),
      epoch = this.edit;
    const live = () =>
      scope() &&
      epoch === this.edit &&
      !signal.aborted &&
      Date.now() < deadline_ms;
    const { lesson, reader, index } = this.state,
      passage = this.passage(),
      p = this.player;
    if (!live()) return stale;
    switch (action.name) {
      case "device_context":
        return success(deviceContext(this.device, this.language(), timezone()));
      case "read_context":
        return success(this.readContext());
      case "open_destination": {
        const t = action.target;
        if (!this.state.destinations.some((v) => sameTarget(t, v)))
          return stale;
        if (t.kind === "statistics") {
          // The report is read independently. A tool receipt is not a screen.
          const recorded_seconds = await readRecordedStudyTime(t, signal);
          if (!live() || recorded_seconds === undefined) return stale;
          p?.pause();
          this.publish({
            statistics: {
              name: "recorded_study_time",
              target: t,
              coverage: "recorded_activity_only",
              recorded_seconds,
            },
            reader: null,
            definition: null,
          });
        } else {
          const b = await readingApi.getArticleDetail(t.source_id);
          const sentences = (b.sentences ?? []).map((s) =>
            typeof s === "string" ? s : (s.text ?? ""),
          );
          const revision = learningContentRevision({
            metadata: b.metadata ?? undefined,
            core_revision:
              typeof b.core_revision === "string" ? b.core_revision : undefined,
          });
          if (
            !live() ||
            (b.source_id ?? b.id) !== t.source_id ||
            revision !== t.revision ||
            sentences[t.sentence_index] !== t.quote
          )
            return stale;
          p?.pause();
          this.publish({
            reader: {
              learningLanguage: materialLanguage(b.metadata).learningLanguage,
              title: b.title ?? "Passage",
              source: t.source_id,
              revision,
              sentences,
              index: t.sentence_index,
            },
            statistics: null,
            definition: null,
          });
        }
        return success({ name: action.name, target: t });
      }
    }
    if (
      !passage ||
      passage.source_id !==
        (action.name === "repeat_segment"
          ? action.segment.source_id
          : "source_id" in action
            ? action.source_id
            : null)
    )
      return stale;
    if (action.name === "lookup_word" || action.name === "save_word") {
      const captured = reader
        ? reader.learningLanguage
        : lesson?.learningLanguage;
      if (!captured) return unavailable;
      if (captured !== action.learning_language) return stale;
      const word = canonicalizeText(action.word, captured);
      const words = sentenceWords(passage.quote, captured);
      if (!words.includes(word))
        return { status: "failed", code: "invalid_arguments" };
      if (action.name === "lookup_word") {
        const sources = await dictionaryApi.listSources({
          signal,
          learningLanguage: captured,
        });
        const ids = sources.items
          .filter(
            (s) =>
              s.status === "ready" &&
              !s.is_synthetic &&
              s.license?.redistributable,
          )
          .map((s) => s.source_id);
        if (!live() || !ids.length) return unavailable;
        const matches = await dictionaryApi.lookupSources(word, ids, {
          signal,
          learningLanguage: captured,
        });
        for (const hit of matches.results) {
          const entry = hit.entry;
          if (!hit.found || !entry) continue;
          const definition =
            entry.definitions?.find((d) => d.text)?.text ??
            entry.senses
              ?.flatMap((s) => s.definitions ?? [])
              .find((d) => d.text)?.text ??
            entry.translations?.find((t) => t.text)?.text;
          if (!definition) continue;
          if (!live()) return stale;
          const data: Definition = {
            name: "lookup_word",
            learning_language: captured,
            source_id: passage.source_id,
            word,
            dictionary: hit.source_id,
            definition: definition.slice(0, 768),
          };
          this.publish({ definition: data });
          return success(data);
        }
        return unavailable;
      }
      if (!lesson?.learningLanguage || reader) return unavailable;
      const id = String(lesson.id),
        { key, learningLanguage, canonicalText, kind } =
          studyBasketLexicalIdentity(word, lesson.learningLanguage),
        basket = await studyBasketApi.get("podcast", id);
      if (!live()) return stale;
      let saved = basket.lookup_items?.find((item) => item.key === key);
      if (!saved) {
        const s = lesson.segments[index];
        const next = await studyBasketApi.save("podcast", id, {
          lookup_items: [
            ...(basket.lookup_items ?? []),
            {
              key,
              kind,
              learning_language: learningLanguage,
              canonical_text: canonicalText,
              transcript_revision: lesson.revision,
              text: word,
              source_id: `${lesson.source}:${s.index}`,
              sentence: s.text,
              sentence_index: s.index,
              start_time: s.start_sec,
              end_time: s.end_sec,
              count: 1,
            },
          ],
          bookmarked_sentences: basket.bookmarked_sentences,
          unclear_marks: basket.unclear_marks,
        });
        saved = next.lookup_items?.find((item) => item.key === key);
      }
      if (!live() || !saved) return unconfirmed;
      this.publish({ vocabulary: null });
      return success({
        name: "save_word",
        learning_language: captured,
        source_id: lesson.source,
        word: saved.text,
        sentence_index: saved.sentence_index ?? 0,
      });
    }
    const step =
      action.name === "next_sentence"
        ? 1
        : action.name === "previous_sentence"
          ? -1
          : 0;
    const next = (reader?.index ?? index) + step;
    if (
      step &&
      (next < 0 ||
        next >= (reader?.sentences.length ?? lesson?.segments.length ?? 0))
    )
      return unavailable;
    const transport = reader ? null : p?.observe();
    if (!p || !transport?.ready) {
      if (!step) return unavailable;
      this.publish(
        reader
          ? { reader: { ...reader, index: next }, definition: null }
          : { index: next, definition: null },
      );
      return success({
        name: step > 0 ? "next_sentence" : "previous_sentence",
        target: this.passage()!,
      });
    }
    if (!lesson || this.moving) return unavailable;
    this.moving = true;
    const current = () => live() && this.player === p;
    const wait = async (condition: (s: TransportState) => boolean) => {
      while (current()) {
        if (condition(p.observe())) return true;
        await tick();
      }
      return false;
    };
    const start = async () => {
      // A native seek can resolve while still buffering. Don't queue play
      // until the player can start and the command is still current.
      if (!current()) return false;
      const canStart = (s: TransportState) =>
        s.ready && !s.ended && !s.settling;
      if (!canStart(p.observe())) {
        if (!(await wait(canStart)) || !current()) return false;
      }
      await p.play();
      return wait((s) => s.playing && s.ready);
    };
    try {
      if (action.name === "play" || action.name === "pause") {
        if (action.name === "play") {
          if (transport.ended) await p.seek(0);
          if (!(await start())) return unconfirmed;
        } else {
          p.pause();
          if (!(await wait((s) => !s.playing && s.ready))) return unconfirmed;
        }
        this.observe();
        return success({
          name: action.name,
          source_id: lesson.source,
          playing: p.observe().playing,
          position_sec: p.observe().position,
        });
      }
      if (action.name === "set_speed") {
        p.rate(action.speed);
        if (!(await wait((s) => Math.abs(s.speed - action.speed) < 0.001)))
          return unconfirmed;
        this.observe();
        return success({
          name: action.name,
          source_id: lesson.source,
          applied_speed: p.observe().speed,
        });
      }
      const segment = action.name === "repeat_segment" ? action.segment : null;
      const seconds =
        action.name === "seek"
          ? action.position_sec
          : step
            ? lesson.segments[next].start_sec
            : segment?.start_sec;
      if (
        seconds === undefined ||
        seconds < 0 ||
        seconds > p.observe().duration ||
        (segment &&
          (!sameSegment(
            lesson.segments.find((s) => s.index === segment.index),
            segment,
          ) ||
            segment.end_sec - segment.start_sec > 30))
      )
        return stale;
      if (segment) p.pause();
      await p.seek(seconds);
      if (
        !(await wait((s) => s.ready && Math.abs(s.position - seconds) <= 0.35))
      )
        return unconfirmed;
      this.observe();
      if (step) {
        if (this.state.index !== next) return unconfirmed;
        return success({
          name: step > 0 ? "next_sentence" : "previous_sentence",
          target: this.passage()!,
        });
      }
      if (!segment)
        return success({
          name: "seek",
          source_id: lesson.source,
          position_sec: p.observe().position,
        });
      try {
        if (
          !(await start()) ||
          !(await wait((s) => s.position >= segment.end_sec - 0.025))
        )
          return unconfirmed;
      } finally {
        if (this.player === p) p.pause();
      }
      if (
        !(await wait(
          (s) => !s.playing && Math.abs(s.position - segment.end_sec) < 0.4,
        ))
      )
        return unconfirmed;
      this.observe();
      return success({
        name: "repeat_segment",
        segment,
        stopped_at_sec: p.observe().position,
        applied_speed: p.observe().speed,
      });
    } finally {
      this.moving = false;
    }
  }
}
