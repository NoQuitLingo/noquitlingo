import { authService } from "@noquitlingo/api";
import { validateBackendOriginInput } from "@noquitlingo/shared";
import { useAuthStore, type AuthState } from "@noquitlingo/store";

export function canManageExtensions(state: AuthState): boolean {
  const { user, sessionScope } = state;
  return (
    state.isInitialized &&
    !state.isLoading &&
    !state.retainedLocalAccess &&
    !!user?.is_active &&
    !!user.id &&
    !!user.email &&
    (!user.email_verification_required || user.is_verified === true) &&
    !!sessionScope &&
    state.remoteAdmission?.() === true &&
    sessionScope === authService.getSessionScope()
  );
}

// A visit belongs to one verified subject, saved profile (sessionScope) and
// server. Never transfer a draft, dialog or grant to a new visit, even A→B→A.
export function captureExtensionAccount() {
  const state = useAuthStore.getState();
  if (!state.user || !canManageExtensions(state)) return null;
  const backend = authService.getBaseUrl();
  const server = validateBackendOriginInput(backend);
  if (!server.ok) return null;
  const { id, email } = state.user;
  const { sessionScope, remoteAdmission } = state;
  const runtimeCurrent = authService.captureRuntimeGuard();
  return {
    email,
    origin: server.origin,
    current() {
      const active = useAuthStore.getState();
      return (
        runtimeCurrent() &&
        active.remoteAdmission === remoteAdmission &&
        active.sessionScope === sessionScope &&
        active.user?.id === id &&
        active.user.email === email &&
        authService.getBaseUrl() === backend &&
        canManageExtensions(active)
      );
    },
  };
}

export type ExtensionAccount = NonNullable<
  ReturnType<typeof captureExtensionAccount>
>;

export function displayPairingCode(code: string) {
  return code.length > 4 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

export function readPairingQr(
  data: string,
  origin: string,
):
  | { code: string }
  | { error: "auth:extension.invalidQr" | "auth:extension.wrongServer" } {
  const invalid = { error: "auth:extension.invalidQr" } as const;
  try {
    const qr: unknown = JSON.parse(data);
    if (
      !qr ||
      typeof qr !== "object" ||
      Object.keys(qr).length !== 3 ||
      !("type" in qr) ||
      qr.type !== "lumoralingo-pairing-v1" ||
      !("origin" in qr) ||
      typeof qr.origin !== "string" ||
      !("code" in qr) ||
      typeof qr.code !== "string" ||
      !/^[A-Z]{8}$/.test(qr.code)
    )
      return invalid;
    // The QR is never a routing input. Compare it verbatim to our known origin.
    if (qr.origin !== origin)
      return { error: "auth:extension.wrongServer" } as const;
    return { code: qr.code } as const;
  } catch {
    return invalid;
  }
}
