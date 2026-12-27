import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import {
  Clock,
  Mic,
  MicOff,
  Phone,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  type LucideIcon,
} from "lucide-react";
import {
  type AssistantMessageInputProps,
  useAssistantConnect,
  cameraGroupLabel,
  cameraPreviewHint,
  createAssistantSession,
  frameLabel,
  isLocalAssistantOrigin,
  liveAssistantFeature,
  labCallControls,
  AssistantLesson,
  messageLabel,
  useAssistantHistoryScroll,
  type AssistantController,
  type CameraGroup,
  type ToolUse,
  type View as AssistantView,
} from "@noquitlingo/shared/assistant";
import { BackChevronIcon } from "../../components/ui/DirectionalIcons";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  useClientCapabilities,
  useContinuingClientOffer,
} from "@noquitlingo/shared/client-policy";
import { useGlobalState } from "../../context/GlobalContext";
import { useAuth } from "../../context/AuthContext";
import { useDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { useToast } from "../../components/ui/Toast";
import { getAccessToken } from "../../api/auth";
import { resolveBackendOrigin } from "../../utils/backendEndpoint";
import { getWebI18nRuntime } from "../../i18n/webI18n";
import { LessonWorkbench } from "./LessonWorkbench";
import { WebCameraPreview } from "./WebCameraPreview";
import { WebLabAudio } from "./WebLabAudio";

const card = "space-y-3 rounded-xl border border-border bg-surface-card p-4";
const button =
  "rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-surface-cardHover disabled:opacity-50";
const payload =
  "whitespace-pre-wrap break-words rounded bg-surface-canvas p-3 text-xs";
const callButton =
  "relative inline-flex h-12 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50 disabled:opacity-50";
const callTone = {
  primary:
    "bg-action-primary-bg text-action-primary-fg enabled:hover:bg-action-primary-bgHover enabled:active:bg-action-primary-bgPressed",
  secondary:
    "bg-action-secondary-bg text-action-secondary-fg enabled:hover:bg-action-secondary-bgHover enabled:active:bg-action-secondary-bgPressed",
  destructive:
    "bg-action-destructive-bg text-action-destructive-fg enabled:hover:bg-action-destructive-bgHover enabled:active:bg-action-destructive-bgPressed",
};

function CallButton({
  label,
  icon: Icon,
  active,
  busy,
  disabled,
  hangUp,
  onClick,
}: {
  label: string;
  icon: LucideIcon;
  active?: boolean;
  busy?: boolean;
  disabled?: boolean;
  hangUp?: boolean;
  onClick(): void;
}) {
  const tone = hangUp ? "destructive" : active ? "primary" : "secondary";
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-busy={busy}
      disabled={disabled}
      className={`${callButton} w-12 ${callTone[tone]}`}
      onClick={onClick}
    >
      <Icon
        aria-hidden="true"
        size={22}
        className={hangUp ? "rotate-[135deg]" : undefined}
      />
      {busy && (
        <Clock
          aria-hidden="true"
          size={14}
          className="absolute bottom-2 right-2 rounded-full bg-action-secondary-bg"
        />
      )}
    </button>
  );
}

export const AssistantToolRow = memo(function AssistantToolRow({
  tool,
  onInspect,
}: {
  tool: ToolUse;
  onInspect(): void;
}) {
  const { t } = useI18n();
  return (
    <details>
      <summary className="cursor-pointer py-2" onClick={onInspect}>
        <code className="text-sm">{tool.name}</code>
        <span className="ml-2 text-xs text-text-secondary">
          {tool.output?.status ?? "running"}
        </span>
      </summary>
      <dl className="space-y-1">
        <dt className="text-sm font-semibold">
          {t("settings:liveAssistant.lab.inputLabel")}
        </dt>
        <dd>
          <pre className={payload}>
            {tool.input === undefined
              ? "Input not received."
              : JSON.stringify(tool.input, null, 2)}
          </pre>
        </dd>
        <dt className="text-sm font-semibold">
          {t("settings:liveAssistant.lab.outputLabel")}
        </dt>
        <dd>
          <pre className={payload}>
            {tool.output === undefined
              ? t("settings:liveAssistant.lab.waiting")
              : JSON.stringify(tool.output, null, 2)}
          </pre>
        </dd>
      </dl>
    </details>
  );
});

