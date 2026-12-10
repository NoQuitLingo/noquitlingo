import { apiPost } from "@lumoralingo/api";
import { AssistantController, isLocalAssistantOrigin, type MediaPort, type SessionPorts, type View } from "./controller";
import type { Outcome } from "./domain";
import type { AssistantLesson } from "./lesson";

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

interface LabOptions {
  platform: SessionPorts["platform"]; origin: string; currentOrigin(): string; getToken(): Promise<string | null>;
  cameraAvailable: boolean; liveAudio: MediaPort; notice(message: string): void; lesson: AssistantLesson;
}
export function createAssistantLab(options: LabOptions) {
  const {lesson}=options;
  return new AssistantController({
    platform:options.platform, media:options.liveAudio, cameraCapable:() => options.cameraAvailable,
    readContext:lesson.readContext, executeTool:(call,signal)=>lesson.executeTool(call,signal), observeResult:lesson.observeResult,
    onSessionEnd:()=>lesson.clearEvidence(),
    queryServer:(action,signal)=>apiPost<Outcome>("/_fixture/assistant/v2/query",action,{signal}),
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
