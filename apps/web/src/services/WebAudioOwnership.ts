export type WebAudioOwnerKind =
  "podcast-normal" | "audiobook-normal" | "intensive";

export interface WebAudioOwnershipSnapshot {
  generation: number;
  kind: WebAudioOwnerKind | null;
  ownerId: string | null;
}

export interface WebAudioOwnershipLease {
  generation: number;
  isCurrent: () => boolean;
  release: (options?: { restoreDisplaced?: boolean }) => void;
}

type StopOwner = () => void | Promise<void>;

function clearMediaSession(): void {
  const session =
    typeof navigator === "undefined" ? null : navigator.mediaSession;
  if (!session) return;
  session.metadata = null;
  session.playbackState = "none";
  for (const action of [
    "play",
    "pause",
    "seekbackward",
    "seekforward",
    "seekto",
    "nexttrack",
    "previoustrack",
    "stop",
  ] as MediaSessionAction[]) {
    try {
      session.setActionHandler(action, null);
    } catch {
      /* Unsupported action. */
    }
  }
  try {
    session.setPositionState();
  } catch {
    /* Optional browser support. */
  }
}

interface ActiveOwner extends WebAudioOwnershipSnapshot {
  kind: WebAudioOwnerKind;
  ownerId: string;
  stop: StopOwner;
  beforeRetire?: () => void;
}

const EMPTY_SNAPSHOT: WebAudioOwnershipSnapshot = {
  generation: 0,
  kind: null,
  ownerId: null,
};

class WebAudioOwnership {
  private generation = 0;
  private active: ActiveOwner | null = null;
  private inactiveSnapshot: WebAudioOwnershipSnapshot = EMPTY_SNAPSHOT;
  private listeners = new Set<() => void>();

  getSnapshot = (): WebAudioOwnershipSnapshot =>
    this.active ?? this.inactiveSnapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  claim(input: {
    kind: WebAudioOwnerKind;
    ownerId: string;
    stop: StopOwner;
    beforeRetire?: () => void;
  }): WebAudioOwnershipLease {
    const previous = this.active;
    const generation = ++this.generation;
    const active: ActiveOwner = {
      generation,
      kind: input.kind,
      ownerId: input.ownerId,
      stop: input.stop,
      beforeRetire: input.beforeRetire,
    };
    this.checkpointBeforeRetirement(previous);

    // Publish the replacement first. A late release or asynchronous stop from
    // the displaced owner can therefore never clear the new owner.
    this.active = active;
    this.emit();

    if (previous && previous.ownerId !== input.ownerId) {
      void Promise.resolve(previous.stop()).catch(() => undefined);
    }

    const displaced = previous?.ownerId !== input.ownerId ? previous : null;
    return {
      generation,
      isCurrent: () => this.active?.generation === generation,
      release: (options) => {
        if (this.active?.generation !== generation) return;
        this.checkpointBeforeRetirement(this.active);
        if (options?.restoreDisplaced && displaced) {
          this.active = {
            ...displaced,
            generation: ++this.generation,
          };
        } else {
          this.active = null;
          this.inactiveSnapshot = {
            ...EMPTY_SNAPSHOT,
            generation: this.generation,
          };
        }
        this.emit();
      },
    };
  }

  retireActive(): void {
    const previous = this.active;
    if (!previous) return;
    this.checkpointBeforeRetirement(previous);
    this.active = null;
    ++this.generation;
    this.inactiveSnapshot = {
      ...EMPTY_SNAPSHOT,
      generation: this.generation,
    };
    this.emit();
    void Promise.resolve(previous.stop()).catch(() => undefined);
  }

  private checkpointBeforeRetirement(owner: ActiveOwner | null): void {
    try {
      owner?.beforeRetire?.();
    } catch {
      /* Optional activity cannot block a handoff. */
    }
  }

  private emit() {
    // Physical ownership and system controls change together. Inactive provider
    // effects must not clear the replacement owner's newly installed handlers.
    clearMediaSession();
    this.listeners.forEach((listener) => listener());
  }
}

export const webAudioOwnership = new WebAudioOwnership();

/**
 * Synchronously withdraw the active handle before an account/runtime mutation.
 * The owner's stop callback may finish its already-scoped durable checkpoint
 * asynchronously, but it cannot retain playback ownership across the change.
 */
export function retireActiveWebAudioOwner(): void {
  webAudioOwnership.retireActive();
}
