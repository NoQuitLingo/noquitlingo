import { authService } from "@noquitlingo/api";
import { LocalDataError } from "../contracts";
import { localInputDigest } from "../identity";
import { projectedRecord, readRecord, recordObject } from "../records";
import { defineFeatureData } from "../registry";
import { getLocalDataRuntime } from "../runtime";

export const savedResultsData = defineFeatureData({
  id: "saved-results",
  preparation: {
    mode: "on-demand",
    owner: "dictionary-content/completed-text-results",
    detail:
      "Retain eligible dictionary reads and successful terminal text on use; preparation never starts generation or downloads dictionaries.",
  },
  resources: [
    {
      id: "dictionary-sources",
      policy: "synced-records",
      owner: "dictionary-registry",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "dictionary-entries",
      policy: "versioned-content",
      owner: "dictionary-content",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "completed-text",
      policy: "versioned-content",
      owner: "completed-text-results",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "contextual-conversation",
      policy: "temporary",
      owner: "contextual-lookup",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
      reason:
        "The conversation is intentionally modal-local; closing it cancels and discards its turns.",
    },
  ],
  commands: [
    {
      id: "generate",
      mode: "online",
      owner: "generation",
      reason:
        "Provider generation requires a configured available engine; preparation only reads completed results.",
    },
    {
      id: "dictionary-install",
      mode: "delegated",
      owner: "dictionary-artifacts",
    },
  ],
});

export type SavedTextRequest =
  | {
      kind: "word-explanation";
      text: string;
      sentence: string;
      style: string;
      content_language?: string | null;
      prev_sentence?: string | null;
      next_sentence?: string | null;
      lookup_origin?: { source_term: string; relation?: string };
      learning_language: string;
      explanation_locale: string;
    }
  | {
      kind: "sentence-simplification";
      sentence: string;
      simplify_type: string;
      stage: number;
      content_language?: string | null;
      workflow: "reading" | "sentence_study" | "review";
      prev_sentence?: string | null;
      next_sentence?: string | null;
      learning_language: string;
      explanation_locale: string;
    };
function identity(input: SavedTextRequest) {
  const strings = [
    input.sentence,
    input.prev_sentence ?? "",
    input.next_sentence ?? "",
    input.learning_language,
    // The untagged request already has a stable identity, including its
    // learning language. Only known material adds a distinct cache dimension.
    ...(input.content_language && input.content_language !== "und"
      ? [input.content_language]
      : []),
    input.explanation_locale,
  ];
  if (input.kind === "word-explanation")
    strings.push(
      input.text,
      input.style,
      input.lookup_origin?.source_term ?? "",
      input.lookup_origin?.relation ?? "",
    );
  else {
    if (
      !Number.isInteger(input.stage) ||
      input.stage < 1 ||
      input.stage > 4 ||
      !["reading", "sentence_study", "review"].includes(input.workflow)
    )
      throw new LocalDataError("invalid-data");
    strings.push(input.simplify_type, String(input.stage), input.workflow);
    if (input.workflow === "review") strings.push("prompt:1");
  }
  if (
    strings.some(
      (value) => typeof value !== "string" || value.length > 20000,
    ) ||
    strings.join("").length > 64000
  )
    throw new LocalDataError("invalid-data");
  return `${input.kind}:v1:${localInputDigest(strings)}`;
}

/** Capture before starting remote work. A retired response may never acquire a
 * new account context to publish into. Only domain terminal-success handlers
 * save text; incomplete/error streams and provider envelopes never enter here. */
export async function openSavedTextResult(input: SavedTextRequest) {
  const runtime = getLocalDataRuntime(),
    current = authService.captureLocalAdmissionGuard();
  if (!runtime || !runtime.getAdmission()) return null;
  const id = identity(input),
    context = await runtime.context();
  if (!current() || context.signal.aborted) return null;
  const readResponse = async () => {
    const row = await readRecord(context, "generated-results", id);
    if (!current() || context.signal.aborted)
      throw new LocalDataError("retired");
    const value = recordObject(row);
    const text = value?.text;
    if (
      typeof text !== "string" ||
      text.length > 32000 ||
      row?.revision !== localInputDigest(text)
    )
      return null;
    // Existing records have a stable request/revision identity. New generations
    // retain the same ID used before their first visible chunk, not a new ID on
    // cache restoration. This is result metadata, not another evidence journal.
    const responseId =
      typeof value?.response_id === "string" &&
      value.response_id.length > 0 &&
      value.response_id.length <= 256
        ? value.response_id
        : `saved:${id}:${row.revision}`;
    return { text, responseId };
  };
  return {
    readResponse,
    async read(): Promise<string | null> {
      return (await readResponse())?.text ?? null;
    },
    async save(text: string, responseId?: string) {
      if (!current() || context.signal.aborted)
        throw new LocalDataError("retired");
      if (
        !text.trim() ||
        text.length > 32000 ||
        (responseId !== undefined && (!responseId || responseId.length > 256))
      )
        throw new LocalDataError("invalid-data");
      return context.commit({
        origin: "remote",
        upserts: [
          projectedRecord(
            "generated-results",
            id,
            { text, ...(responseId ? { response_id: responseId } : {}) },
            { parent: input.kind, revision: localInputDigest(text) },
          ),
        ],
      });
    },
  };
}
