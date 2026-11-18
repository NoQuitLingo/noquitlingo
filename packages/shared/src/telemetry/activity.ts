import type { ActiveUseClock } from "./activeUse";
import type { AnalyticsFeature } from "./contracts";
import type { LearningAnalytics, LearningAttempt } from "./learning";

interface LearningSource {
  feature: AnalyticsFeature;
  isCurrent(): boolean;
  learning: LearningAnalytics;
  handle: LearningAttempt;
}

const inactiveAttempt = Object.freeze({
  ready() {},
  complete() {},
  dispose() {},
});

type AudioMeasurement = ReturnType<ActiveUseClock["attachAudio"]>;
type ForegroundMeasurement = ReturnType<ActiveUseClock["beginForeground"]>;
interface AudioSource {
  attempt: LearningSource | null;
  read(): unknown;
  isCurrent(): boolean;
  measurement: AudioMeasurement | null;
  playing: boolean | null;
  busy: boolean | null;
  lastCheckpoint: number;
}
interface ForegroundSource {
  attempt: LearningSource | null;
  feature: AnalyticsFeature;
  isCurrent(): boolean;
  measurement: ForegroundMeasurement | null;
  ready: boolean;
  lastInteraction: number;
}

/** No SDK, storage, timers or React dependency. Live domain owners can register
 * before admission; a later binding starts a fresh window, never replays time. */