const FrameRow = memo(function FrameRow({
  group,
  onInspect,
}: {
  group: CameraGroup;
  onInspect(): void;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [fitWidth, setFitWidth] = useState(false);
  return (
    <details onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary className="cursor-pointer py-2 text-sm" onClick={onInspect}>
        {cameraGroupLabel(group)}
      </summary>
      {expanded && (
        <div className="space-y-2">
          {group.frames.some((f) => f.preview) && (
            <div className="space-y-1">
              <button className={button} onClick={() => setFitWidth(!fitWidth)}>
                {fitWidth ? "Show actual pixels" : "Fit to width"}
              </button>
              <p className="text-xs text-text-secondary">{cameraPreviewHint}</p>
            </div>
          )}
          {group.count > group.frames.length && (
            <p className="text-xs text-text-secondary">
              {t("settings:liveAssistant.lab.latestSends", {
                total: group.frames.length,
              })}
            </p>
          )}
          {group.frames.map((f) => (
            <figure key={f.id}>
              <figcaption className="text-xs text-text-secondary">
                {frameLabel(f)}
              </figcaption>
              {f.preview && (
                <img
                  className="block h-auto max-w-full rounded"
                  src={f.preview}
                  alt={t("settings:liveAssistant.lab.sentFrame", {
                    width: f.width,
                    height: f.height,
                  })}
                  width={f.width}
                  height={f.height}
                  style={{
                    width: fitWidth
                      ? "100%"
                      : f.width / (window.devicePixelRatio || 1),
                  }}
                />
              )}
            </figure>
          ))}
          {group.frames.some((f) => !f.preview) && (
            <p className="text-xs text-text-secondary">
              {t("settings:liveAssistant.lab.previewLimit")}
            </p>
          )}
        </div>
      )}
    </details>
  );
});

function HistoryPane({
  state,
  floating,
  lesson,
  controller,
}: {
  state: AssistantView;
  floating: boolean;
  lesson: AssistantLesson;
  controller: AssistantController;
}) {
  const { t } = useI18n();
  const conversation = t("voice:lab.transcriptionTools.conversation");
  const scroll = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const hasRows = state.timeline.length > 0;
  const toEnd = useCallback(() => {
    const el = scroll.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);
  const { measure, inspect, jumpToLatest, showJump } =
    useAssistantHistoryScroll(hasRows && state.state !== "idle", toEnd);
  const readPosition = useCallback(
    (source: "scroll" | "layout") => {
      const el = scroll.current;
      if (el)
        measure(source, {
          contentHeight: el.scrollHeight,
          viewportHeight: el.clientHeight,
          offsetY: el.scrollTop,
        });
    },
    [measure],
  );
  useLayoutEffect(() => {
    if (!hasRows || !scroll.current || !content.current) return;
    const onResize = () => readPosition("layout");
    onResize();
    const observer = new ResizeObserver(onResize);
    observer.observe(scroll.current);
    observer.observe(content.current);
    return () => observer.disconnect();
  }, [hasRows, readPosition]);

  return (
    <div
      className={
        floating
          ? "absolute inset-x-3 bottom-3 z-10 flex max-h-[45%] max-w-lg flex-col overflow-hidden rounded-2xl border border-border-default bg-surface-card/80"
          : "relative mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col"
      }
    >
      <div
        ref={scroll}
        role="region"
        aria-label={t("settings:liveAssistant.lab.history")}
        tabIndex={0}
        className={`min-h-0 overflow-y-auto overscroll-y-contain ${floating ? "p-3" : "flex-1 p-4 md:px-6"}`}
        onScroll={() => readPosition("scroll")}
      >
        <div ref={content} className="space-y-3">
          <LessonWorkbench
            owner={lesson}
            controller={controller}
            state={state}
          />
          {hasRows && (
            <section className="space-y-2" aria-label={conversation}>
              <h2 className="text-lg font-semibold">{conversation}</h2>
              <ol className="space-y-2">
                {state.timeline.map((entry) => (
                  <li key={`${entry.kind}:${entry.id}`}>
                    {entry.kind === "message" ? (
                      <>
                        <p className="text-sm font-semibold text-text-secondary">
                          {messageLabel(entry)}
                        </p>
                        {entry.text && (
                          <p className="whitespace-pre-wrap break-words">
                            {entry.text}
                          </p>
                        )}
                      </>
                    ) : entry.kind === "camera" ? (
                      <FrameRow group={entry} onInspect={inspect} />
                    ) : (
                      <AssistantToolRow tool={entry} onInspect={inspect} />
                    )}
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>
      </div>
      {showJump && (
        <button
          className={`${button} absolute bottom-2 left-1/2 -translate-x-1/2 whitespace-nowrap bg-surface-card shadow-soft`}
          onClick={jumpToLatest}
        >
          {t("settings:liveAssistant.lab.jumpToLatest")}
        </button>
      )}
    </div>
  );
}

export default function AssistantLabPage() {
  const { t } = useI18n();
  const { isAuthenticated, user } = useAuth();
  const desktop = useDesktopRuntime();
  const caps = useClientCapabilities();
  const admitted = useContinuingClientOffer(
    !!liveAssistantFeature(caps),
    user ? String(user.id) : null,
  );
  if (desktop.loading || caps === undefined) return null;
  if (
    !import.meta.env.DEV ||
    !isAuthenticated ||
    !admitted ||
    desktop.desktopRuntimeMode === "local-only"
  )
    return <Navigate to="/nav" replace />;
  const origin = resolveBackendOrigin();
  if (!isLocalAssistantOrigin(origin))
    return (
      <main aria-label={t("settings:liveAssistant.lab.title")} className={card}>
        <p>{t("settings:liveAssistant.lab.signInLocal")}</p>
        <Link to="/debug/voice-lab">
          {t("settings:liveAssistant.lab.backToVoiceLab")}
        </Link>
      </main>
    );
  return (
    <Session
      key={JSON.stringify([origin, user?.id])}
      origin={origin}
      desktop={desktop.isDesktop}
    />
  );
}

function Session({ origin, desktop }: { origin: string; desktop: boolean }) {
  const { t } = useI18n();
  const { addToast } = useToast();
  const [lesson] = useState(
    () =>
      new AssistantLesson(
        desktop ? "desktop" : "web",
        () => getWebI18nRuntime().locale,
      ),
  );
  const canUseDevices =
    window.isSecureContext &&
    typeof navigator.mediaDevices?.getUserMedia === "function";
  const [controller] = useState(() =>
    createAssistantSession({
      mode: "lab",
      platform: desktop ? "desktop" : "web",
      lesson,
      origin,
      currentOrigin: resolveBackendOrigin,
      getToken: getAccessToken,
      cameraAvailable:
        canUseDevices &&
        typeof HTMLVideoElement.prototype.requestVideoFrameCallback ===
          "function",
      liveAudio: new WebLabAudio(),
      notice: (text) => addToast(text, "warning"),
    }),
  );
  const state = useSyncExternalStore(controller.subscribe, controller.get);
  const {
    state: { settings, preferencesHydrated },
  } = useGlobalState();
  const navigate = useNavigate();
  const connect = useAssistantConnect(
    controller,
    {
      enabled: preferencesHydrated !== false && state.state === "idle",
      savedModel: settings.liveAssistantModel,
    },
    () => navigate("/settings#live-assistant"),
  );
  useEffect(() => {
    const stop = () => {
      controller.stop();
      lesson.close();
    };
    const hide = () => {
      if (document.hidden) stop();
    };
    window.addEventListener("pagehide", stop);
    document.addEventListener("visibilitychange", hide);
    const html = document.documentElement,
      body = document.body;
    const prevHtml = html.style.overflow,
      prevBody = body.style.overflow;
    html.style.overflow = body.style.overflow = "hidden";
    return () => {
      html.style.overflow = prevHtml;
      body.style.overflow = prevBody;
      window.removeEventListener("pagehide", stop);
      document.removeEventListener("visibilitychange", hide);
      stop();
    };
  }, [controller, lesson]);

  const ready = state.state === "ready";
  const camera = ready ? state.camera : undefined;
  const call = labCallControls(state, canUseDevices, t);
  const micRequired = connect.canConnect && !connect.supportsText;
  const startWithMic = canUseDevices || micRequired;
  const inputControls = ready && (
    <AssistantMessageInput controller={controller} {...call.input} />
  );
  const backToVoiceLab = t("settings:liveAssistant.lab.backToVoiceLab");
  return (
    <main
      aria-label={t("settings:liveAssistant.lab.title")}
      className="fixed inset-x-0 bottom-0 top-[max(var(--noquitlingo-titlebar-height,0px),env(safe-area-inset-top,0px))] flex flex-col overflow-hidden overscroll-none bg-surface-canvas text-text-primary"
    >
      <div className="relative isolate flex min-h-0 flex-1 flex-col overflow-hidden">
        {camera && <WebCameraPreview capture={camera} />}
        <header
          className={`relative z-10 ms-[max(0.5rem,env(safe-area-inset-left))] mt-1 flex shrink-0 items-center self-start rounded-full ${camera ? "bg-surface-card/90" : ""}`}
        >
          <Link
            to="/debug/voice-lab"
            aria-label={backToVoiceLab}
            title={backToVoiceLab}
            className="inline-flex h-11 w-11 items-center justify-center rounded-full text-text-secondary hover:bg-action-ghost-bgHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50"
          >
            <BackChevronIcon size={20} aria-hidden="true" />
          </Link>
          <span
            role="status"
            className="pe-3 text-sm font-semibold text-text-secondary empty:hidden"
          >
            {call.status}
          </span>
        </header>
        <HistoryPane
          state={state}
          floating={!!camera}
          lesson={lesson}
          controller={controller}
        />
      </div>
      <section
        aria-label={t("player:session.controls")}
        className="flex shrink-0 flex-col items-center gap-2 border-t border-border-default bg-surface-card px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
      >
        {call.input.supportsText && inputControls}
        {(ready || micRequired) && !canUseDevices && (
          <p className="text-center text-sm text-text-secondary">
            {state.profile?.supports_camera
              ? "Open the lab on localhost or HTTPS to use your microphone or camera."
              : "Open the lab on localhost or HTTPS to use your microphone."}
          </p>
        )}
        {state.state === "idle" ? (
          connect.status === "ready" && (
            <button
              type="button"
              className={`${callButton} ${callTone.primary} w-full max-w-sm px-4 text-sm font-semibold`}
              disabled={connect.disabled || (micRequired && !canUseDevices)}
              onClick={() => connect.start(startWithMic)}
            >
              {connect.label(t, startWithMic)}
            </button>
          )
        ) : (
          <div className="flex max-w-full flex-wrap items-center justify-center gap-4">
            {!call.input.supportsText && inputControls}
            <CallButton
              {...call.mic}
              icon={call.mic.active ? Mic : MicOff}
              onClick={() =>
                state.mic || state.micStarting
                  ? controller.micOff()
                  : void controller.micOn()
              }
            />
            {call.camera.visible && (
              <CallButton
                {...call.camera}
                icon={call.camera.active ? Video : VideoOff}
                onClick={() =>
                  state.camera ? controller.cameraOff() : controller.cameraOn()
                }
              />
            )}
            <CallButton
              label={call.hangUpLabel}
              icon={Phone}
              hangUp
              onClick={() => controller.stop()}
            />
          </div>
        )}
        {canUseDevices && connect.canConnect && connect.supportsText && (
          <button
            className={button}
            type="button"
            onClick={() => connect.start()}
          >
            {connect.label(t, false)}
          </button>
        )}
      </section>
    </main>
  );
}

export function AssistantMessageInput({
  controller,
  label,
  pending,
  canInterrupt,
  mute,
  supportsText,
}: AssistantMessageInputProps) {
  const { t } = useI18n();
  const [message, setMessage] = useState("");
  const outputMute = mute && (
    <CallButton
      label={mute.label}
      icon={mute.muted ? VolumeX : Volume2}
      onClick={() => controller.toggleOutputMute()}
    />
  );
  if (!supportsText) return outputMute;
  return (
    <form
      className="flex w-full max-w-lg gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (controller.sendText(message)) setMessage("");
      }}
    >
      <input
        className="min-w-0 flex-1 rounded-lg border border-border-default bg-surface-canvas px-3 py-2 text-sm text-text-primary"
        aria-label={label}
        maxLength={2048}
        value={message}
        onChange={(event) => setMessage(event.target.value)}
        placeholder={label}
      />
      {outputMute}
      {canInterrupt ? (
        <button
          type="button"
          className={button}
          onClick={() => controller.interrupt()}
        >
          {t("voice:lab.interactiveWeb.interrupt")}
        </button>
      ) : (
        <button
          type="submit"
          className={button}
          disabled={pending || !message.trim()}
        >
          {t("learning:practice.conversation.send")}
        </button>
      )}
    </form>
  );
}
