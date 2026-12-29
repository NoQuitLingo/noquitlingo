import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import { useClientCapabilities } from "@noquitlingo/shared/client-policy";
import {
  sanitizeContext,
  type UpdateCommand,
  type UpdateContext,
  type UpdateState,
} from "@noquitlingo/shared/updates";
import { captureLocalAdmissionGuard } from "../../api/auth";
import { useAuth } from "../../context/AuthContext";
import { useDesktopRuntime } from "../../context/DesktopRuntimeContext";
import {
  DesktopUpdates,
  isUpdating,
  serverRequirement,
  UpdateBlockers,
  type UserUpdateCommand,
} from "../../context/desktopUpdates";
import { getDesktopUpdates, type DesktopApi } from "../../utils/desktopBridge";
import { useScopedToast } from "../ui/Toast";
import { DesktopUpdatePrompt } from "./DesktopUpdatePrompt";

const checkResult = {
  compatible: "settings:updates.current",
  client_too_old: "settings:updates.noUpgrade",
  unknown: "settings:updates.unknown",
} as const;

export function DesktopUpdateProvider({ children }: { children: ReactNode }) {
  const api = getDesktopUpdates();
  return api ? <UpdateSession api={api}>{children}</UpdateSession> : children;
}

function UpdateSession({
  api,
  children,
}: {
  api: NonNullable<DesktopApi["updates"]>;
  children: ReactNode;
}) {
  const { formatter, formatMessage, t } = useI18n();
  const desktop = useDesktopRuntime();
  const auth = useAuth();
  const [state, setState] = useState<UpdateState | null>(null);
  const [blocked, setBlocked] = useState(0);
  // A requested notice may still be deferred by playback or a dialog.
  const [notice, setNotice] = useState<HTMLElement | null>(null);
  const [choice, setChoice] = useState<{
    version: string;
    action: "check" | "review" | "dismiss";
  } | null>(null);
  const sequence = useRef(0);
  const previousContext = useRef<{
    context: UpdateContext;
    backend: string;
    override: boolean;
  } | null>(null);

  useEffect(() => {
    let active = true;
    let received = false;
    const unsubscribe = api.subscribe((snapshot) => {
      received = true;
      if (active) setState(snapshot);
    });
    void api
      .getState()
      .then((snapshot) => {
        if (active && !received) setState(snapshot);
      })
      .catch(() => {
        // An unavailable updater must not delay or interrupt a normal launch.
      });
    return () => {
      active = false;
      sequence.current++;
      unsubscribe();
    };
  }, [api]);

  const supported = state !== null;
  const mode = desktop.desktopRuntimeMode;
  const admitted =
    supported &&
    !desktop.loading &&
    mode !== "unset" &&
    !auth.loading &&
    (auth.isAuthenticated || auth.hasRetainedLocalAccess);
  const caps = useClientCapabilities(
    admitted && auth.isAuthenticated && mode !== "local-only",
  );
  // Undefined is the first pending read. Null is a settled, unknown server.
  const ready = admitted && caps !== undefined;
  const deployment =
    mode === "local-only"
      ? "local"
      : mode === "cloud"
        ? "hosted"
        : "self_hosted";
  const backend = caps?.backend_version ?? null;
  const minimum = caps?.minimum_client_versions?.desktop ?? null;
  // Apply the same allowlist before IPC and again in the native owner.
  const context = useMemo<UpdateContext>(
    () =>
      sanitizeContext({
        deployment,
        backend_version: backend,
        minimum_client_version: minimum,
      }),
    [deployment, backend, minimum],
  );
  const { showScopedToast, dismissScopedToast } = useScopedToast(
    JSON.stringify([
      ready,
      context,
      desktop.settings.backendBaseUrl,
      desktop.settings.backendOverrideEnabled,
    ]),
  );

  const dispatch = useCallback(
    async (command: UpdateCommand) => {
      const id = ++sequence.current;
      try {
        const snapshot = await api.dispatch(command);
        if (id !== sequence.current) return;
        setState(snapshot);
        return snapshot;
      } catch (error) {
        if (id === sequence.current) throw error;
      }
    },
    [api],
  );

  // Changing servers retires the native controller even if both servers report
  // identical versions. This identity stays local; only `context` crosses IPC.
  const owner = desktop.settings.backendBaseUrl;
  const override = !!desktop.settings.backendOverrideEnabled;
  useEffect(() => {
    const previous = previousContext.current;
    if (!supported || (!ready && !previous)) return;
    if (
      previous?.context === context &&
      previous.backend === owner &&
      previous.override === override
    )
      return;
    // Only the first settled context can trigger release discovery.
    const type = previous ? "context" : "startup";
    previousContext.current = { context, backend: owner, override };
    setChoice(null);
    void dispatch({ type, context }).catch(() => {});
  }, [context, dispatch, owner, override, ready, supported]);

  function review(version: string) {
    setChoice({ version, action: "review" });
  }

  function run(command: UserUpdateCommand, fromMenu = false) {
    if (!ready || !state) return;
    const current = captureLocalAdmissionGuard();
    const checking = command.type === "check" || command.type === "channel";
    dismissScopedToast();
    if (fromMenu)
      showScopedToast(t("settings:updates.checking"), "info", 12_000);
    const failed = (result?: UpdateState) => {
      if (!current()) return;
      if (command.type === "install")
        setChoice({ version: command.version, action: "dismiss" });
      if (result?.issue === "limited") {
        const time = result.retryAt;
        showScopedToast(
          time && time > Date.now()
            ? t("desktop:updater.limitedUntil", {
                time: formatter.formatInstant(time, {
                  dateStyle: "short",
                  timeStyle: "medium",
                }),
              })
            : t("desktop:updater.limited"),
          "info",
        );
        return;
      }
      const message =
        result?.issue === "preferences"
          ? t("settings:updates.saveFailed")
          : result?.issue === "network"
            ? t("desktop:updater.network")
            : result?.issue === "unavailable" || checking
              ? t("desktop:updater.unconfirmed")
              : command.type === "install"
                ? t("desktop:updater.installFailed")
                : t("settings:updates.saveFailed");
      // Retry discovery, never installation. A new offer needs explicit approval.
      showScopedToast(
        message,
        "error",
        undefined,
        result?.issue === "network" ||
          (command.type === "install" && result?.issue !== "unavailable")
          ? {
              kind: "retry",
              autoDismiss: true,
              label: t("settings:updates.check"),
              onClick: () => {
                if (current()) run({ type: "check" }, fromMenu);
              },
            }
          : undefined,
      );
    };
    void dispatch(command)
      .then((next) => {
        if (!current() || !next) return;
        if (fromMenu) dismissScopedToast();
        if (
          next.phase === "error" &&
          (command.type !== "automatic" || state.phase !== "error")
        ) {
          failed(next);
        } else if (checking && next.phase === "available" && next.version) {
          setChoice({ version: next.version, action: "check" });
        } else if (checking && next.phase === "unpublished") {
          showScopedToast(t("desktop:updater.unpublished"), "info");
        } else if (checking && next.phase === "current") {
          showScopedToast(
            next.compatibility === "server_too_old"
              ? formatMessage(serverRequirement(next))
              : t(checkResult[next.compatibility]),
            next.compatibility === "compatible" ? "success" : "info",
          );
        }
      })
      .catch(() => failed());
  }

  const requestCheck = useEffectEvent(() => {
    if (!ready || !state) {
      showScopedToast(t("desktop:updater.unavailableTitle"), "info");
    } else if (!isUpdating(state.phase)) {
      run({ type: "check" }, true);
    }
  });
  useEffect(() => api.onCheckRequested?.(() => requestCheck()), [api]);

  const version = state?.version;
  const action = choice && choice.version === version ? choice.action : null;
  const installing = state && isUpdating(state.phase);
  const present =
    state?.phase === "available" &&
    (action ? action !== "dismiss" : state.prompt);
  return (
    <UpdateBlockers.Provider value={supported ? setBlocked : null}>
      <DesktopUpdates.Provider
        value={ready && state ? { state, notice, run, review } : null}
      >
        {children}
        {ready &&
          state &&
          version &&
          (present || installing) &&
          !auth.recoveryPending && (
            <DesktopUpdatePrompt
              key={version}
              noticeRef={setNotice}
              state={state}
              version={version}
              intent={
                action === "check" || action === "review" ? action : "automatic"
              }
              blocked={blocked > 0}
              onClose={() => {
                if (installing) return;
                setChoice({ version, action: "dismiss" });
                if (!state.mandatory) run({ type: "later", version });
              }}
              onInstall={() => run({ type: "install", version })}
            />
          )}
      </DesktopUpdates.Provider>
    </UpdateBlockers.Provider>
  );
}
