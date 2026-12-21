import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { useClientCapabilities } from "@lumoralingo/shared/client-policy";
import {
  sanitizeContext,
  type UpdateCommand,
  type UpdateContext,
  type UpdateState,
} from "@lumoralingo/shared/updates";
import { captureLocalAdmissionGuard } from "../../api/auth";
import { useAuth } from "../../context/AuthContext";
import { useDesktopRuntime } from "../../context/DesktopRuntimeContext";
import {
  DesktopUpdates,
  UpdateBlockers,
  type UserUpdateCommand,
} from "../../context/desktopUpdates";
import { getDesktopUpdates, type DesktopApi } from "../../utils/desktopBridge";
import { useScopedToast } from "../ui/Toast";
import { DesktopUpdatePrompt } from "./DesktopUpdatePrompt";

const checkResult = {
  compatible: "settings:updates.current",
  client_too_old: "settings:updates.noUpgrade",
  server_too_old: "settings:updates.serverTooOld",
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
  const { t } = useI18n();
  const desktop = useDesktopRuntime();
  const auth = useAuth();
  const [state, setState] = useState<UpdateState | null>(null);
  const [blocked, setBlocked] = useState(0);
  const [choice, setChoice] = useState<{
    version: string;
    open: boolean;
  } | null>(null);
  const sequence = useRef(0);
  const previousContext = useRef<UpdateContext | null>(null);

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
    JSON.stringify([ready, context]),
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

  useEffect(() => {
    if (!supported || context === previousContext.current) return;
    if (!ready && !previousContext.current) return;
    // Withdraw old offers even while the next admission is being resolved.
    // Only the very first settled context can trigger release discovery.
    const type = previousContext.current ? "context" : "startup";
    previousContext.current = context;
    setChoice(null);
    void dispatch({ type, context }).catch(() => {});
  }, [context, dispatch, ready, supported]);

  function review(version: string) {
    setChoice({ version, open: true });
  }

  function run(command: UserUpdateCommand) {
    if (!ready || !state) return;
    const current = captureLocalAdmissionGuard();
    const checking = command.type === "check" || command.type === "channel";
    dismissScopedToast();
    const failed = () => {
      if (!current()) return;
      if (command.type === "install")
        setChoice({ version: command.version, open: false });
      const message = checking
        ? t("desktop:updater.checkFailedTitle")
        : command.type === "install"
          ? t("settings:updates.failed")
          : t("settings:updates.saveFailed");
      // Retry discovery, never installation. A new offer needs explicit approval.
      showScopedToast(
        message,
        "error",
        undefined,
        checking || command.type === "install"
          ? {
              kind: "retry",
              autoDismiss: true,
              label: t("settings:updates.check"),
              onClick: () => {
                if (current()) run({ type: "check" });
              },
            }
          : undefined,
      );
    };
    void dispatch(command)
      .then((next) => {
        if (!current() || !next) return;
        if (
          next.phase === "error" &&
          (command.type !== "automatic" || state.phase !== "error")
        ) {
          failed();
        } else if (checking && next.phase === "available" && next.version) {
          review(next.version);
        } else if (checking && next.phase === "current") {
          showScopedToast(
            t(checkResult[next.compatibility]),
            next.compatibility === "compatible" ? "success" : "info",
          );
        }
      })
      .catch(failed);
  }

  const version = state?.version;
  const selection = choice?.version === version ? choice : null;
  const installing =
    state?.phase === "downloading" || state?.phase === "installing";
  const present =
    state?.phase === "available" && (selection?.open ?? state.prompt);
  return (
    <UpdateBlockers.Provider value={supported ? setBlocked : null}>
      <DesktopUpdates.Provider
        value={ready && state ? { state, run, review } : null}
      >
        {children}
        {ready &&
          state &&
          version &&
          (present || installing) &&
          !auth.recoveryPending && (
            <DesktopUpdatePrompt
              key={version}
              state={state}
              version={version}
              manual={Boolean(selection?.open)}
              blocked={blocked > 0}
              onClose={() => {
                if (installing) return;
                setChoice({ version, open: false });
                if (!state.mandatory) run({ type: "later", version });
              }}
              onInstall={() => run({ type: "install", version })}
            />
          )}
      </DesktopUpdates.Provider>
    </UpdateBlockers.Provider>
  );
}
