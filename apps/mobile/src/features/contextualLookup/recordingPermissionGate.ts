export interface RecordingPermissionResult {
  granted: boolean;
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

  async prepare() {
    const checkedAt = Date.now();
    const existing = await this.dependencies.getPermission();
    this.dependencies.onDiagnostic?.({
      name: "permission.checked",
      elapsedMs: Date.now() - checkedAt,
      permissionStatus: permissionStatus(existing),
    });
    if (existing.granted) return;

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
      if (!permission.granted) {
        throw Object.assign(new Error("Microphone permission is required."), {
          code: "permission_denied",
        });
      }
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
