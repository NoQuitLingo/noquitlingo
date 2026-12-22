import type { LiveAssistantProviderId } from "@noquitlingo/api";
import { assistantName, type Call, type Outcome } from "./domain";
import { newLocalEvidenceId } from "../localData/identity";

type Role = "user" | "assistant";
export type ChatMessage = {
  kind: "message";
  id: string;
  role: Role;
  audio: boolean;
  text: string;
  provider?: LiveAssistantProviderId;
};
export type ToolUse = {
  kind: "tool";
  id: string;
  name: string;
  input?: Record<string, unknown>;
  output?: Outcome;
};
export type CameraReceipt = "accepted" | "rate_limited";
export type SentFrame = {
  id: string;
  width: number;
  height: number;
  atMs: number;
  gapMs?: number;
  status: CameraReceipt | "sent" | "unconfirmed";
  provider?: LiveAssistantProviderId;
  preview?: string;
};
export type CameraGroup = {
  kind: "camera";
  id: string;
  count: number;
  frames: SentFrame[];
};
export type TimelineEntry = ChatMessage | ToolUse | CameraGroup;

export const cameraPreviewHint =
  "Fit to width can enlarge the JPEG your device sent. The server re-encodes forwarded frames without resizing them.";

const MAX_PREVIEWS = 4,
  MAX_FRAME_DETAILS = 24,
  MAX_ROWS = 64;
