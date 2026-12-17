import { apiPost, authService, liveAssistantApi } from "@lumoralingo/api";
import type { I18nRuntime } from "@lumoralingo/i18n";
import {
  AssistantController,
  isLocalAssistantOrigin,
  type MediaPort,
  type SessionPorts,
  type View,
} from "./controller";
import { assistantName, type ClientPorts, type Outcome } from "./domain";
import { useLiveAssistantProviders } from "./useLiveAssistantProviders";

const TOKEN_RENEWAL_LEAD_MS = 90_000;

/** Only the named Connect action grants access. Inferred choices are never saved. */
export function useAssistantConnect(
  controller: AssistantController,
  options: Parameters<typeof useLiveAssistantProviders>[0],
  openSettings: () => void,
) {
  const { status, providers, selectedProvider, isSelectable, retry } =
    useLiveAssistantProviders(options);
  const label =
    status === "error"
      ? "Retry provider lookup"
      : status !== "ready"
        ? "Checking providers…"
        : !providers.length
          ? "No live providers available"
          : !selectedProvider
            ? "Choose a provider in Settings"
            : `Connect to ${assistantName(selectedProvider)}`;
  return {
    label,
    status,
    selectedProvider,
    hasProviders: providers.length > 0,
    retry,
    disabled: status !== "error" && (status !== "ready" || !providers.length),
    canConnect: !!selectedProvider,
    start(withMicrophone = false) {
      if (status === "error") return retry();
      if (status !== "ready" || !providers.length) return;
      if (!selectedProvider) return openSettings();
      if (!isSelectable(selectedProvider)) return retry();
      void controller.start({
        provider: selectedProvider,
        withMicrophone,
        onUnavailable: retry,
      });
    },
  };
}

export function labCallControls(
  view: Omit<View, "timeline">,
  devicesAvailable = true,
  t?: I18nRuntime["t"],
) {
  const ready = view.state === "ready";
  const cameraAvailable = devicesAvailable && !!view.cameraLimits;
  const name = assistantName(view.provider);
  return {
    input: {
      label:
        t?.("settings:liveAssistant.lab.message", { provider: name }) ??
        `Message ${name}`,
      pending: view.textPending,
      canInterrupt: view.canInterrupt,
      mute:
        ready && view.profile?.conversation_mode === "full_duplex"
          ? {
              label: view.outputMuted
                ? (t?.("settings:liveAssistant.lab.unmute") ??
                  "Unmute assistant audio")
                : (t?.("settings:liveAssistant.lab.mute") ??
                  "Mute assistant audio"),
              muted: view.outputMuted,
            }
          : null,
    },
    status: {
      idle: "",
      connecting: t?.("settings:liveAssistant.connecting") ?? "Connecting…",
      ready:
        t?.("settings:liveAssistant.lab.connected", { provider: name }) ??
        `Connected to ${name}`,
      reconnecting:
        t?.("settings:liveAssistant.reconnecting") ?? "Reconnecting…",
      recovering:
        t?.("settings:liveAssistant.recovering") ?? "Restoring connection…",
    }[view.state],
    mic: {
      label: !devicesAvailable
        ? (t?.("voice:conversation.errors.microphoneUnavailableTitle") ??
          "Microphone unavailable")
        : view.mic
          ? (t?.("settings:liveAssistant.disableMic") ?? "Turn off microphone")
          : view.micStarting
            ? (t?.("settings:liveAssistant.cancelMic") ??
              "Cancel microphone request")
            : (t?.("settings:liveAssistant.enableMic") ?? "Turn on microphone"),
      active: view.mic,
      busy: view.micStarting,
      disabled: !ready || !devicesAvailable,
    },
    camera: {
      visible: view.profile?.supports_camera ?? !!view.provider,
      label:
        ready && !cameraAvailable
          ? (t?.("settings:liveAssistant.cameraUnavailable") ??
            "Camera unavailable")
          : view.cameraSharing
            ? (t?.("settings:liveAssistant.stopCamera") ??
              "Stop sharing camera")
            : view.camera
              ? (t?.("settings:liveAssistant.cancelCamera") ??
                "Cancel camera request")
              : (t?.("settings:liveAssistant.lab.shareCamera", {
                  provider: name,
                }) ?? `Share camera with ${name}`),
      active: view.cameraSharing,
      busy: !!view.camera && !view.cameraSharing,
      disabled: !ready || !cameraAvailable,
    },
    hangUpLabel: ready
      ? (t?.("settings:liveAssistant.end") ?? "End conversation")
      : (t?.("settings:liveAssistant.cancelConnection") ?? "Cancel connection"),
  };
}

