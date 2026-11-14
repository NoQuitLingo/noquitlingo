export type MobileAudioOwnerKind =
  | "podcast-normal"
  | "audiobook-normal"
  | "unified-intensive"
  | "podcast-review";

export type MobileAudioOwnershipLease = {
  generation: number;
  isCurrent: () => boolean;
  release: () => void;
};

type ActiveOwner = {
  generation: number;
  kind: MobileAudioOwnerKind;
  ownerId: string;
  stop: () => void | Promise<void>;
  pause?: () => void | Promise<void>;
  beforeRetire?: () => void;
};

/**
 * Process-lifetime arbiter for native playback handles. A new claim is
 * published before the previous owner is stopped, so a late release from the
 * old owner cannot clear or control the replacement.
 */
class MobileAudioOwnershipCoordinator {
  private active: ActiveOwner | null = null;
  private nextGeneration = 0;
  private pendingStops = 0;
  private uncertainStop = false;
  private readonly listeners = new Set<() => void>();

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  hasPendingStop(): boolean {
    return this.pendingStops > 0 || this.uncertainStop;
  }

  async claim(input: {
    kind: MobileAudioOwnerKind;
    ownerId: string;
    stop: () => void | Promise<void>;
    pause?: () => void | Promise<void>;
    beforeRetire?: () => void;
  }): Promise<MobileAudioOwnershipLease> {
    const current = this.active;
    const replacesSameOwner =
      current?.ownerId === input.ownerId && current.kind === input.kind;
    const owner: ActiveOwner = {
      ...input,
      generation: ++this.nextGeneration,
    };
    this.checkpointBeforeRetirement(current);
    this.active = owner;
    if (current && !replacesSameOwner) {
      await this.stopRetired(current);
    } else this.emit();
    return this.leaseFor(owner);
  }

  /** Pause for microphone input without retiring the player or its progress. */
  async pauseActive(): Promise<void> {
    await this.active?.pause?.();
  }

  async stopActive(): Promise<void> {
    const current = this.active;
    if (!current) return;
    this.checkpointBeforeRetirement(current);
    this.active = null;
    ++this.nextGeneration;
    await this.stopRetired(current);
  }

  private async stopRetired(owner: ActiveOwner): Promise<void> {
    this.pendingStops++;
    this.emit();
    try {
      await owner.stop();
    } catch {
      // Do not offer a popup if a failed native stop leaves playback uncertain.
      this.uncertainStop = true;
    } finally {
      this.pendingStops--;
      this.emit();
    }
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        /* Optional observers cannot block playback. */
      }
    }
  }

  getSnapshot(): {
    generation: number;
    kind: MobileAudioOwnerKind;
    ownerId: string;
  } | null {
    const current = this.active;
    return current
      ? {
          generation: current.generation,
          kind: current.kind,
          ownerId: current.ownerId,
        }
      : null;
  }

  private checkpointBeforeRetirement(owner: ActiveOwner | null): void {
    // A synchronous local measurement still sees the old lease as current.
    // Publication must nevertheless precede asynchronous native teardown.
    try {
      owner?.beforeRetire?.();
    } catch {
      /* Optional work cannot stop a handoff. */
    }
  }

  private leaseFor(owner: ActiveOwner): MobileAudioOwnershipLease {
    return {
      generation: owner.generation,
      isCurrent: () => this.active === owner,
      release: () => {
        if (this.active === owner) {
          this.checkpointBeforeRetirement(owner);
          this.active = null;
          this.emit();
        }
      },
    };
  }
}

export const mobileAudioOwnership = new MobileAudioOwnershipCoordinator();
