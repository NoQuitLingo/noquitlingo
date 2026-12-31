import Constants from "expo-constants";
import { usePathname } from "expo-router";
import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { authService } from "@noquitlingo/api";
import { DEFAULT_UI_LOCALE, message } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { useClientCapabilities } from "@noquitlingo/shared/client-policy";
import { useAuthStore } from "@noquitlingo/store";
import {
  getAudiobookBackgroundTasks,
  getPodcastBackgroundTasks,
  subscribeAudiobookBackgroundTasks,
  subscribePodcastBackgroundTasks,
} from "@noquitlingo/shared/current-activity";
import {
  createUpdateController,
  type UpdateCommand,
  type UpdateController,
  type UpdateState,
} from "@noquitlingo/shared/updates";
import {
  installApk,
  readInstalledApk,
  type InstalledApk,
} from "../../../modules/apk-updates";
import { confirmNativeDialog } from "../../components/ui/nativeDialog";
import {
  dismissNativeNotice,
  showNativeNotice,
} from "../../components/ui/nativeNotice";
import { mobileStorage } from "../../lib/mmkvStorage";
import { mobileRoutes } from "../../navigation/routes";
import { mobileAudioOwnership } from "../../services/MobileAudioOwnership";
import { mobileUsageActivity } from "../../telemetry/invitationActivity";
import { OFFICIAL_MOBILE_API_ORIGIN } from "../auth/signInServer";
import { useMobileContentUploadSnapshot } from "../content-upload/MobileContentUploadProvider";
import { useIsHomeSetupVisible } from "../nav/useHomeSetup";
import { useMobileAssistantActive } from "../voice/mobileLiveAssistantEntry";

const preferencesKey = "noquitlingo:apk-updates:v1";

function createSession(installed: InstalledApk, started = false) {
  // Android can expose JSON null in Expo extras as an empty native object.
  const minimumServer: unknown =
    Constants.expoConfig?.extra?.minimumServerVersion;
  const session = {
    installed,
    started,
    ready: false,
    controller: createUpdateController({
      target: {
        platform: "android",
        arch: installed.arch,
        distribution: "apk",
        installed_version: installed.version,
        installed_build: installed.build,
        minimum_server_version:
          typeof minimumServer === "string" ? minimumServer : null,
      },
      // RN's global XHR transport can follow redirects. Expo honors both
      // redirect: "error" and credentials: "omit" on Android.
      fetch: async (url, init) => (await import("expo/fetch")).fetch(url, init),
      preferences: JSON.parse(mobileStorage.getItem(preferencesKey) ?? "null"),
      savePreferences: (next) =>
        mobileStorage.setItem(preferencesKey, JSON.stringify(next)),
      install: (offer, signal, authorize) => {
        const current = authService.captureRuntimeGuard();
        return installApk(offer, signal, authorize, () => {
          if (!current()) return false;
          if (session.ready && activity() !== "busy") return true;
          showNativeNotice({ message: message("settings:updates.busy") });
          return false;
        });
      },
    }),
  };
  return session;
}

export type ApkUpdateSession = ReturnType<typeof createSession>;
const Context = createContext<ApkUpdateSession | null>(null);
export const useApkUpdates = () => use(Context);

/** Installation-local, independent of account preferences and splash readiness. */
export function ApkUpdateProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<ApkUpdateSession | null>(null);
  useEffect(() => {
    let mounted = true;
    let owner: ApkUpdateSession | undefined;
    let retire: (() => void) | undefined;
    void readInstalledApk()
      ?.then((installed) => {
        if (!mounted || !installed) return;
        // Even two servers with identical version metadata have distinct sessions.
        // Withdraw stale offers and downloads without triggering another startup.
        const replace = () => {
          owner?.controller.dispose();
          try {
            owner = createSession(installed, owner?.started);
          } catch {
            // A storage failure must not reset the installation's verified revision.
            owner = undefined;
          }
          setSession(owner ?? null);
        };
        replace();
        retire = authService.subscribeRuntimeRetirement(replace);
      })
      .catch(() => {
        // A missing native identity must not enable checks or block the app.
      });
    return () => {
      mounted = false;
      retire?.();
      owner?.controller.dispose();
    };
  }, []);
  return <Context.Provider value={session}>{children}</Context.Provider>;
}

export async function updateAction(
  controller: UpdateController,
  command: UpdateCommand,
) {
  const current = authService.captureRuntimeGuard();
  const before = controller.getState();
  const result = await controller.dispatch(command);
  if (!current() || result !== controller.getState() || result === before)
    return;
  if (result.phase === "error") {
    const preference = command.type === "automatic" || command.type === "later";
    if (preference && before.phase === "error") return;
    showNativeNotice({
      message: message(
        preference ? "settings:updates.saveFailed" : "settings:updates.failed",
      ),
      tone: "warning",
      dedupeKey: "apk-update-failed",
      durationMs: 6000,
      action: preference
        ? undefined
        : {
            label: message("settings:updates.check"),
            showLabel: true,
            onPress: () => {
              // Retry discovery, never installation. Each offer needs fresh consent.
              if (current() && result === controller.getState()) {
                void updateAction(controller, { type: "check" });
              }
            },
          },
    });
  } else if (
    (command.type === "check" || command.type === "channel") &&
    result.phase === "current"
  ) {
    showNativeNotice({
      message: message(
        compatibilityMessage(result) ?? "settings:updates.current",
      ),
      dedupeKey: "apk-update-current",
    });
  }
}

