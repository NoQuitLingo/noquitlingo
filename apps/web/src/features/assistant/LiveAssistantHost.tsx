import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ChevronDown,
  LoaderCircle,
  MessageCircle,
  Mic,
  MicOff,
  PhoneOff,
  Settings2,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
  type LucideIcon,
} from "lucide-react";
import { authService } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  ActivityAssistant,
  canUseLiveAssistant,
  createAssistantSession,
  labCallControls,
  useAssistantConnect,
  type View,
} from "@noquitlingo/shared/assistant";
import {
  useClientCapabilities,
  useContinuingClientOffer,
} from "@noquitlingo/shared/client-policy";
import { subscribeCurrentActivity } from "@noquitlingo/shared/current-activity";
import { useAuth } from "../../context/AuthContext";
import { useDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { useDeferDesktopUpdate } from "../../context/desktopUpdates";
import { useGlobalState } from "../../context/GlobalContext";
import { useToast } from "../../components/ui/Toast";
import { getAccessToken } from "../../api/auth";
import { resolveBackendOrigin } from "../../utils/backendEndpoint";
import {
  AssistantCaption,
  AssistantConversation,
  type StudyReport,
} from "./AssistantConversation";
import {
  readAssistantSettings,
  useAssistantSettings,
} from "./assistantSettings";
import { WebCameraPreview } from "./WebCameraPreview";
import { WebLabAudio } from "./WebLabAudio";
import "./liveAssistant.css";

const blockingDialog = 'dialog[open], [aria-modal="true"]';
const plate =
  "flex max-w-full shrink-0 items-center justify-end gap-1 rounded-[1.75rem] border border-border-default bg-surface-raised/95 p-1.5 shadow-lg backdrop-blur-md";
const control =
  "inline-flex size-11 shrink-0 items-center justify-center rounded-full transition-colors motion-reduce:transition-none disabled:opacity-50";

function Control({
  label,
  icon: Icon,
  onClick,
  active,
  busy,
  end,
}: {
  label: string;
  icon: LucideIcon;
  onClick(): void;
  active?: boolean;
  busy?: boolean;
  end?: boolean;
}) {
  const tone = end
    ? "bg-action-destructive-bg text-action-destructive-fg hover:bg-action-destructive-bgHover"
    : active
      ? "bg-status-success-container text-status-success-fg hover:brightness-95"
      : "text-text-primary hover:bg-action-secondary-bg";
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      aria-busy={busy}
      className={`${control} ${tone}`}
      onClick={onClick}
    >
      {busy ? (
        <LoaderCircle
          aria-hidden
          className="motion-safe:animate-spin"
          size={19}
        />
      ) : (
        <Icon aria-hidden size={19} />
      )}
    </button>
  );
}

function CallLight({
  audio,
  state,
  minimized,
}: {
  audio: WebLabAudio;
  state: View;
  minimized: boolean;
}) {
  const playing = useSyncExternalStore(audio.subscribePlaying, audio.playing);
  const phase =
    state.state !== "ready"
      ? "connecting"
      : playing && !state.outputMuted
        ? "replying"
        : state.mic
          ? "listening"
          : "quiet";
  return (
    <div
      className="assistant-ribbons"
      dir="ltr"
      data-phase={phase}
      data-mini={minimized}
      aria-hidden
    />
  );
}

export default function LiveAssistantHost() {
  const { isAuthenticated } = useAuth();
  const {
    state: { settings },
  } = useGlobalState();
  const desktop = useDesktopRuntime();
  const { pathname } = useLocation();
  const caps = useClientCapabilities();
  const scope = isAuthenticated ? authService.getSessionScope() : null;
  const preferences = useAssistantSettings(scope);
  const origin = resolveBackendOrigin();
  const eligible =
    !!scope &&
    preferences.enabled &&
    settings.showLiveAssistantShortcut &&
    !desktop.loading &&
    desktop.desktopRuntimeMode !== "local-only" &&
    !/^\/(?:login|register|auth|welcome|debug|voice)(?:\/|$)/.test(pathname);
  const offered =
    caps?.features?.beta_opt_in?.state === "available" &&
    canUseLiveAssistant(caps, origin);
  const key = JSON.stringify([origin, scope]);
  const keepHost = useContinuingClientOffer(offered, eligible ? key : null);
  if (!eligible || !scope || !keepHost) return null;
  return (
    <AssistantPanel
      key={key}
      offered={offered}
      origin={origin}
      desktop={desktop.isDesktop}
      scope={scope}
      textChat={preferences.textChat}
    />
  );
}

