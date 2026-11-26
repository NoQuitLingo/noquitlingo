import { Platform } from "react-native";
import { authService } from "@lumoralingo/api";
import { useAuthStore, useSettingsStore } from "@lumoralingo/store";
import {
  publishNativeLookupState,
  retireNativeLookupState,
} from "../../../modules/local-dictionaries";

export type NativeLookupPalette = {
  background: string;
  card: string;
  raised?: string;
  foreground: string;
  secondary: string;
  muted: string;
  border: string;
  primaryBackground: string;
  primaryForeground: string;
  infoBackground?: string;
  selectedBackground: string;
  error: string;
};
export type NativeLookupPresentation = {
  version: 1;
  locale: string;
  explanationLocale: string;
  themePreference: "system" | "light" | "dark";
  light: NativeLookupPalette;
  dark: NativeLookupPalette;
  strings: Record<string, string>;
};
let revision = 0;
let refreshOwner: (() => void) | undefined;
let suspended = false;
let sawUnadmitted = false;
let retirementHolds = 0;
function admitted() {
  const auth = useAuthStore.getState();
  return Boolean(auth.isInitialized && auth.user && auth.remoteAdmission?.());
}
function withdraw() {
  revision++;
  if (Platform.OS === "ios") retireNativeLookupState();
}

/** Called synchronously at account/backend retirement, before teardown waits.
 * It withdraws only extension network ownership, not device dictionary grants. */
export function retireNativeLookupProjection() {
  // A token refresh/settings effect during an awaited logout must not republish
  // the still-admitted old account. Require observed withdrawal followed by a
  // new admission, not just a fresh token in that same old scope.
  if (!suspended) sawUnadmitted = false;
  suspended = true;
  sawUnadmitted ||= !admitted();
  withdraw();
}
export function refreshNativeLookupProjection() {
  refreshOwner?.();
}
/** Covers UI teardown that must await local/native cleanup before the auth
 * store itself can clear. A concurrent old-account refresh cannot reopen it. */
export function holdNativeLookupProjection(): () => void {
  retirementHolds++;
  retireNativeLookupProjection();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    retirementHolds--;
    refreshNativeLookupProjection();
  };
}

/** One root-owned, storage-only projection. Background/unmount never deletes a
 * valid persisted projection: the supported extension must work with the app
 * terminated. Cleanup fences this JS owner and its late storage completions. */
export function startNativeLookupProjection(
  presentation: NativeLookupPresentation,
): () => void {
  if (Platform.OS !== "ios") return () => {};
  let alive = true;
  const update = () => {
    if (!alive) return;
    const admission = admitted();
    if (suspended && !admission) sawUnadmitted = true;
    if (suspended && sawUnadmitted && admission) suspended = false;
    withdraw();
    const ticket = revision;
    const runtime = authService.captureRuntimeGuard();
    const local = authService.captureLocalAdmissionGuard();
    const scope = authService.getSessionScope();
    const backend = authService.getBaseUrl();
    const online =
      retirementHolds === 0 && !suspended && admission && Boolean(scope);
    const settings = useSettingsStore.getState();
    const raw = JSON.stringify({
      ...presentation,
      backendBaseUrl: backend,
      accountScope: online ? scope : null,
      ...(settings.enabledDictionarySourceSelectionExplicit
        ? { serverSourceIds: settings.enabledDictionarySourceIds }
        : {}),
    });
    // Local publication cannot wait behind a credential/storage read. No token
    // is merged into this JSON, even transiently for logging/serialization.
    publishNativeLookupState(raw, null, null);
    if (!online) return;
    const current = () =>
      alive &&
      ticket === revision &&
      runtime() &&
      local() &&
      authService.getSessionScope() === scope &&
      authService.getBaseUrl() === backend &&
      retirementHolds === 0 &&
      !suspended &&
      admitted();
    void authService
      .getStoredAccessTokenProjection()
      .then((credential) => {
        if (!current() || !credential) return;
        publishNativeLookupState(
          raw,
          credential.accessToken,
          credential.expiresAt,
        );
      })
      .catch(() => {
        // Keep the already-published guest/local settings. No storage detail or
        // credential-bearing exception is logged by this capability boundary.
      });
  };
  const auth = useAuthStore.subscribe((state, previous) => {
    if (
      state.isInitialized !== previous.isInitialized ||
      state.user?.id !== previous.user?.id ||
      state.sessionScope !== previous.sessionScope ||
      state.remoteAdmission !== previous.remoteAdmission
    )
      update();
  });
  const token = authService.subscribeAccessToken(update);
  refreshOwner = update;
  update();
  return () => {
    alive = false;
    revision++;
    auth();
    token();
    if (refreshOwner === update) refreshOwner = undefined;
  };
}
