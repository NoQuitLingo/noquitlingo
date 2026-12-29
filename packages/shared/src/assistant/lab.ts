import {
  apiPost,
  authService,
  liveAssistantApi,
  type ClientCapabilities,
  type LiveAssistantModelId,
} from "@noquitlingo/api";
import type { I18nRuntime } from "@noquitlingo/i18n";
import {
  getClientCapabilitiesSnapshot,
  watchClientOffer,
} from "../client-policy/runtime";
import {
  AssistantController,
  isLocalAssistantOrigin,
  type MediaPort,
  type SessionPorts,
  type View,
} from "./controller";
import { assistantName, type ClientPorts, type Outcome } from "./domain";
import { compactAudioSuffix } from "./mediaCapabilities";
import {
  liveAssistantFeature,
  useLiveAssistantModels,
  type AssistantSurface,
} from "./useLiveAssistantModels";
import {
  createBackendResolver,
  validateBackendOriginInput,
} from "../utils/backendEndpointResolver";

const TOKEN_RENEWAL_LEAD_MS = 90_000;

/** Only the named Connect action grants access. Inferred choices are never saved. */
export function useAssistantConnect(
  controller: Pick<AssistantController, "start">,
  {
    enabled,
    savedModel,
  }: { enabled: boolean; savedModel: LiveAssistantModelId | null | undefined },
  openSettings: () => void,
) {
  const {
    status,
    feature,
    models,
    selectedModel,
    pickerAvailable,
    isSelectable,
    retry,
  } = useLiveAssistantModels(savedModel);
  // The standalone Lab can still run checks when the server hides Beta settings.
  const canChoose = models.length > 0 && pickerAvailable;
  const supportsText = selectedModel?.supports_text !== false;
  return {
    supportsText,
    status: enabled ? status : "idle",
    hasModels: models.length > 0,
    disabled: !enabled || (!selectedModel && !canChoose),
    canConnect: enabled && !!selectedModel,
    label(t: I18nRuntime["t"], withMicrophone: boolean) {
      if (!enabled || status === "loading") return t("common:status.loading");
      if (!models.length) return t("settings:liveAssistant.noModels");
      if (!selectedModel)
        return canChoose
          ? t("common:actions.openSettings")
          : t("voice:lab.errors.liveUnavailableTitle");
      return t(
        withMicrophone
          ? "settings:liveAssistant.lab.connectWithMic"
          : "settings:liveAssistant.lab.connectWithoutMic",
        { model: selectedModel.name },
      );
    },
    start(withMicrophone = false) {
      if (!enabled || status !== "ready") return;
      if (!feature || !models.length) return;
      if (!selectedModel) {
        if (canChoose) openSettings();
        return;
      }
      if ((!withMicrophone && !supportsText) || !isSelectable(selectedModel.id))
        return;
      const { id: modelId, provider } = selectedModel;
      const { surface } = feature;
      const offered = (
        snapshot: Parameters<typeof liveAssistantFeature>[0],
      ) => {
        const next = liveAssistantFeature(snapshot);
        return (
          next?.surface === surface &&
          next.models.some(
            (model) =>
              model.id === modelId &&
              model.provider === provider &&
              (withMicrophone || model.supports_text !== false),
          )
        );
      };
      void controller.start({
        provider,
        modelId,
        surface,
        canStart: () => offered(getClientCapabilitiesSnapshot()),
        watchOffer: (withdraw) => watchClientOffer(offered, withdraw),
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
      supportsText: view.profile?.supports_text !== false,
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
      visible: !!view.cameraLimits,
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

type AssistantMode = "product" | "lab";

function allowedOrigin(
  origin: string,
  surface: AssistantSurface,
  mode: AssistantMode,
) {
  const parsed = validateBackendOriginInput(origin);
  if (!parsed.ok) return false;
  // Neither a remote capability response nor a developer UI can opt a remote
  // server into fixture paths, diagnostic subprotocols or Lab token renewal.
  return (
    isLocalAssistantOrigin(parsed.origin) ||
    (mode === "product" &&
      surface === "api" &&
      parsed.origin.startsWith("https://"))
  );
}

// An empty API base on the Web means same-origin requests, not an arbitrary override.
function authenticatedOrigin() {
  return authService.getBaseUrl() || globalThis.location?.origin || "";
}

export function canUseLiveAssistant(
  caps: ClientCapabilities | null | undefined,
  origin = authenticatedOrigin(),
) {
  const feature = liveAssistantFeature(caps);
  return (
    !!feature?.models.length &&
    origin === authenticatedOrigin() &&
    allowedOrigin(origin, feature.surface, "product")
  );
}

interface AssistantOptions {
  mode: AssistantMode;
  platform: SessionPorts["platform"];
  origin: string;
  currentOrigin(): string;
  getToken(): Promise<string | null>;
  cameraAvailable: boolean;
  liveAudio: MediaPort;
  notice(message: string): void;
  connectionNotice?: SessionPorts["connectionNotice"];
  lesson: ClientPorts & { clearEvidence(): void };
}

export function createAssistantSession(options: AssistantOptions) {
  const { lesson, origin, mode } = options;
  const scope = authService.getSessionScope();
  const bound = () =>
    !!scope &&
    authService.getSessionScope() === scope &&
    authenticatedOrigin() === origin &&
    options.currentOrigin() === origin;
  const assertTarget = (surface: AssistantSurface) => {
    if (!bound() || !allowedOrigin(origin, surface, mode))
      throw Error("retired");
  };
  return new AssistantController({
    platform: options.platform,
    followNavigation: mode === "product",
    preferImmediateSpeechFrame: mode === "product",
    media: options.liveAudio,
    cameraCapable: () => options.cameraAvailable,
    readContext: lesson.readContext,
    executeTool: (call, signal) => lesson.executeTool(call, signal),
    observeResult: lesson.observeResult,
    onSessionEnd: () => lesson.clearEvidence(),
    queryServer: (action, signal, surface) => {
      assertTarget(surface);
      const path =
        surface === "fixture"
          ? "/api/_fixture/assistant/v2/query"
          : "/api/assistant/v2/query";
      return apiPost<Outcome>(path, action, { signal });
    },
    notice: options.notice,
    connectionNotice: options.connectionNotice,
    socket: async (startEventId, surface, canOpen) => {
      assertTarget(surface);
      const runtime = authService.captureRuntimeGuard();
      const current = () => runtime() && bound();
      let credential = await authService.getStoredAccessTokenProjection();
      if (!current()) throw Error("retired");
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

      const path =
        surface === "fixture"
          ? "/_fixture/assistant/v2/live"
          : "/api/assistant/v2/ws";
      const url = createBackendResolver(origin).resolveWsUrl(path);
      if (!canOpen()) return null;
      const protocols = [
        ...(surface === "fixture" ? ["noquitlingo-assistant-lab-v2"] : []),
        "noquitlingo-assistant-v2",
      ];
      // An older server can select the original PCM subprotocol instead.
      const socket = new WebSocket(url, [
        ...(options.liveAudio.compactAudio
          ? protocols.map((p) => p + compactAudioSuffix)
          : []),
        ...protocols,
        `bearer.${credential.accessToken}`,
      ]);
      if (surface !== "fixture") return socket;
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