type Surface = "shortcut" | "trigger" | "call" | "minimized";

function AssistantPanel({
  offered,
  origin,
  desktop,
  scope,
  textChat,
}: {
  offered: boolean;
  origin: string;
  desktop: boolean;
  scope: string;
  textChat: boolean;
}) {
  const { pathname, key: page } = useLocation();
  const { locale, t } = useI18n();
  const { addToast } = useToast();
  const {
    state: { settings, preferencesHydrated },
  } = useGlobalState();
  const navigate = useNavigate();
  const dock = useRef<HTMLElement>(null);
  // Enabling the shortcut in Settings reveals Talk, never a connected call.
  const [surface, setSurface] = useState<Surface>(
    pathname === "/settings" ? "trigger" : "shortcut",
  );
  const [messages, setMessages] = useState(false);
  const [report, setReport] = useState<StudyReport | null>(null);
  const devices =
    window.isSecureContext &&
    typeof navigator.mediaDevices?.getUserMedia === "function";
  const [{ controller, audio, updateInput }] = useState(() => {
    // Keep the call across navigation, but expose only committed routes to tools.
    let input = { locale, pathname, navigate, t };
    let readingEntry = 0;
    const audio = new WebLabAudio();
    const platform = desktop ? "desktop" : "web";
    const controller = createAssistantSession({
      mode: "product",
      platform,
      origin,
      currentOrigin: resolveBackendOrigin,
      getToken: getAccessToken,
      cameraAvailable:
        devices &&
        typeof HTMLVideoElement.prototype.requestVideoFrameCallback ===
          "function",
      liveAudio: audio,
      notice: (message) =>
        addToast(message, "warning", undefined, undefined, "top"),
      connectionNotice: (reason) => {
        const { t } = input;
        if (reason === "signIn") return t("auth:session.expired");
        if (reason === "rateLimited") return t("errors:rateLimited.message");
        if (reason === "connectionFailed")
          return t("voice:conversation.errors.notStartedMessage");
        return t(`settings:liveAssistant.${reason}`);
      },
      lesson: new ActivityAssistant(
        platform,
        () => input.locale,
        () => input.pathname,
        (target, seconds) => {
          controller.cameraOff();
          if (target.kind === "passage") {
            setSurface("minimized");
            const search = new URLSearchParams({ source_id: target.source_id });
            input.navigate(
              { pathname: "/reading", search: search.toString() },
              {
                state: {
                  assistantPassage: target,
                  readingSessionKey: ++readingEntry,
                },
              },
            );
          } else if (seconds !== undefined) {
            setReport({ target, seconds });
            setMessages(true);
            setSurface("call");
          }
        },
      ),
    });
    return {
      controller,
      audio,
      updateInput(next: typeof input) {
        input = next;
      },
    };
  });
  useLayoutEffect(() => {
    updateInput({ locale, pathname, navigate, t });
  }, [updateInput, locale, pathname, navigate, t]);

  // Stream deltas and image receipts belong to the caption/chat, not the whole dock.
  const getControls = useMemo(() => {
    let previous: View | undefined;
    return () => {
      const next = controller.get();
      if (
        !previous ||
        (Object.keys(next) as (keyof View)[]).some(
          (key) => key !== "timeline" && previous?.[key] !== next[key],
        )
      )
        previous = { ...next, timeline: [] };
      return previous;
    };
  }, [controller]);
  const state = useSyncExternalStore(controller.subscribe, getControls);
  const idle = state.state === "idle";
  useDeferDesktopUpdate(!idle);
  const ready = state.state === "ready";
  const minimized = !idle && surface === "minimized";
  const trigger = idle && (surface === "trigger" || surface === "call");
  const showChat = ready && messages && (textChat || !!report);
  const openSettings = () => {
    setSurface("shortcut");
    navigate("/settings#live-assistant");
  };
  const connect = useAssistantConnect(
    controller,
    {
      savedModel: settings.liveAssistantModel,
      enabled: offered && preferencesHydrated !== false && trigger,
    },
    openSettings,
  );

  useEffect(() => {
    const stop = () => {
      controller.stop();
      setMessages(false);
      setReport(null);
      setSurface("shortcut");
    };
    const hidden = () => {
      if (document.hidden) stop();
    };
    const unsubscribe = subscribeCurrentActivity(controller.refreshScene);
    const retire = authService.subscribeRuntimeRetirement(stop);
    window.addEventListener("pagehide", stop);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      unsubscribe();
      retire();
      window.removeEventListener("pagehide", stop);
      document.removeEventListener("visibilitychange", hidden);
      controller.stop();
    };
  }, [controller]);
  useLayoutEffect(() => {
    controller.cameraOff();
    setMessages(false);
    setReport(null);
    controller.refreshScene();
  }, [controller, page]);
  useLayoutEffect(() => {
    if (!state.camera) return;
    // App modals move focus inside the dialog and can cover the preview and Stop.
    const onFocus = (event: FocusEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest(blockingDialog)
      )
        controller.cameraOff();
    };
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, [controller, state.camera]);
  useLayoutEffect(() => {
    if (!textChat) setMessages(false);
  }, [textChat]);
  useEffect(() => {
    if (!trigger) return;
    const dismiss = (event: PointerEvent) => {
      if (!dock.current?.contains(event.target as Node)) setSurface("shortcut");
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [trigger]);

  // An expired offer may keep the same call mounted, never a new launcher.
  if (idle && !offered) return null;
  const call = labCallControls(state, devices, t);
  const waiting = connect.status === "loading" || connect.status === "idle";
  const choose =
    connect.status === "ready" && connect.hasModels && !connect.canConnect;
  const talk = t(
    choose ? "common:actions.openSettings" : "settings:liveAssistant.talk",
  );
  const focusControl = () =>
    requestAnimationFrame(() =>
      dock.current
        ?.querySelector<HTMLButtonElement>(
          "[data-controls] button:not(:disabled)",
        )
        ?.focus({ preventScroll: true }),
    );
  function start(mic: boolean) {
    if (
      document.hidden ||
      controller.get().state !== "idle" ||
      waiting ||
      authService.getSessionScope() !== scope
    )
      return;
    // Storage events from another tab may not have reached React yet.
    const grants = readAssistantSettings(scope);
    if (
      !grants.enabled ||
      (!mic && (!grants.textChat || !connect.supportsText))
    )
      return;
    if (!offered || !connect.hasModels) return;
    if (choose) return openSettings();
    if (mic && !devices) {
      addToast(
        t("voice:conversation.errors.microphoneUnavailableTitle"),
        "warning",
      );
      return;
    }
    controller.setSelection(grants.tools);
    setReport(null);
    setMessages(!mic);
    setSurface("call");
    connect.start(mic);
    focusControl();
  }
  function minimize() {
    controller.cameraOff();
    setMessages(false);
    setReport(null);
    setSurface(idle ? "shortcut" : "minimized");
    focusControl();
  }
  function closeChat() {
    setMessages(false);
    setReport(null);
    focusControl();
  }
  function toggleCamera() {
    if (state.camera) return controller.cameraOff();
    if (document.hidden || document.querySelector(blockingDialog)) return;
    if (call.camera.disabled) {
      addToast(
        t("settings:liveAssistant.cameraUnavailable"),
        "warning",
        undefined,
        undefined,
        "top",
      );
      return;
    }
    setMessages(false);
    setReport(null);
    controller.cameraOn();
  }
  const resume = t("settings:liveAssistant.resumeStatus", {
    status: ready
      ? t(
          state.mic
            ? "settings:liveAssistant.micOn"
            : state.micStarting
              ? "voice:conversation.status.requestingMicrophone"
              : "settings:liveAssistant.micOff",
        )
      : call.status,
  });
  const shortcutLabel = minimized ? resume : t("settings:liveAssistant.open");
  const TalkIcon = waiting ? LoaderCircle : choose ? Settings2 : Mic;
  return (
    <>
      {!idle && <CallLight audio={audio} state={state} minimized={minimized} />}
      <aside
        ref={dock}
        aria-label={t("settings:liveAssistant.title")}
        className="assistant-dock pointer-events-none flex flex-col items-end gap-3 text-text-primary"
        onKeyDown={(event) => {
          if (
            event.key !== "Escape" ||
            event.nativeEvent.isComposing ||
            minimized ||
            surface === "shortcut"
          )
            return;
          event.stopPropagation();
          if (showChat) closeChat();
          else minimize();
        }}
      >
        {(idle && !trigger) || minimized ? (
          <div data-controls>
            <button
              type="button"
              title={shortcutLabel}
              aria-label={shortcutLabel}
              className="relative flex size-12 items-center justify-center rounded-2xl border border-border-strong bg-surface-raised shadow-lg hover:bg-surface-cardHover"
              onClick={() => {
                setSurface(minimized ? "call" : "trigger");
                focusControl();
              }}
            >
              {minimized && (!ready || state.micStarting) ? (
                <LoaderCircle size={21} className="motion-safe:animate-spin" />
              ) : minimized && !state.mic ? (
                <MicOff size={21} />
              ) : (
                <Mic size={21} />
              )}
              {minimized && state.mic && (
                <span className="absolute end-1.5 top-1.5 size-2 rounded-full bg-status-success-fg" />
              )}
            </button>
          </div>
        ) : trigger ? (
          <div className={plate} data-controls>
            <button
              className="inline-flex min-h-11 min-w-0 items-center justify-center gap-2 rounded-full bg-action-primary-bg px-3 text-sm font-semibold text-action-primary-fg [overflow-wrap:anywhere] hover:bg-action-primary-bgHover sm:px-5"
              type="button"
              aria-busy={waiting}
              aria-disabled={waiting}
              onClick={() => start(true)}
              aria-description={
                connect.canConnect ? connect.label(t, true) : undefined
              }
            >
              <TalkIcon
                aria-hidden
                size={18}
                className={waiting ? "motion-safe:animate-spin" : ""}
              />
              {talk}
            </button>
            {textChat && connect.canConnect && connect.supportsText && (
              <button
                className="min-h-11 min-w-0 rounded-full px-1.5 text-sm font-medium [overflow-wrap:anywhere] hover:bg-action-secondary-bg sm:px-3"
                type="button"
                aria-label={connect.label(t, false)}
                onClick={() => start(false)}
              >
                {t("settings:liveAssistant.connectWithoutMic")}
              </button>
            )}
            <Control
              icon={X}
              label={t("common:actions.close")}
              onClick={minimize}
            />
          </div>
        ) : (
          <>
            {showChat ? (
              <AssistantConversation
                controller={controller}
                chat={textChat}
                supportsText={call.input.supportsText}
                report={report}
                status={call.status}
                close={closeChat}
                minimize={minimize}
              />
            ) : (
              ready && <AssistantCaption controller={controller} key={page} />
            )}
            {state.camera && (
              <div className="relative aspect-video w-56 max-w-full overflow-hidden rounded-2xl border border-border-strong bg-surface-raised shadow-lg">
                <WebCameraPreview
                  capture={state.camera}
                  startOnProviderEdge={
                    state.provider === "gemini" &&
                    state.profile?.camera_mode !== "continuous"
                  }
                />
              </div>
            )}
            <div data-controls className={`${plate} flex-wrap`}>
              <span
                role="status"
                className={
                  ready ? "sr-only" : "flex items-center gap-2 px-3 text-sm"
                }
              >
                {!ready && (
                  <LoaderCircle
                    aria-hidden
                    size={16}
                    className="motion-safe:animate-spin"
                  />
                )}
                {call.status}
              </span>
              {ready && (
                <>
                  {textChat && (
                    <Control
                      icon={MessageCircle}
                      label={t("settings:liveAssistant.message")}
                      active={showChat}
                      onClick={() => {
                        if (showChat) return closeChat();
                        controller.cameraOff();
                        setMessages(true);
                      }}
                    />
                  )}
                  {call.input.mute && (
                    <Control
                      icon={state.outputMuted ? VolumeX : Volume2}
                      label={call.input.mute.label}
                      onClick={() => controller.toggleOutputMute()}
                    />
                  )}
                  <Control
                    icon={state.mic ? Mic : MicOff}
                    label={call.mic.label}
                    active={state.mic}
                    busy={state.micStarting}
                    onClick={() => {
                      if (state.mic || state.micStarting) controller.micOff();
                      else if (!devices) addToast(call.mic.label, "warning");
                      else if (!document.hidden) void controller.micOn();
                    }}
                  />
                  {call.camera.visible && (
                    <Control
                      icon={state.camera ? Video : VideoOff}
                      label={call.camera.label}
                      active={call.camera.active}
                      busy={call.camera.busy}
                      onClick={toggleCamera}
                    />
                  )}
                </>
              )}
              <Control
                icon={PhoneOff}
                end
                label={call.hangUpLabel}
                onClick={() => {
                  controller.stop();
                  setMessages(false);
                  setReport(null);
                  setSurface("shortcut");
                  focusControl();
                }}
              />
              <Control
                icon={ChevronDown}
                label={t("settings:liveAssistant.minimize")}
                onClick={minimize}
              />
            </div>
          </>
        )}
      </aside>
    </>
  );
}