function compatibilityMessage(state: UpdateState) {
  if (state.compatibility === "server_too_old")
    return "settings:updates.serverTooOld";
  if (state.compatibility === "client_too_old") {
    return state.phase === "current"
      ? "settings:updates.noUpgrade"
      : "settings:updates.clientTooOld";
  }
  if (state.compatibility === "unknown") return "settings:updates.unknown";
  return null;
}

export function useUpdateDetails(state: UpdateState) {
  const { locale, t } = useI18n();
  const guidance = compatibilityMessage(state);
  const { latestVersion, latestMinimumServerVersion } = state;
  const newerRequiresServer =
    latestVersion &&
    latestMinimumServerVersion &&
    latestVersion !== state.version &&
    (state.version || state.compatibility === "server_too_old")
      ? t("settings:about.releaseRequiresServer", {
          release: latestVersion,
          minimum: latestMinimumServerVersion,
        })
      : null;
  const notes = state.notes.flatMap(({ version, highlights }) => {
    const lines = [locale, locale.split("-")[0], DEFAULT_UI_LOCALE, "en"]
      .map((language) => highlights[language])
      .find((entry) => entry?.length);
    if (!lines) return [];
    return [
      [
        t("settings:screen.version", { version }),
        ...lines.map((line) => `• ${line}`),
      ].join("\n"),
    ];
  });
  return {
    title: state.version
      ? t(
          state.mandatory
            ? "settings:updates.required"
            : "settings:updates.available",
          {
            version: state.version,
          },
        )
      : null,
    body: [guidance && t(guidance), newerRequiresServer, ...notes]
      .filter(Boolean)
      .join("\n\n"),
  };
}

// This bridge publishes local activity even with analytics off. Never consult
// consent, the analytics clock or any tracking identity to decide on updates.
function activity() {
  const local = mobileUsageActivity.stoppingPoint();
  if (
    !local.visible ||
    local.learning ||
    local.playing ||
    local.audioBusy ||
    mobileAudioOwnership.hasPendingStop() ||
    (!local.audioRegistered && mobileAudioOwnership.getSnapshot() !== null) ||
    getPodcastBackgroundTasks().some((task) => task.kind === "download") ||
    getAudiobookBackgroundTasks().some((task) => task.kind === "download")
  )
    return "busy";
  return local.naturalStop ? "ready" : "idle";
}

function subscribeActivity(listener: () => void) {
  const unsubscribe = [
    mobileUsageActivity.subscribe(listener),
    mobileAudioOwnership.subscribe(listener),
    subscribePodcastBackgroundTasks(listener),
    subscribeAudiobookBackgroundTasks(listener),
  ];
  return () => unsubscribe.forEach((stop) => stop());
}

export function ApkUpdateHost() {
  const session = useApkUpdates();
  return session ? <ActiveHost session={session} /> : null;
}

function ActiveHost({ session }: { session: ApkUpdateSession }) {
  const { controller } = session;
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const admitted = useAuthStore((state) => !!state.user);
  const capabilities = useClientCapabilities(admitted);
  // Null is a settled but unknown server; undefined is the first pending read.
  const connected = admitted && capabilities !== undefined;
  const backend = capabilities?.backend_version ?? null;
  const minimum = capabilities?.minimum_client_versions?.android ?? null;
  const hosted = authService.getBaseUrl() === OFFICIAL_MOBILE_API_ORIGIN;
  useLayoutEffect(() => {
    const startup = connected && !session.started;
    if (startup) session.started = true;
    void controller.dispatch({
      type: startup ? "startup" : "context",
      context: {
        deployment: hosted ? "hosted" : "self_hosted",
        backend_version: backend,
        minimum_client_version: minimum,
      },
    });
  }, [controller, session, connected, backend, minimum, hosted]);

  const onAboutScreen = usePathname() === mobileRoutes.settingsAbout();
  const setup = useIsHomeSetupVisible();
  const uploading = useMobileContentUploadSnapshot().isActive;
  const assistantActive = useMobileAssistantActive();
  const status = useSyncExternalStore(subscribeActivity, activity);
  const ready =
    connected &&
    !setup &&
    !uploading &&
    !assistantActive &&
    status !== "busy" &&
    (status === "ready" || onAboutScreen);
  useLayoutEffect(() => {
    session.ready = ready;
    return () => {
      session.ready = false;
    };
  }, [session, ready]);

  const closed = useRef<UpdateState | null>(null);
  const { title, body } = useUpdateDetails(state);
  useEffect(() => {
    const { version, mandatory } = state;
    if (
      !ready ||
      !version ||
      !title ||
      !state.prompt ||
      closed.current === state
    )
      return;
    const dialog = new AbortController();
    void confirmNativeDialog({
      title,
      message: body || undefined,
      confirmLabel: message("settings:updates.update"),
      cancelLabel: message(
        mandatory ? "common:actions.close" : "settings:updates.later",
      ),
      signal: dialog.signal,
    }).then((approved) => {
      if (dialog.signal.aborted || controller.getState() !== state) return;
      closed.current = state;
      if (!approved && mandatory) return;
      void updateAction(controller, {
        type: approved ? "install" : "later",
        version,
      });
    });
    return () => dialog.abort();
  }, [controller, ready, state, title, body]);

  // About shows progress inline. Other route changes must not replay the notice.
  const showDownloadNotice = state.phase === "downloading" && !onAboutScreen;
  useEffect(() => {
    if (!showDownloadNotice) return;
    const id = showNativeNotice({
      message: message("settings:updates.downloading"),
      durationMs: 0,
    });
    return () => dismissNativeNotice(id);
  }, [showDownloadNotice]);
  return null;
}