function clock(ms: number) {
  const tenths = Math.round(ms / 100);
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, "0")}`;
}
const spacing = (f: SentFrame) =>
  f.gapMs == null ? "" : ` · +${(f.gapMs / 1000).toFixed(1)} s`;
export function cameraGroupLabel(group: CameraGroup) {
  const last = group.frames[group.frames.length - 1];
  return `Camera · ${group.count} ${group.count === 1 ? "frame" : "frames"} sent · ${clock(last.atMs)}${spacing(last)}`;
}
function frameSize({ width, height }: SentFrame) {
  let a = width,
    b = height;
  while (b) [a, b] = [b, a % b];
  return `${width} × ${height} px (${width / a}:${height / a})`;
}
export function frameLabel(f: SentFrame) {
  const status = {
    accepted:
      f.provider === "openai_live"
        ? "Forwarded to OpenAI GPT-Live’s vision backend"
        : `Forwarded to ${assistantName(f.provider)}`,
    rate_limited: "Rate limited",
    sent: "Awaiting receipt",
    unconfirmed: "Not confirmed",
  }[f.status];
  return `${clock(f.atMs)}${spacing(f)} · ${frameSize(f)} · ${status}`;
}
export function messageLabel(m: ChatMessage) {
  if (m.role === "user") return m.audio ? "You · Microphone" : "You";
  const name = assistantName(m.provider);
  return m.audio ? `${name} · Audio reply` : name;
}

/** Ephemeral inspector, not a recording. Only actual sends get frame rows; no PCM is retained. */
export class ConversationHistory {
  private provider?: LiveAssistantProviderId;
  private rows: TimelineEntry[] = [];
  private cursor: Partial<Record<Role, string>> = {};
  private nextInput = false;
  private gallery?: string;
  private previews: string[] = [];
  private origin = 0;
  private lastSend?: number;

  constructor(
    private changed: (rows: TimelineEntry[], captionDelta?: boolean) => void,
  ) {}

  start(provider: LiveAssistantProviderId) {
    this.provider = provider;
    this.rows = [];
    this.cursor = {};
    this.gallery = undefined;
    this.previews = [];
    this.origin = performance.now();
    this.lastSend = undefined;
    this.nextInput = false;
  }

  private put(row: TimelineEntry) {
    const index = this.rows.findIndex(
      (r) => r.kind === row.kind && r.id === row.id,
    );
    if (index >= 0)
      this.rows = this.rows.map((r, i) => (i === index ? row : r));
    else {
      this.rows = [...this.rows, row];
      if (this.rows.length > MAX_ROWS) {
        const oldest = this.rows.findIndex(
          (r) => r !== row && (r.kind !== "tool" || r.output),
        );
        if (oldest >= 0) this.rows.splice(oldest, 1);
      }
    }
    this.changed(this.rows, index >= 0 && row.kind === "message");
  }

  inputAudio() {
    if (this.nextInput || !this.cursor.user) {
      this.cursor.user = this.gallery = undefined;
      this.nextInput = false;
    }
    this.message("user", "", true);
  }

  // The two speakers can overlap, and captions can arrive long after the
  // corresponding speech. Neither a turn cursor nor the ID alone identifies a row.
  utterance(role: Role, id: string, text = "") {
    const key = `speech:${role}:${id}`;
    const existing = this.rows.find(
      (r) => r.kind === "message" && r.id === key,
    );
    if (existing?.kind === "message") {
      if (text)
        this.put({ ...existing, text: (existing.text + text).slice(0, 16384) });
    } else {
      this.put({
        kind: "message",
        id: key,
        role,
        audio: true,
        text,
        provider: this.provider,
      });
    }
  }

  modelStarted() {
    this.nextInput = true;
  }
  responseEnded(interrupted: boolean) {
    this.cursor.assistant = undefined;
    // The new mic turn may already be in the history when the old reply is interrupted.
    if (!interrupted || this.nextInput) {
      this.cursor.user = this.gallery = undefined;
      this.nextInput = false;
    }
  }

  message(role: Role, text: string, audio = false) {
    // Every typed send is distinct, even when there are no turn boundaries.
    const id = role === "user" && !audio ? undefined : this.cursor[role];
    const row =
      id && this.rows.find((r) => r.kind === "message" && r.id === id);
    if (
      row &&
      row.kind === "message" &&
      row.text.length + text.length <= 16384
    ) {
      if (text || (audio && !row.audio))
        this.put({ ...row, text: row.text + text, audio: row.audio || audio });
    } else {
      const next = newLocalEvidenceId();
      this.cursor[role] = next;
      this.put({
        kind: "message",
        id: next,
        role,
        text,
        audio,
        provider: this.provider,
      });
    }
  }

  tool(id: string, action?: Call["action"], output?: Outcome) {
    const prev = this.rows.find((r) => r.kind === "tool" && r.id === id);
    if (!prev) this.cursor.assistant = undefined; // speech after a tool belongs below it
    const row: ToolUse =
      prev?.kind === "tool"
        ? { ...prev }
        : {
            kind: "tool",
            id,
            name:
              output?.status === "succeeded" ? output.data.name : "Tool call",
          };
    if (action) {
      const { name, ...input } = action;
      row.name = name;
      row.input = input;
    }
    if (output) row.output = output;
    this.put(row);
  }

  private patchFrame(id: string, patch: Partial<SentFrame>) {
    const row = this.rows.find(
      (r): r is CameraGroup =>
        r.kind === "camera" && r.frames.some((f) => f.id === id),
    );
    if (!row) return false;
    this.rows = this.rows.map((r) =>
      r === row
        ? {
            ...row,
            frames: row.frames.map((f) =>
              f.id === id ? { ...f, ...patch } : f,
            ),
          }
        : r,
    );
    return true;
  }

  sent(id: string, jpeg: string, width: number, height: number) {
    const now = performance.now();
    const frame: SentFrame = {
      id,
      width,
      height,
      provider: this.provider,
      atMs: now - this.origin,
      gapMs: this.lastSend === undefined ? undefined : now - this.lastSend,
      status: "sent",
      preview: `data:image/jpeg;base64,${jpeg}`,
    };
    this.lastSend = now;
    if (this.previews.length === MAX_PREVIEWS)
      this.patchFrame(this.previews.shift()!, { preview: undefined });
    this.previews.push(id);
    const group = this.rows.find(
      (r) => r.kind === "camera" && r.id === this.gallery,
    );
    if (group?.kind === "camera")
      this.put({
        ...group,
        count: group.count + 1,
        frames: [...group.frames.slice(1 - MAX_FRAME_DETAILS), frame],
      });
    else {
      this.gallery = id;
      this.put({ kind: "camera", id, count: 1, frames: [frame] });
    }
  }

  receipt(id: string, status: CameraReceipt) {
    if (this.patchFrame(id, { status })) this.changed(this.rows);
  }

  cameraClosed() {
    this.gallery = undefined;
    for (const row of this.rows)
      if (row.kind === "camera")
        for (const f of row.frames) {
          if (f.preview || f.status === "sent")
            this.patchFrame(f.id, {
              preview: undefined,
              status: f.status === "sent" ? "unconfirmed" : f.status,
            });
        }
    this.previews = [];
    this.changed(this.rows);
  }

  finish(retain: boolean) {
    this.cursor = {};
    this.gallery = undefined;
    this.previews = [];
    // cameraClosed() has already discarded previews and released outstanding receipts.
    this.rows = retain
      ? this.rows.map<TimelineEntry>((r) =>
          r.kind === "tool" && !r.output
            ? {
                ...r,
                output: { status: "outcome_unknown", code: "unconfirmed" },
              }
            : r,
        )
      : [];
    return this.rows;
  }
}
