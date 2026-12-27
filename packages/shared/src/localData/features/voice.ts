import { authService } from "@noquitlingo/api";
import { LocalDataError, type LocalResource } from "../contracts";
import { localInputDigest } from "../identity";
import { projectedRecord } from "../records";
import { defineFeatureData } from "../registry";
import { getLocalDataRuntime } from "../runtime";

export const voiceData = defineFeatureData({
  id: "voice-practice",
  preparation: {
    mode: "on-demand",
    owner: "voice-history",
    detail:
      "Capture final text from completed turns and read saved history; reopening never starts capture, recognition or synthesis.",
  },
  resources: [
    {
      id: "completed-history",
      policy: "synced-records",
      owner: "voice-history",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "cloud-session",
      policy: "online-only",
      owner: "voice-conversation",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
      reason:
        "An active cloud conversation and its microphone/audio streams cannot be replayed offline.",
    },
  ],
  commands: [
    {
      id: "conversation",
      mode: "online",
      owner: "voice-conversation",
      reason:
        "Starting or continuing a cloud turn requires the configured engine.",
    },
    {
      id: "synthesis",
      mode: "online",
      owner: "speech-synthesis",
      reason:
        "New speech is generated only by an available configured engine; saved text does not imply saved audio.",
    },
  ],
});
export interface VoiceHistoryRow {
  id: string;
  role: "user" | "assistant";
  text: string;
  step?: string;
  sourceWord?: string;
  definition?: string;
  translation?: string;
}
type VoiceHistoryChannel = "conversation" | "practice";
function project(input: VoiceHistoryRow): VoiceHistoryRow {
  if (
    !input.id ||
    input.id.length > 256 ||
    !["user", "assistant"].includes(input.role) ||
    !input.text?.trim() ||
    input.text.length > 32000
  )
    throw new LocalDataError("invalid-data");
  const row: VoiceHistoryRow = {
    id: input.id,
    role: input.role,
    text: input.text,
  };
  for (const key of [
    "step",
    "sourceWord",
    "definition",
    "translation",
  ] as const)
    if (input[key] != null) {
      if (typeof input[key] !== "string" || input[key].length > 8000)
        throw new LocalDataError("invalid-data");
      row[key] = input[key];
    }
  return row;
}
export function voiceHistoryResource(
  channel: VoiceHistoryChannel,
): LocalResource<VoiceHistoryRow[]> {
  return {
    feature: "voice-practice",
    id: `voice:${channel}`,
    collections: ["voice-history"],
    checkpoints: [],
    shouldReread: (change) =>
      change.records === undefined ||
      change.records.some(
        (row) =>
          row.collection === "voice-history" &&
          row.id.startsWith(`${channel}:`),
      ),
    async read(context) {
      const page = await context.query({
        collection: "voice-history",
        parent: channel,
        limit: 50,
      });
      return {
        data: page.records
          .map((row) => project(row.value as unknown as VoiceHistoryRow))
          .reverse(),
        complete: !page.next,
      };
    },
    async synchronize() {},
  };
}
/** One captured owner per real session. Final transcript events are idempotent;
 * discarded/partial transcripts never call this writer. No audio is duplicated. */
export async function openVoiceHistory(channel: VoiceHistoryChannel) {
  const runtime = getLocalDataRuntime(),
    current = authService.captureLocalAdmissionGuard();
  if (!runtime?.getAdmission()) return null;
  const context = await runtime.context();
  if (!current() || context.signal.aborted) return null;
  return {
    async save(input: VoiceHistoryRow) {
      if (!current() || context.signal.aborted)
        throw new LocalDataError("retired");
      const row = project(input),
        id = `${channel}:${localInputDigest(row.id)}`;
      await context.commit({
        origin: "local",
        upserts: [
          projectedRecord("voice-history", id, row, {
            parent: channel,
            order: String(9999999999999 - Date.now()).padStart(13, "0"),
            revision: localInputDigest(row),
          }),
        ],
      });
    },
  };
}
