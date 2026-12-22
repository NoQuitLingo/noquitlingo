import type { LiveAssistantProviderId } from "@noquitlingo/api";
import type { components } from "@noquitlingo/api/src/assistant-v2";

type S = components["schemas"];
const assistantNames: Record<LiveAssistantProviderId, string> = {
  gemini: "Gemini Live",
  openai: "OpenAI Realtime",
  openai_live: "OpenAI GPT-Live",
};
export function assistantName(provider?: LiveAssistantProviderId | null) {
  return provider ? assistantNames[provider] : "Live Assistant";
}
export type Call = S["ToolCall"];
export type Outcome = S["ToolResult"]["result"];
export type Data = S["Success"]["data"];
export type Segment = S["Segment"];
export type Passage = S["Passage"];
export type Snapshot = S["Snapshot"];
export type Name = S["Capability"]["name"];
export type Frame = S["AssistantMessage"];
export type Target = S["Opened"]["target"];
export type ContextWindow = S["ContextWindow"];
export const clientTools: Name[] = [
  "device_context",
  "read_context",
  "play",
  "pause",
  "previous_sentence",
  "next_sentence",
  "seek",
  "set_speed",
  "repeat_segment",
  "lookup_word",
  "save_word",
  "open_destination",
];
export const serverTools: Name[] = [
  "find_highlight",
  "recorded_study_time",
  "list_highlights",
  "read_chapter",
  "word_activity",
  "due_review_words",
  "podcast_history",
  "podcast_transcript",
];

export const lexicalTools: readonly Name[] = [
  "lookup_word",
  "save_word",
  "word_activity",
  "find_highlight",
  "list_highlights",
  "due_review_words",
];
export const playbackTools: readonly Name[] = [
  "play",
  "pause",
  "seek",
  "set_speed",
  "repeat_segment",
];
export const sourceTools: readonly Name[] = [
  ...playbackTools,
  "previous_sentence",
  "next_sentence",
  "lookup_word",
  "save_word",
];

export function shareContext(
  context: ContextWindow,
  selected: readonly Name[],
): ContextWindow {
  const { snapshot } = context;
  const actions = snapshot.actions.filter((name) => selected.includes(name));
  const read = actions.includes("read_context");
  const player =
    snapshot.player &&
    (read || actions.some((name) => playbackTools.includes(name)));
  return {
    name: "read_context",
    segments: read ? context.segments : [],
    snapshot: {
      revision: snapshot.revision,
      learning_language:
        read || actions.some((name) => lexicalTools.includes(name))
          ? snapshot.learning_language
          : null,
      observed_ms: snapshot.observed_ms,
      actions,
      scene: read ? snapshot.scene : "lobby",
      timezone:
        actions.includes("device_context") ||
        actions.includes("recorded_study_time")
          ? snapshot.timezone
          : "UTC",
      source_id:
        read || actions.some((name) => sourceTools.includes(name))
          ? snapshot.source_id
          : null,
      sentence: read ? snapshot.sentence : null,
      selection: read ? snapshot.selection : null,
      player: player
        ? {
            ...snapshot.player!,
            segment:
              read || actions.includes("repeat_segment")
                ? snapshot.player!.segment
                : null,
          }
        : null,
      ...(read && snapshot.page ? { page: snapshot.page } : {}),
    },
  };
}
export const allTools = [...clientTools, ...serverTools];

/** The mounted client owns its scene, player and dictionary. */
export interface ClientPorts {
  readContext(): ContextWindow;
  executeTool(call: Call, signal: AbortSignal): Outcome | Promise<Outcome>;
  observeResult?(result: Outcome): void;
}

/** The receipt journal belongs to one session, including reattachments. Never repeat an effect on redelivery. */
export class ClientExecutor {
  private receipts = new Map<string, Promise<Outcome>>();
  private pending = new Map<string, AbortController>();
  private retired = false;
  constructor(
    private ports: ClientPorts,
    private current: () => boolean,
  ) {}
  hasPending() {
    return this.pending.size > 0;
  }
  receipt(id: string) {
    return this.receipts.get(id);
  }
  cancel(id: string) {
    this.pending.get(id)?.abort();
  }
  retire() {
    this.retired = true;
    this.pending.forEach((c) => c.abort());
    this.receipts.clear();
  }
  execute(call: Call): Promise<Outcome> {
    if (this.retired || !this.current())
      return Promise.resolve({ status: "denied", code: "scope_retired" });
    const prior = this.receipt(call.call_id);
    if (prior) return prior;
    if (this.receipts.size >= 128)
      return Promise.resolve({ status: "denied", code: "capacity" });
    const abort = new AbortController();
    this.pending.set(call.call_id, abort);
    const work = Promise.resolve()
      .then(async (): Promise<Outcome> => {
        if (abort.signal.aborted)
          return { status: "cancelled", code: "cancelled" };
        if (Date.now() >= call.deadline_ms)
          return { status: "timed_out", code: "deadline" };
        return this.ports.executeTool(call, abort.signal);
      })
      .catch((): Outcome => ({
        status: "outcome_unknown",
        code: "unconfirmed",
      }))
      .finally(() => this.pending.delete(call.call_id));
    this.receipts.set(call.call_id, work);
    return work;
  }
}
