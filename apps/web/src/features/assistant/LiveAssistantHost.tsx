import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { authService } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  ActivityAssistant,
  createAssistantLab,
  isLocalAssistantOrigin,
  labCallControls,
  useAssistantConnect,
  messageLabel,
  type Target,
} from "@lumoralingo/shared/assistant";
import { subscribeCurrentActivity } from "@lumoralingo/shared/current-activity";
import { useAuth } from "../../context/AuthContext";
import { useDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { useGlobalState } from "../../context/GlobalContext";
import { useToast } from "../../components/ui/Toast";
import { getWebClientCache } from "../../lib/webClientCache";
import { getAccessToken } from "../../api/auth";
import { resolveBackendOrigin } from "../../utils/backendEndpoint";
import { AssistantMessageInput, AssistantToolRow } from "./AssistantLabPage";
import { LabToolPicker } from "./LabToolPicker";
import { WebLabAudio } from "./WebLabAudio";

const button =
  "min-h-10 rounded-lg border border-border-default px-3 text-sm font-semibold hover:bg-surface-cardHover disabled:opacity-50";

export default function LiveAssistantHost() {
  const { isAuthenticated, user } = useAuth();
  const {
    state: { settings },
  } = useGlobalState();
  const desktop = useDesktopRuntime();
  const { pathname } = useLocation();
  if (
    !settings.showLiveAssistantShortcut ||
    !isAuthenticated ||
    desktop.loading ||
    desktop.desktopRuntimeMode === "local-only" ||
    /^\/(?:login|register|auth(?:\/|$)|debug\/assistant-lab)/.test(pathname)
  )
    return null;
  const origin = resolveBackendOrigin();
  if (!isLocalAssistantOrigin(origin)) return null;
  return (
    <AssistantPanel
      key={JSON.stringify([origin, user?.id])}
      origin={origin}
      desktop={desktop.isDesktop}
      pathname={pathname}
    />
  );
}

function AssistantPanel({
  origin,
  desktop,
  pathname,
}: {
  origin: string;
  desktop: boolean;
  pathname: string;
}) {
  const { locale } = useI18n();
  const { addToast } = useToast();
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(false);
  const [report, setReport] = useState<{
    target: Extract<Target, { kind: "statistics" }>;
    seconds: number;
  } | null>(null);
  const [{ controller, updateInput }] = useState(() => {
    // Keep the call across navigation, but expose only committed routes to tools.
    let input = { locale, pathname, navigate };
    let readingEntry = 0;
    const controller = createAssistantLab({
      platform: desktop ? "desktop" : "web",
      origin,
      currentOrigin: resolveBackendOrigin,
      getToken: getAccessToken,
      cameraAvailable: false,
      liveAudio: new WebLabAudio(),
      followNavigation: true,
      notice: (message) => addToast(message, "warning"),
      lesson: new ActivityAssistant(
        desktop ? "desktop" : "web",
        () => input.locale,
        () => input.pathname,
        (target, seconds) => {
          if (target.kind === "passage") {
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
            setExpanded(false);
          } else if (seconds !== undefined) {
            setReport({ target, seconds });
            setExpanded(true);
          }
        },
      ),
    });
    return {
      controller,
      updateInput(next: typeof input) {
        input = next;
      },
    };
  });
  useLayoutEffect(() => {
    updateInput({ locale, pathname, navigate });
  }, [updateInput, locale, pathname, navigate]);
  const state = useSyncExternalStore(controller.subscribe, controller.get);
  const ready = state.state === "ready";
  const {
    state: { settings, preferencesHydrated },
  } = useGlobalState();
  const connect = useAssistantConnect(
    controller,
    {
      cache: getWebClientCache(),
      savedProvider: settings.liveAssistantProvider,
      enabled:
        preferencesHydrated !== false && expanded && state.state === "idle",
    },
    () => {
      setExpanded(false);
      navigate("/settings");
    },
  );
  const traceTail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const stop = () => {
      controller.stop();
      setReport(null);
    };
    const pageHidden = () => {
      if (document.hidden) stop();
    };
    const unsubscribe = subscribeCurrentActivity(controller.refreshScene);
    const retire = authService.subscribeRuntimeRetirement(stop);
    window.addEventListener("pagehide", stop);
    document.addEventListener("visibilitychange", pageHidden);
    return () => {
      unsubscribe();
      retire();
      window.removeEventListener("pagehide", stop);
      document.removeEventListener("visibilitychange", pageHidden);
      controller.stop();
    };
  }, [controller]);
  useEffect(() => {
    controller.refreshScene();
  }, [controller, pathname]);
  useEffect(() => {
    const scroll = traceTail.current;
    if (
      scroll &&
      scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 140
    )
      scroll.scrollTop = scroll.scrollHeight;
  }, [state.timeline]);
  const call = labCallControls(state, window.isSecureContext);
  // Reader actions live in the top bar. Keep the collapsed development
  // shortcut on the side rather than covering PDF, comic and WordWise tools.
  const besideReader =
    !expanded && /^\/(?:reading|comic|(?:mobile-)?pdf)(?:\/|$)/.test(pathname);
  return (
    <aside
      aria-label="Live Assistant"
      className={`fixed end-4 z-50 max-w-[calc(100vw-2rem)] text-text-primary ${besideReader ? "top-1/2 -translate-y-1/2" : "top-[calc(max(var(--lumoralingo-titlebar-height,0px),env(safe-area-inset-top,0px))+60px)]"}`}
    >
      <div className="flex justify-end">
        <button
          type="button"
          className={`${button} bg-surface-card shadow-soft`}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? "Collapse assistant"
            : state.state === "idle"
              ? "Live Assistant"
              : "Open Live Assistant"}
        </button>
      </div>
      {expanded && (
        <div className="mt-2 flex max-h-[min(70vh,540px)] w-96 max-w-full flex-col gap-2 rounded-xl border border-border-default bg-surface-card p-3 shadow-soft">
          <div
            ref={traceTail}
            className="min-h-0 overflow-y-auto overscroll-contain"
            aria-label="Assistant conversation"
          >
            <LabToolPicker {...state} controller={controller} />
            {report && (
              <section
                aria-label="Study time result"
                className="mt-2 rounded-lg bg-surface-canvas p-2"
              >
                <p>
                  {report.seconds.toLocaleString(locale)} seconds ·{" "}
                  {report.target.start_date} – {report.target.end_date}
                </p>
                <Link to="/performance" className="underline">
                  Open performance report
                </Link>
              </section>
            )}
            {state.timeline.map((entry) =>
              entry.kind === "message" ? (
                <div
                  key={entry.id}
                  className="mt-2 whitespace-pre-wrap break-words"
                >
                  <span className="text-sm font-semibold">
                    {messageLabel(entry)}
                  </span>
                  <p>{entry.text}</p>
                </div>
              ) : entry.kind === "tool" ? (
                <AssistantToolRow
                  key={entry.id}
                  tool={entry}
                  onInspect={() => {}}
                />
              ) : null,
            )}
          </div>
          {ready && (
            <AssistantMessageInput controller={controller} {...call.input} />
          )}
          <div className="flex flex-wrap items-center gap-2">
            {state.state === "idle" ? (
              <button
                type="button"
                className={button}
                disabled={connect.disabled}
                onClick={() => {
                  setReport(null);
                  connect.start();
                }}
              >
                {connect.label}
              </button>
            ) : (
              <>
                <span className="flex-1 text-sm" role="status">
                  {call.status}
                </span>
                {ready && (
                  <button
                    type="button"
                    className={button}
                    disabled={call.mic.disabled}
                    onClick={() => {
                      if (state.mic || state.micStarting) controller.micOff();
                      else void controller.micOn();
                    }}
                  >
                    {call.mic.label}
                  </button>
                )}
                <button
                  type="button"
                  className={button}
                  onClick={() => {
                    controller.stop();
                    setReport(null);
                  }}
                >
                  {call.hangUpLabel}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
