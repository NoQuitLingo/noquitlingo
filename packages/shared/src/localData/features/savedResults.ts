import { authService } from "@lumoralingo/api";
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
  return {
    async read(): Promise<string | null> {
      const row = await readRecord(context, "generated-results", id);
      if (!current() || context.signal.aborted)
        throw new LocalDataError("retired");
      const text = recordObject(row)?.text;
      return typeof text === "string" &&
        text.length <= 32000 &&
        row?.revision === localInputDigest(text)
        ? text
        : null;
    },
    async save(text: string) {
      if (!current() || context.signal.aborted)
        throw new LocalDataError("retired");
      if (!text.trim() || text.length > 32000)
        throw new LocalDataError("invalid-data");
      return context.commit({
        origin: "remote",
        upserts: [
          projectedRecord(
            "generated-results",
            id,
            { text },
            { parent: input.kind, revision: localInputDigest(text) },
          ),
        ],
      });
    },
  };
}