export class UsageActivityBridge {
  private clock: ActiveUseClock | null = null;
  private learning: LearningAnalytics | null = null;
  private readonly attempts = new Map<AnalyticsFeature, LearningSource>();
  private binding = 0;
  private visible = false;
  private audio: AudioSource | null = null;
  private foreground: ForegroundSource | null = null;
  private stopSurface: { isCurrent(): boolean } | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly now = () => performance.now()) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Only lifecycle/play-state boundaries publish, never progress/gesture ticks. */
  private publish(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Optional presentation cannot interrupt learning or playback.
      }
    }
  }

  stoppingPoint() {
    return {
      visible: this.visible,
      // An unconfirmed/loading player is not permission to interrupt.
      playing: Boolean(this.audio?.isCurrent() && this.audio.playing === true),
      audioBusy: Boolean(this.audio && this.audio.busy !== false),
      audioRegistered: Boolean(this.audio?.isCurrent()),
      learning: Boolean(this.foreground?.isCurrent()),
      naturalStop: Boolean(this.stopSurface?.isCurrent()),
      bound: this.clock !== null,
    };
  }

  bind(
    next: ActiveUseClock,
    learning: LearningAnalytics | null = null,
  ): () => void {
    const token = ++this.binding;
    this.retireAttempts();
    this.clock?.reset();
    this.clock = next;
    this.learning = learning;
    if (this.audio) this.audio.measurement = null;
    if (this.foreground) this.foreground.measurement = null;
    next.setVisible(this.visible);
    if (this.audio?.isCurrent()) this.connectAudio(this.audio);
    if (this.foreground?.isCurrent()) this.connectForeground(this.foreground);
    this.publish();
    return () => {
      if (this.binding !== token) return;
      this.binding++;
      this.clock?.reset();
      this.clock = null;
      this.retireAttempts();
      this.learning = null;
      if (this.audio) this.audio.measurement = null;
      if (this.foreground) this.foreground.measurement = null;
      this.publish();
    };
  }

  setVisible(next: boolean): void {
    const entering = next && !this.visible;
    this.visible = next;
    // Settle the old visit (including real background audio) before opening one.
    this.clock?.setVisible(next);
    if (entering) {
      this.learning?.beginObservedVisit();
      this.clock?.checkpoint();
    }
    this.publish();
  }

  /** A focused, ready Home/Library surface, not a route-name guess or a loader. */
  beginStoppingPoint(isCurrent: () => boolean): () => void {
    const owner = { isCurrent };
    this.stopSurface = owner;
    this.publish();
    return () => {
      if (this.stopSurface !== owner) return;
      this.stopSurface = null;
      this.publish();
    };
  }

  private retireAttempts(): void {
    for (const owner of this.attempts.values())
      owner.learning.stop(owner.handle);
    this.attempts.clear();
  }

  private currentAttempt(
    owner: LearningSource | null,
  ): owner is LearningSource {
    return Boolean(
      owner &&
      this.learning === owner.learning &&
      this.attempts.get(owner.feature) === owner &&
      owner.isCurrent(),
    );
  }

  private readyAttempt(owner: LearningSource | null): void {
    if (!this.currentAttempt(owner)) return;
    this.clock?.checkpoint();
    if (!this.currentAttempt(owner)) return;
    owner.learning.ready(owner.handle);
    // Opening optional sampling starts a fresh baseline, never a pre-consent tail.
    this.clock?.checkpoint();
  }

  private activeAttempt(
    owner: LearningSource | null,
    milliseconds: number,
  ): void {
    if (this.currentAttempt(owner))
      owner.learning.active(owner.handle, milliseconds);
  }

  /** Entry/request, not readiness. A missing consent/runtime never replays later. */
  beginAttempt(feature: AnalyticsFeature, isCurrent: () => boolean) {
    if (!isCurrent()) return inactiveAttempt;
    this.clock?.checkpoint();
    const previous = this.attempts.get(feature);
    if (previous) previous.learning.stop(previous.handle);
    this.attempts.delete(feature);
    const learning = this.learning;
    const handle = learning?.start(feature);
    if (!learning || !handle) return inactiveAttempt;
    const owner: LearningSource = { feature, isCurrent, learning, handle };
    this.attempts.set(feature, owner);
    return {
      ready: () => this.readyAttempt(owner),
      complete: () => {
        if (!this.currentAttempt(owner)) return;
        this.clock?.checkpoint();
        if (this.currentAttempt(owner)) learning.complete(handle);
      },
      dispose: () => {
        if (this.attempts.get(feature) !== owner) return;
        this.clock?.checkpoint();
        learning.stop(handle);
        this.attempts.delete(feature);
      },
    };
  }

  private connectAudio(owner: AudioSource): void {
    owner.measurement =
      this.clock?.attachAudio(
        () => (this.audio === owner && owner.isCurrent() ? owner.read() : null),
        (milliseconds) => {
          if (this.audio === owner && owner.isCurrent())
            this.activeAttempt(owner.attempt, milliseconds);
        },
      ) ?? null;
  }

  observeAudio(
    read: () => unknown,
    isCurrent: () => boolean,
    feature?: "podcast" | "audiobook",
  ) {
    if (!isCurrent())
      return {
        checkpoint() {},
        status(_playing: boolean, _busy?: boolean) {},
        dispose() {},
      };
    this.audio?.measurement?.dispose();
    const owner: AudioSource = {
      attempt: feature ? (this.attempts.get(feature) ?? null) : null,
      read,
      isCurrent,
      measurement: null,
      playing: null,
      busy: null,
      lastCheckpoint: 0,
    };
    this.audio = owner;
    if (this.clock) this.connectAudio(owner);
    this.publish();
    const checkpoint = () => {
      if (this.audio !== owner || !owner.isCurrent()) return;
      owner.measurement?.checkpoint();
    };
    return {
      checkpoint,
      status: (playing: boolean, busy = playing) => {
        if (this.audio !== owner || !owner.isCurrent()) return;
        const changed = playing !== owner.playing || busy !== owner.busy;
        const now = this.now();
        if (changed || now - owner.lastCheckpoint >= 30_000) {
          checkpoint();
          owner.lastCheckpoint = now;
        }
        if (playing && owner.playing !== true) this.readyAttempt(owner.attempt);
        owner.playing = playing;
        owner.busy = busy;
        if (changed) this.publish();
      },
      dispose: () => {
        if (this.audio !== owner) return;
        owner.measurement?.dispose();
        owner.measurement = null;
        this.audio = null;
        this.publish();
      },
    };
  }

  private connectForeground(owner: ForegroundSource): void {
    // A long-idle retained screen must wait for a fresh readiness/gesture signal.
    if (owner.ready && this.now() - owner.lastInteraction > 30_000) return;
    owner.measurement =
      this.clock?.beginForeground((milliseconds) => {
        if (
          owner.feature === "reading" &&
          this.foreground === owner &&
          owner.isCurrent()
        )
          this.activeAttempt(owner.attempt, milliseconds);
      }) ?? null;
    if (owner.ready) owner.measurement?.ready();
  }

  beginForeground(
    isCurrent: () => boolean,
    feature: AnalyticsFeature = "reading",
  ) {
    if (!isCurrent()) return { ready() {}, interact() {}, dispose() {} };
    this.foreground?.measurement?.dispose();
    const owner: ForegroundSource = {
      attempt: this.attempts.get(feature) ?? null,
      feature,
      isCurrent,
      measurement: null,
      ready: false,
      lastInteraction: -Infinity,
    };
    this.foreground = owner;
    this.connectForeground(owner);
    this.publish();
    return {
      ready: () => {
        if (this.foreground !== owner || !owner.isCurrent() || owner.ready)
          return;
        owner.ready = true;
        owner.lastInteraction = this.now();
        if (!owner.measurement) this.connectForeground(owner);
        else {
          owner.measurement.ready();
          owner.measurement.interact();
        }
        if (owner.feature === "reading") this.readyAttempt(owner.attempt);
      },
      interact: () => {
        if (this.foreground !== owner || !owner.isCurrent() || !owner.ready)
          return;
        const now = this.now();
        // Continuous scrolling must not turn every native/UI frame into a read.
        if (now - owner.lastInteraction < 1_000) return;
        owner.lastInteraction = now;
        if (!owner.measurement) this.connectForeground(owner);
        else owner.measurement.interact();
      },
      dispose: () => {
        if (this.foreground !== owner) return;
        owner.measurement?.dispose();
        owner.measurement = null;
        this.foreground = null;
        this.publish();
      },
    };
  }
}
