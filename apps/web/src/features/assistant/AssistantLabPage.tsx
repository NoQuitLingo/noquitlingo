import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link, Navigate } from "react-router-dom";
import { Clock, Mic, MicOff, Phone, Video, VideoOff, type LucideIcon } from "lucide-react";
import { cameraGroupLabel, cameraPreviewHint, createAssistantLab, frameLabel, isLocalAssistantOrigin, labCallControls, labToolList, messageLabel, useAssistantHistoryScroll, type CameraGroup, type Name, type ToolUse, type View as AssistantView } from "@lumoralingo/shared/assistant";
import { BackChevronIcon } from "../../components/ui/DirectionalIcons";
import { useAuth } from "../../context/AuthContext";
import { useDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { useToast } from "../../components/ui/Toast";
import { getAccessToken } from "../../api/auth";
import { resolveBackendOrigin } from "../../utils/backendEndpoint";
import { WebCameraPreview } from "./WebCameraPreview";
import { WebLabAudio } from "./WebLabAudio";

const card = "space-y-3 rounded-xl border border-border bg-surface-card p-4";
const button = "rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-surface-cardHover disabled:opacity-50";
const payload = "whitespace-pre-wrap break-words rounded bg-surface-canvas p-3 text-xs";
const callButton = "relative inline-flex h-12 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50 disabled:opacity-50";
const callTone = {
  primary: "bg-action-primary-bg text-action-primary-fg enabled:hover:bg-action-primary-bgHover enabled:active:bg-action-primary-bgPressed",
  secondary: "bg-action-secondary-bg text-action-secondary-fg enabled:hover:bg-action-secondary-bgHover enabled:active:bg-action-secondary-bgPressed",
  destructive: "bg-action-destructive-bg text-action-destructive-fg enabled:hover:bg-action-destructive-bgHover enabled:active:bg-action-destructive-bgPressed",
};

function CallButton({label, icon: Icon, active, busy, disabled, hangUp, onClick}: {
  label: string; icon: LucideIcon; active?: boolean; busy?: boolean; disabled?: boolean; hangUp?: boolean; onClick(): void;
}) {
  const tone = hangUp ? "destructive" : active ? "primary" : "secondary";
  return <button type="button" aria-label={label} title={label} aria-busy={busy} disabled={disabled}
    className={`${callButton} w-12 ${callTone[tone]}`} onClick={onClick}>
    <Icon aria-hidden="true" size={22} className={hangUp ? "rotate-[135deg]" : undefined} />
    {busy && <Clock aria-hidden="true" size={14} className="absolute bottom-2 right-2 rounded-full bg-action-secondary-bg" />}
  </button>;
}

const ToolRow = memo(function ToolRow({tool, onInspect}: {tool: ToolUse; onInspect(): void}) {
  return <details>
    <summary className="cursor-pointer py-2" onClick={onInspect}><code className="text-sm">{tool.name}</code><span className="ml-2 text-xs text-text-secondary">{tool.output?.status ?? "running"}</span></summary>
    <dl className="space-y-1">
      <dt className="text-sm font-semibold">Input</dt>
      <dd><pre className={payload}>{tool.input === undefined ? "Input not received." : JSON.stringify(tool.input, null, 2)}</pre></dd>
      <dt className="text-sm font-semibold">Output</dt>
      <dd><pre className={payload}>{tool.output === undefined ? "Waiting for result…" : JSON.stringify(tool.output, null, 2)}</pre></dd>
    </dl>
  </details>;
});

const FrameRow = memo(function FrameRow({group, onInspect}: {group: CameraGroup; onInspect(): void}) {
  const [expanded, setExpanded] = useState(false);
  const [fitWidth, setFitWidth] = useState(false);
  return <details onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary className="cursor-pointer py-2 text-sm" onClick={onInspect}>{cameraGroupLabel(group)}</summary>
    {expanded && <div className="space-y-2">
      {group.frames.some(f => f.preview) && <div className="space-y-1">
        <button className={button} onClick={() => setFitWidth(!fitWidth)}>{fitWidth ? "Show actual pixels" : "Fit to width"}</button>
        <p className="text-xs text-text-secondary">{cameraPreviewHint}</p>
      </div>}
      {group.count > group.frames.length && <p className="text-xs text-text-secondary">Showing the latest {group.frames.length} sends.</p>}
      {group.frames.map(f => <figure key={f.id}>
        <figcaption className="text-xs text-text-secondary">{frameLabel(f)}</figcaption>
        {f.preview && <img className="block h-auto max-w-full rounded" src={f.preview} alt={`Sent camera frame, ${f.width} by ${f.height} pixels`}
          width={f.width} height={f.height} style={{width:fitWidth ? "100%" : f.width / (window.devicePixelRatio || 1)}} />}
      </figure>)}
      {group.frames.some(f => !f.preview) && <p className="text-xs text-text-secondary">Only the last four previews are kept while sharing.</p>}
    </div>}
  </details>;
});

const ToolList = memo(function ToolList({actions, onInspect}: {actions: Name[]; onInspect(): void}) {
  const tools = labToolList(actions);
  return <details>
    <summary className="cursor-pointer py-2 font-semibold" onClick={onInspect}>{tools.length} tools in this scene</summary>
    <dl className="space-y-2">{tools.map(({name, description}) => <div key={name}>
      <dt><code className="text-sm">{name}</code></dt>
      <dd className="text-sm text-text-secondary">{description}</dd>
    </div>)}</dl>
  </details>;
});

function HistoryPane({state, floating}: {state: AssistantView; floating: boolean}) {
  const scroll = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const hasRows = state.timeline.length > 0;
  const toEnd = useCallback(() => {
    const el = scroll.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);
  const {measure, inspect, jumpToLatest, showJump} = useAssistantHistoryScroll(hasRows, toEnd);
  const readPosition = useCallback((source: "scroll" | "layout") => {
    const el = scroll.current;
    if (el) measure(source, {contentHeight:el.scrollHeight, viewportHeight:el.clientHeight, offsetY:el.scrollTop});
  }, [measure]);
  useLayoutEffect(() => {
    if (!hasRows || !scroll.current || !content.current) return;
    const onResize = () => readPosition("layout");
    onResize();
    const observer = new ResizeObserver(onResize);
    observer.observe(scroll.current);
    observer.observe(content.current);
    return () => observer.disconnect();
  }, [hasRows, readPosition]);

  return <div className={floating
    ? "absolute inset-x-3 bottom-3 z-10 flex max-h-[45%] max-w-lg flex-col overflow-hidden rounded-2xl border border-border-default bg-surface-card/80"
    : "relative mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col"}>
    <div ref={scroll} role="region" aria-label="Conversation history and available tools" tabIndex={0}
      className={`min-h-0 overflow-y-auto overscroll-y-contain ${floating ? "p-3" : "flex-1 p-4 md:px-6"}`}
      onScroll={() => readPosition("scroll")}>
      <div ref={content} className="space-y-3">
        <ToolList actions={state.actions} onInspect={inspect} />
        {hasRows && <section className="space-y-2" aria-label="Conversation">
          <h2 className="text-lg font-semibold">Conversation</h2>
          <ol className="space-y-2">{state.timeline.map(entry => <li key={`${entry.kind}:${entry.id}`}>
            {entry.kind === "message" ? <>
              <p className="text-sm font-semibold text-text-secondary">{messageLabel(entry)}</p>
              {entry.text && <p className="whitespace-pre-wrap break-words">{entry.text}</p>}
            </> : entry.kind === "camera" ? <FrameRow group={entry} onInspect={inspect} /> : <ToolRow tool={entry} onInspect={inspect} />}
          </li>)}</ol>
        </section>}
      </div>
    </div>
    {showJump && <button className={`${button} absolute bottom-2 left-1/2 -translate-x-1/2 whitespace-nowrap bg-surface-card shadow-soft`}
      onClick={jumpToLatest}>Jump to latest</button>}
  </div>;
}

export default function AssistantLabPage() {
  const {isAuthenticated, user} = useAuth();
  const desktop = useDesktopRuntime();
  if (!import.meta.env.DEV || !isAuthenticated || desktop.desktopRuntimeMode === "local-only") return <Navigate to="/nav" replace />;
  const origin = resolveBackendOrigin();
  if (!isLocalAssistantOrigin(origin)) return <main aria-label="Assistant Lab" className={card}><p>Sign in to a local lab server to open this experiment.</p><Link to="/debug/voice-lab">Back to Voice Lab</Link></main>;
  return <Session key={JSON.stringify([origin, user?.id])} origin={origin} desktop={desktop.isDesktop} />;
}

function Session({origin, desktop}: {origin:string; desktop:boolean}) {
  const {addToast} = useToast();
  const canUseDevices = window.isSecureContext && typeof navigator.mediaDevices?.getUserMedia === "function";
  const [controller] = useState(() => createAssistantLab({
    platform:desktop ? "desktop" : "web", origin, currentOrigin:resolveBackendOrigin, getToken:getAccessToken,
    cameraAvailable:canUseDevices, liveAudio:new WebLabAudio(), notice:text => addToast(text, "warning"),
  }));
  const state = useSyncExternalStore(controller.subscribe, controller.get);
  useEffect(() => {
    const stop = () => controller.stop();
    const hide = () => { if (document.hidden) stop(); };
    window.addEventListener("pagehide", stop); document.addEventListener("visibilitychange", hide);
    const html = document.documentElement, body = document.body;
    const prevHtml = html.style.overflow, prevBody = body.style.overflow;
    html.style.overflow = body.style.overflow = "hidden";
    return () => {
      html.style.overflow = prevHtml; body.style.overflow = prevBody;
      window.removeEventListener("pagehide", stop); document.removeEventListener("visibilitychange", hide); stop();
    };
  }, [controller]);

  const ready = state.state === "ready";
  const camera = ready ? state.camera : undefined;
  const call = labCallControls(state, canUseDevices);
  return <main aria-label="Assistant Lab" className="fixed inset-x-0 bottom-0 top-[max(var(--lumoralingo-titlebar-height,0px),env(safe-area-inset-top,0px))] flex flex-col overflow-hidden overscroll-none bg-surface-canvas text-text-primary">
    <div className="relative isolate flex min-h-0 flex-1 flex-col overflow-hidden">
      {camera && <WebCameraPreview capture={camera} />}
      <header className={`relative z-10 ms-[max(0.5rem,env(safe-area-inset-left))] mt-1 flex shrink-0 items-center self-start rounded-full ${camera ? "bg-surface-card/90" : ""}`}>
        <Link to="/debug/voice-lab" aria-label="Back to Voice Lab" title="Back to Voice Lab"
          className="inline-flex h-11 w-11 items-center justify-center rounded-full text-text-secondary hover:bg-action-ghost-bgHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50">
          <BackChevronIcon size={20} aria-hidden="true" />
        </Link>
        <span role="status" className="pe-3 text-sm font-semibold text-text-secondary empty:hidden">{call.status}</span>
      </header>
      <HistoryPane state={state} floating={!!camera} />
    </div>
    <section aria-label="Session controls" className="flex shrink-0 flex-col items-center gap-2 border-t border-border-default bg-surface-card px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      {ready && !canUseDevices && <p className="text-center text-sm text-text-secondary">Open the lab on localhost or HTTPS to use your microphone or camera.</p>}
      {ready && canUseDevices && !state.cameraLimits && <p className="text-center text-sm text-text-secondary">Camera unavailable. Enable the camera gate on the local lab server.</p>}
      {state.state === "idle" ? <button type="button" className={`${callButton} ${callTone.primary} w-full max-w-sm px-4 text-sm font-semibold`}
        onClick={() => void controller.start({withMicrophone:canUseDevices})}>
        {canUseDevices ? "Connect to Gemini with mic" : "Connect to Gemini"}
      </button> : <div className="flex items-center justify-center gap-4">
        <CallButton {...call.mic} icon={state.mic ? Mic : MicOff}
          onClick={() => state.mic || state.micStarting ? controller.micOff() : void controller.micOn()} />
        <CallButton {...call.camera} icon={state.cameraSharing ? Video : VideoOff}
          onClick={() => state.camera ? controller.cameraOff() : controller.cameraOn()} />
        <CallButton label={call.hangUpLabel} icon={Phone} hangUp onClick={() => controller.stop()} />
      </div>}
    </section>
  </main>;
}
