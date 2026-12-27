import { apiDelete, apiGet, apiPost } from "./auth";
import { runWithRequestDeadline } from "./requestDeadline";
import type { components } from "./schema";

type Schemas = components["schemas"];
export type ExtensionDevice = Schemas["ExtensionDevice"];
const base = "/api/auth/extension";
const deadlineMs = 10_000;

// Only the signed-in app uses this client. Never route a credential or a
// pairing code to an address read from a QR code.
const options = (signal: AbortSignal) =>
  ({
    signal,
    credentials: "omit",
    redirect: "error",
    mutationNotification: "none",
  }) as const;

function decide(action: "approve" | "reject", approvalToken: string) {
  const body: Schemas["ExtensionPairingDecisionRequest"] = {
    approval_token: approvalToken,
  };
  return runWithRequestDeadline(
    (signal) =>
      apiPost<void>(`${base}/pairing/${action}`, body, options(signal)),
    deadlineMs,
  );
}

export const extensionPairing = {
  inspect(code: string) {
    const body: Schemas["ExtensionPairingInspectRequest"] = { code };
    return runWithRequestDeadline(
      (signal) =>
        apiPost<Schemas["ExtensionPairingInspectResponse"]>(
          `${base}/pairing/inspect`,
          body,
          options(signal),
        ),
      deadlineMs,
    );
  },
  approve: (approvalToken: string) => decide("approve", approvalToken),
  reject: (approvalToken: string) => decide("reject", approvalToken),
  devices() {
    return runWithRequestDeadline(
      (signal) => apiGet<ExtensionDevice[]>(`${base}/devices`, options(signal)),
      deadlineMs,
    );
  },
  revoke(id: string) {
    return runWithRequestDeadline(
      (signal) =>
        apiDelete<void>(
          `${base}/devices/${encodeURIComponent(id)}`,
          options(signal),
        ),
      deadlineMs,
    );
  },
};