export type AssistantMessageInputProps = {
  controller: AssistantController;
} & ReturnType<typeof labCallControls>["input"];

interface LabOptions {
  platform: SessionPorts["platform"];
  origin: string;
  currentOrigin(): string;
  getToken(): Promise<string | null>;
  cameraAvailable: boolean;
  liveAudio: MediaPort;
  notice(message: string): void;
  connectionNotice?: SessionPorts["connectionNotice"];
  lesson: ClientPorts & { clearEvidence(): void };
  followNavigation?: boolean;
}
export function createAssistantLab(options: LabOptions) {
  const { lesson } = options;
  return new AssistantController({
    platform: options.platform,
    followNavigation: options.followNavigation,
    media: options.liveAudio,
    cameraCapable: () => options.cameraAvailable,
    readContext: lesson.readContext,
    executeTool: (call, signal) => lesson.executeTool(call, signal),
    observeResult: lesson.observeResult,
    onSessionEnd: () => lesson.clearEvidence(),
    queryServer: (action, signal) =>
      apiPost<Outcome>("/_fixture/assistant/v2/query", action, { signal }),
    notice: options.notice,
    connectionNotice: options.connectionNotice,
    socket: async (startEventId) => {
      const { origin } = options;
      if (!isLocalAssistantOrigin(origin) || options.currentOrigin() !== origin)
        throw Error("local_only");
      const runtime = authService.captureRuntimeGuard();
      const current = () => runtime() && options.currentOrigin() === origin;
      let credential = await authService.getStoredAccessTokenProjection();
      if (!credential && !(await options.getToken())) throw Error("retired");
      if (!current()) throw Error("retired");
      // Renew a nearly expired token before the handshake can be interrupted.
      if (
        !credential ||
        credential.expiresAt - Date.now() <= TOKEN_RENEWAL_LEAD_MS
      ) {
        await authService.refreshAccessToken();
        credential = await authService.getStoredAccessTokenProjection();
      }
      if (!credential || !current()) throw Error("retired");

      const url = new URL("/_fixture/assistant/v2/live", origin).href.replace(
        /^http/,
        "ws",
      );
      const socket = new WebSocket(url, [
        "lumora-assistant-lab-v2",
        "lumora-assistant-v2",
        `bearer.${credential.accessToken}`,
      ]);
      // Keep authorization out of assistant frames. Only an authenticated
      // acknowledgement for this transport extends its deadline.
      const active = () => current() && socket.readyState === 1;
      const abort = new AbortController();
      let accessToken = credential.accessToken;
      let renewal: ReturnType<typeof setTimeout>;
      function schedule(remaining: number) {
        renewal = setTimeout(
          () => {
            void renew().catch(() => {
              if (socket.readyState === 1)
                socket.close(4001, "access_token_expired");
            });
          },
          Math.max(remaining / 2, remaining - TOKEN_RENEWAL_LEAD_MS),
        );
      }
      async function renew() {
        if (!active()) throw Error("retired");
        let fresh = await authService.getStoredAccessTokenProjection();
        if (!active()) throw Error("retired");
        if (!fresh || fresh.accessToken === accessToken) {
          await authService.refreshAccessToken();
          fresh = await authService.getStoredAccessTokenProjection();
        }
        if (!fresh || !active()) throw Error("retired");
        const remaining = await liveAssistantApi.renewLabAccess(
          startEventId,
          active,
          abort.signal,
        );
        if (!active()) return;
        accessToken = fresh.accessToken;
        schedule(remaining);
      }
      schedule(credential.expiresAt - Date.now());
      socket.addEventListener(
        "close",
        () => {
          clearTimeout(renewal);
          abort.abort();
        },
        { once: true },
      );
      return socket;
    },
  });
}
