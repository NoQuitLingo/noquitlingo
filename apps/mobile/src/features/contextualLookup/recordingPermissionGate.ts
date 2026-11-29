export interface RecordingPermissionResult {
  granted: boolean;
  canAskAgain: boolean;
  status?: string;
}

export interface RecordingPermissionDiagnostic {
  name: string;
  elapsedMs?: number;
  permissionStatus?: string;
  errorKind?: string;
}

interface RecordingPermissionGateDependencies {
  getAppState: () => string;
  getPermission: () => Promise<RecordingPermissionResult>;
  onDiagnostic?: (event: RecordingPermissionDiagnostic) => void;
  requestPermission: () => Promise<RecordingPermissionResult>;
  waitForActive: () => Promise<void>;
}

const denied = () =>
  Object.assign(new Error("Microphone permission is required."), {
    code: "permission_denied",
  });

const permissionStatus = (permission: RecordingPermissionResult) =>
  permission.granted ? "granted" : permission.status || "not_granted";

const errorKind = (error: unknown) => {
  const candidate = error as { code?: unknown; name?: unknown } | null;
  if (typeof candidate?.code === "string") return candidate.code;
  if (typeof candidate?.name === "string") return candidate.name;
  return "permission_error";
};

export class RecordingPermissionGate {
  private systemPromptInFlight = false;

  constructor(
    private readonly dependencies: RecordingPermissionGateDependencies,
  ) {}

  shouldCancelForAppState(state: string) {
    return state !== "active" && !this.systemPromptInFlight;
  }

  async prepare(isCurrent = () => true) {
    const checkedAt = Date.now();
    const existing = await this.dependencies.getPermission();
    this.dependencies.onDiagnostic?.({
      name: "permission.checked",
      elapsedMs: Date.now() - checkedAt,
      permissionStatus: permissionStatus(existing),
    });
    if (!isCurrent()) {
      throw Object.assign(new Error("Dictation was cancelled."), {
        code: "cancelled",
      });
    }
    if (existing.granted) return;
    // An expired Android one-time grant is denied but can still be requested.
    if (!existing.canAskAgain) throw denied();

    this.systemPromptInFlight = true;
    const requestedAt = Date.now();
    this.dependencies.onDiagnostic?.({ name: "permission.requested" });
    try {
      const permission = await this.dependencies.requestPermission();
      this.dependencies.onDiagnostic?.({
        name: "permission.result",
        elapsedMs: Date.now() - requestedAt,
        permissionStatus: permissionStatus(permission),
      });
      if (this.dependencies.getAppState() !== "active") {
        await this.dependencies.waitForActive();
      }
      if (!permission.granted) throw denied();
    } catch (error) {
      this.dependencies.onDiagnostic?.({
        name: "permission.error",
        errorKind: errorKind(error),
      });
      throw error;
    } finally {
      this.systemPromptInFlight = false;
    }
  }
}
