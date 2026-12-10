import { AssistantController, isLocalAssistantOrigin, type MediaPort, type SessionPorts, type View } from "./controller";
import { clientTools, type Call, type ClientPorts, type ContextWindow, type Name, type Outcome, type Passage, type Segment, type Target } from "./domain";

const clip: Segment = { source_id: "podcast:lab-clock", revision: "lab-v1", index: 0, start_sec: 12, end_sec: 16, text: "The clock struck twelve as the train pulled in." };
const passage: Passage = { kind: "passage", source_id: "epub:lab:arrival", revision: "lab-v1", sentence_index: 3, quote: "The conductor raised a lantern beside the train." };
const stale: Outcome = { status:"stale", code:"target_changed" };
const sameTarget = (a: Target, b: Target) => a.kind === "passage" ? b.kind === a.kind && a.source_id === b.source_id && a.revision === b.revision && a.sentence_index === b.sentence_index && a.quote === b.quote : b.kind === a.kind && a.start_date === b.start_date && a.end_date === b.end_date && a.timezone === b.timezone;

const descriptions: Record<Name, string> = {
  read_context: "Read the current sentence, selection or playback position.",
  find_local_highlight: "Find a highlight in this device’s simulated notes.",
  find_saved_content: "Find a highlight in the simulated synced library.",
  recorded_study_time: "Get recorded study time for a date range.",
  open_destination: "Open a passage or study report returned by a tool.",
  seek: "Move playback to a position in the clip.",
  set_speed: "Change the playback speed.",
  repeat_segment: "Replay one observed segment.",
};

export function labToolList(actions: readonly Name[]) {
  // The server always admits its two query tools, independently of scene actions.
  const names = new Set<Name>([...actions, "find_saved_content", "recorded_study_time"]);
  return Array.from(names, name => ({name, description:descriptions[name]}));
}

export function labCallControls(view: View, devicesAvailable = true) {
  const ready = view.state === "ready";
  const cameraAvailable = devicesAvailable && !!view.cameraLimits;
  return {
    status: {idle:"", connecting:"Connecting…", ready:"Connected to Gemini", reconnecting:"Reconnecting…"}[view.state],
    mic: {
      label: !devicesAvailable ? "Microphone unavailable" : view.mic ? "Turn off microphone" : view.micStarting ? "Cancel microphone request" : "Turn on microphone",
      active: view.mic, busy: view.micStarting, disabled: !ready || !devicesAvailable,
    },
    camera: {
      label: ready && !cameraAvailable ? "Camera unavailable" : view.cameraSharing ? "Stop sharing camera" : view.camera ? "Cancel camera request" : "Share camera with Gemini",
      active: view.cameraSharing, busy: !!view.camera && !view.cameraSharing, disabled: !ready || !cameraAvailable,
    },
    hangUpLabel: ready ? "End conversation" : "Cancel connection",
  };
}

/** Session-local tool effects. The lab never navigates or changes a real player. */
class LabScene implements ClientPorts {
  private destination: Target | null = null;
  private speed = 1;
  private position = clip.start_sec;
  private targets: Target[] = [];

  readContext(): ContextWindow {
    const d = this.destination;
    const segment = !d && this.position >= clip.start_sec && this.position <= clip.end_sec ? clip : null;
    return {name:"read_context", segments:d ? [] : [clip], snapshot:{ revision:0, observed_ms:Date.now(), timezone:"UTC",
      scene:d?.kind ?? "listening", source_id:d ? (d.kind === "passage" ? d.source_id : null) : clip.source_id,
      selection:d?.kind === "passage" ? d.quote : null, sentence:d?.kind === "passage" ? d.quote : segment?.text ?? null,
      player:d ? null : {source_id:clip.source_id, playing:false, position_sec:this.position, speed:this.speed, segment},
      actions:d ? ["read_context", "find_local_highlight", "open_destination"] : [...clientTools] }};
  }
  executeTool({action}: Call): Outcome {
    switch (action.name) {
      case "read_context": return {status:"succeeded",data:this.readContext()};
      case "find_local_highlight": {
        const match = passage.quote.toLowerCase().includes(action.query.trim().toLowerCase());
        return {status:"succeeded", data:{name:action.name,coverage:"complete",entries:match ? [{term:"conductor",provenance:"device_note",target:passage}] : []}};
      }
      case "open_destination":
        if (!this.targets.some(t => sameTarget(t, action.target))) return stale;
        this.destination = action.target;
        return {status:"succeeded",data:{name:action.name,target:action.target}};
      case "set_speed":
        if (this.destination || action.source_id !== clip.source_id) return stale;
        this.speed = action.speed;
        return {status:"succeeded",data:{name:action.name,source_id:clip.source_id,applied_speed:this.speed}};
      case "seek":
        if (this.destination || action.source_id !== clip.source_id || action.position_sec > 60) return stale;
        this.position = action.position_sec;
        return {status:"succeeded",data:{name:action.name,source_id:clip.source_id,position_sec:this.position}};
      case "repeat_segment": {
        const t = action.segment;
        if (this.destination || t.source_id !== clip.source_id || t.revision !== clip.revision || t.index !== clip.index || t.start_sec !== clip.start_sec || t.end_sec !== clip.end_sec || t.text !== clip.text) return stale;
        this.position = clip.end_sec;
        return {status:"succeeded",data:{name:action.name,segment:clip,applied_speed:this.speed,stopped_at_sec:this.position}};
      }
      default: return {status:"unsupported",code:"not_available"};
    }
  }
  observeResult(result: Outcome) {
    if (result.status !== "succeeded") return;
    const data = result.data;
    if (data.name === "recorded_study_time") this.targets.push(data.target);
    else if (data.name === "find_saved_content" || data.name === "find_local_highlight") this.targets.push(...data.entries.map(e => e.target));
    else return;
    this.targets = this.targets.slice(-64);
  }
}

interface LabOptions {
  platform: SessionPorts["platform"]; origin: string; currentOrigin(): string; getToken(): Promise<string | null>;
  cameraAvailable: boolean; liveAudio: MediaPort; notice(message: string): void;
}
export function createAssistantLab(options: LabOptions) {
  let scene = new LabScene();
  return new AssistantController({
    platform:options.platform, media:options.liveAudio, cameraCapable:() => options.cameraAvailable,
    readContext:() => scene.readContext(), executeTool:call => scene.executeTool(call), observeResult:r => scene.observeResult(r),
    onSessionEnd:() => { scene = new LabScene(); },
    notice:options.notice,
    socket:async () => {
      const {origin} = options;
      if (!isLocalAssistantOrigin(origin) || options.currentOrigin() !== origin) throw Error("local_only");
      const token = await options.getToken();
      if (!token || options.currentOrigin() !== origin) throw Error("retired");
      const url = new URL("/_fixture/assistant/v2/live", origin).href.replace(/^http/, "ws");
      return new WebSocket(url, ["lumora-assistant-lab-v2", "lumora-assistant-v2", `bearer.${token}`]);
    },
  });
}
