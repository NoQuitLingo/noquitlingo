import type { MessageDescriptor } from "@lumoralingo/i18n";

const HUGGING_FACE_PREFIX = "https://huggingface.co/";
const HF_MIRROR_ENDPOINT = "https://hf-mirror.com/";

/** The attempt includes integrity checks; only verified public bytes may succeed. */
export async function withNanoDownloadFallback<T>(
  url: string,
  download: (sourceUrl: string) => Promise<T>,
): Promise<T> {
  try {
    return await download(url);
  } catch (error) {
    if (
      !url.startsWith(HUGGING_FACE_PREFIX) ||
      (error instanceof Error && error.name === "AbortError")
    )
      throw error;
    return download(HF_MIRROR_ENDPOINT + url.slice(HUGGING_FACE_PREFIX.length));
  }
}

export type NanoPreparationPhase = "checking" | "downloading" | "verifying";
export type NanoPreparationStatus =
  "idle" | NanoPreparationPhase | "ready" | "error";
export interface NanoPreparationSnapshot {
  readonly status: NanoPreparationStatus;
  readonly completedBytes: number;
  readonly totalBytes: number;
  readonly persistent: boolean;
}
export type NanoPreparationProgress = (
  completedBytes: number,
  phase: NanoPreparationPhase,
) => void;

/** One app-lived, device-local job. Rendering subscribes; routes never own its lifetime. */
export class NanoPreparationController {
  private listeners = new Set<() => void>();
  private state: NanoPreparationSnapshot;
  private job: Promise<boolean> | null = null;
  constructor(
    totalBytes: number,
    private readonly prepareAssets: (
      progress: NanoPreparationProgress,
    ) => Promise<{ persistent: boolean }>,
  ) {
    this.state = {
      status: "idle",
      completedBytes: 0,
      totalBytes,
      persistent: true,
    };
  }
  getSnapshot = (): NanoPreparationSnapshot => this.state;
  getStatus = (): NanoPreparationStatus => this.state.status;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  ensure = (): Promise<boolean> => this.start(false);
  retry = (): Promise<boolean> => this.start(true);

  /** A prepared file/session-only worker can disappear independently of UI state. */
  invalidate = (): void => {
    if (!this.job && this.state.status === "ready")
      this.publish({ ...this.state, status: "error" });
  };
  private publish(next: NanoPreparationSnapshot): void {
    this.state = next;
    this.listeners.forEach((listener) => listener());
  }
  private start(retry: boolean): Promise<boolean> {
    if (this.job) return this.job;
    if (this.state.status === "ready") return Promise.resolve(true);
    if (this.state.status === "error" && !retry) return Promise.resolve(false);
    this.job = Promise.resolve()
      .then(() =>
        this.prepareAssets((bytes, phase) => {
          const completedBytes = Math.max(
            0,
            Math.min(this.state.totalBytes, Number.isFinite(bytes) ? bytes : 0),
          );
          // Byte callbacks can be frequent. Publish at percent boundaries, plus phase changes.
          if (
            phase === this.state.status &&
            Math.floor((100 * completedBytes) / this.state.totalBytes) ===
              Math.floor(
                (100 * this.state.completedBytes) / this.state.totalBytes,
              )
          )
            return;
          this.publish({ ...this.state, status: phase, completedBytes });
        }),
      )
      .then(
        (result) => {
          this.job = null;
          this.publish({
            ...this.state,
            status: "ready",
            completedBytes: this.state.totalBytes,
            persistent: result.persistent,
          });
          return true;
        },
        () => {
          this.job = null;
          this.publish({ ...this.state, status: "error" });
          return false;
        },
      );
    this.publish({ ...this.state, status: "checking", completedBytes: 0 });
    return this.job;
  }
}

/** Both adapters count checked cache hits and in-flight bytes against their manifest. */
export function createNanoProgressTracker(
  resources: readonly { id: string; bytes: number }[],
  report: NanoPreparationProgress,
) {
  const sizes = new Map(
    resources.map((resource) => [resource.id, resource.bytes]),
  );
  const completed = new Map<string, number>();
  return (id: string, bytes: number, phase: NanoPreparationPhase) => {
    completed.set(id, Math.max(0, Math.min(sizes.get(id) ?? 0, bytes)));
    report(
      [...completed.values()].reduce((sum, value) => sum + value, 0),
      phase,
    );
  };
}
export function nanoPreparationMessage(
  status: NanoPreparationStatus,
  persistent = true,
): MessageDescriptor {
  switch (status) {
    case "idle":
      return { id: "settings:lookupPronunciation.preparationIdle" };
    case "checking":
      return { id: "settings:lookupPronunciation.preparationChecking" };
    case "downloading":
      return { id: "settings:lookupPronunciation.preparationDownloading" };
    case "verifying":
      return { id: "settings:lookupPronunciation.preparationVerifying" };
    case "ready":
      return {
        id: persistent
          ? "settings:lookupPronunciation.preparationReady"
          : "settings:lookupPronunciation.preparationSessionReady",
      };
    case "error":
      return { id: "settings:lookupPronunciation.preparationFailed" };
  }
}
export function isNanoPreparing(status: NanoPreparationStatus): boolean {
  return (
    status === "checking" || status === "downloading" || status === "verifying"
  );
}
