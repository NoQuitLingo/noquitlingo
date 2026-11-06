import type { ActiveUseClock } from "@lumoralingo/shared/telemetry";

type Clock = ActiveUseClock;
type Measurement = ReturnType<Clock["attachAudio"]>;
export interface MobileActiveAudio {
  checkpoint(): void;
  status(playing: boolean): void;
  dispose(): void;
}
interface Source {
  read: () => unknown;
  isCurrent: () => boolean;
  measurement: Measurement | null;
}
let clock: Clock | null = null;
let binding = 0;
let visible = false;
let source: Source | null = null;

/** Type-only bridge: playback startup never imports the optional runtime/SDK. */
export function bindMobileActiveUse(next: Clock): () => void {
  const token = ++binding;
  clock?.reset();
  clock = next;
  if (source) source.measurement = null;
  next.setVisible(visible);
  if (source?.isCurrent()) connect(source);
  return () => {
    if (binding !== token) return;
    binding++;
    clock?.reset(); // Discard the old context's pending interval, never flush it.
    clock = null;
    if (source) source.measurement = null;
  };
}

/** Called by the existing root AppState listener, before functional async work. */
export function setMobileActiveUseVisible(next: boolean): void {
  visible = next;
  clock?.setVisible(next);
}

function connect(owner: Source): void {
  owner.measurement =
    clock?.attachAudio(() =>
      source === owner && owner.isCurrent() ? owner.read() : null,
    ) ?? null;
}

/** Capture the actual handle + ownership/runtime guard, not a mutable global player. */
export function observeMobileActualAudio(
  read: () => unknown,
  isCurrent: () => boolean,
): MobileActiveAudio {
  if (!isCurrent()) return { checkpoint() {}, status() {}, dispose() {} };
  source?.measurement?.dispose();
  const owner: Source = { read, isCurrent, measurement: null };
  source = owner;
  if (clock && isCurrent()) connect(owner);
  let lastPlaying: boolean | null = null;
  let lastCheckpoint = 0;
  const checkpoint = () => {
    if (source !== owner || !owner.isCurrent()) return;
    owner.measurement?.checkpoint();
  };
  return {
    checkpoint,
    status(playing) {
      if (source !== owner || !owner.measurement) return;
      const now = performance.now();
      // Reuse native status delivery, not another interval or background wakeup.
      if (playing !== lastPlaying || now - lastCheckpoint >= 30_000) {
        checkpoint();
        lastCheckpoint = now;
      }
      lastPlaying = playing;
    },
    dispose() {
      if (source !== owner) return;
      owner.measurement?.dispose();
      owner.measurement = null;
      source = null;
    },
  };
}
