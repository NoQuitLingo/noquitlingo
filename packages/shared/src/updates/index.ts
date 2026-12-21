import { compatibility, sanitizeContext, validateDecision } from "./catalog";
import type {
  UpdateCheckRequest,
  UpdateCommand,
  UpdateContext,
  UpdateController,
  UpdateControllerOptions,
  UpdateOffer,
  UpdatePreferences,
  UpdateState,
} from "./types";

export type * from "./types";
export { sanitizeContext };

const HOUR = 60 * 60 * 1000;

function readPreferences(raw: unknown): UpdatePreferences {
  const saved = raw as Partial<UpdatePreferences> | null;
  return {
    automatic: saved?.automatic !== false,
    channel: saved?.channel === "preview" ? "preview" : "stable",
    lastCheck: typeof saved?.lastCheck === "number" ? saved.lastCheck : 0,
    laterVersion:
      typeof saved?.laterVersion === "string" ? saved.laterVersion : null,
    laterUntil: typeof saved?.laterUntil === "number" ? saved.laterUntil : 0,
  };
}

/** One instance per running installation. Only preferences survive a restart, never an installer decision. */
export function createUpdateController(
  options: UpdateControllerOptions,
): UpdateController {
  let prefs = readPreferences(options.preferences);
  let context: UpdateContext = {
    deployment: "self_hosted",
    backend_version: null,
    minimum_client_version: null,
  };
  let offer: UpdateOffer | null = null;
  let active: AbortController | undefined;
  let checking: Promise<UpdateState> | undefined;
  let manual = false;
  let disposed = false;
  const listeners = new Set<(state: UpdateState) => void>();
  const request = (): UpdateCheckRequest => ({
    ...options.target,
    ...context,
    channel: prefs.channel,
  });
  const empty = {
    version: null,
    mandatory: false,
    prompt: false,
    notes: [],
    latestVersion: null,
    latestMinimumServerVersion: null,
  };
  let state: UpdateState = {
    ...empty,
    phase: "idle",
    automatic: prefs.automatic,
    channel: prefs.channel,
    channels: ["stable", "preview"],
    compatibility: compatibility(request()),
  };

  function emit(change: Partial<UpdateState>) {
    state = { ...state, ...change };
    for (const listener of listeners) listener(state);
    return state;
  }

  // Serialize writes so a slow storage adapter cannot resurrect older settings.
  let writes = Promise.resolve();
  function save(change: Partial<UpdatePreferences>) {
    const next = { ...prefs, ...change };
    prefs = next;
    writes = writes
      .then(() => options.savePreferences(next))
      .catch(() => {
        if (!disposed && prefs === next)
          emit({ phase: "error", prompt: false });
      });
    return writes;
  }

  function cancel() {
    active?.abort();
    active = undefined;
    checking = undefined;
    offer = null;
  }

  function check(fromUser: boolean): Promise<UpdateState> {
    if (checking) {
      manual ||= fromUser;
      return checking;
    }
    const start = Date.now();
    const elapsed = start - prefs.lastCheck;
    if (
      !fromUser &&
      (!prefs.automatic || (elapsed >= 0 && elapsed < 6 * HOUR))
    ) {
      return Promise.resolve(state);
    }
    const input = request();
    const operation = new AbortController();
    active = operation;
    offer = null;
    manual = fromUser;
    const timeout = setTimeout(() => operation.abort(), 12_000);
    checking = Promise.resolve().then(async () => {
      try {
        const result = await options.check(input, operation.signal);
        if (active !== operation) return state;
        validateDecision(input, result);
        offer = result.recommended;
        const delay = prefs.laterUntil - start;
        const suppressed =
          prefs.laterVersion === offer?.version &&
          delay > 0 &&
          delay <= 24 * HOUR;
        const { status } = result;
        emit({
          phase: offer ? "available" : "current",
          compatibility:
            status === "server_too_old" || status === "client_too_old"
              ? status
              : compatibility(input),
          version: offer?.version ?? null,
          mandatory: result.mandatory,
          prompt: !!offer && (manual || result.mandatory || !suppressed),
          channels: result.enabled_channels,
          notes: result.notes,
          latestVersion: result.latest_version,
          latestMinimumServerVersion: result.latest_minimum_server_version,
        });
      } catch {
        if (active === operation) emit({ phase: manual ? "error" : "idle" });
      } finally {
        clearTimeout(timeout);
        if (active === operation) {
          active = undefined;
          checking = undefined;
          await save({ lastCheck: start });
        }
      }
      return state;
    });
    emit({ ...empty, phase: "checking", compatibility: compatibility(input) });
    return checking;
  }

  async function install(version: string) {
    if (!offer || version !== offer.version || state.phase !== "available")
      return state;
    const operation = new AbortController();
    active = operation;
    emit({ phase: "downloading", prompt: false });
    try {
      await options.install(offer, operation.signal, () => {
        if (active === operation) emit({ phase: "installing" });
      });
      // Android may return here after opening the system confirmation UI.
      if (active === operation) emit({ phase: "available" });
    } catch {
      if (active === operation) {
        offer = null;
        emit({ ...empty, phase: "error" });
      }
    } finally {
      if (active === operation) active = undefined;
    }
    return state;
  }

  async function dispatch(command: UpdateCommand): Promise<UpdateState> {
    if (disposed || state.phase === "installing") return state;
    switch (command.type) {
      case "startup":
      case "context": {
        const next = sanitizeContext(command.context);
        if (
          next.deployment !== context.deployment ||
          next.backend_version !== context.backend_version ||
          next.minimum_client_version !== context.minimum_client_version
        ) {
          cancel();
          context = next;
          emit({
            ...empty,
            phase: "idle",
            compatibility: compatibility(request()),
          });
        }
        return command.type === "startup" && state.phase === "idle"
          ? check(false)
          : state;
      }
      case "channel":
        if (
          !state.channels.includes(command.channel) ||
          command.channel === prefs.channel
        )
          return state;
        cancel();
        void save({ channel: command.channel });
        emit({ ...empty, channel: prefs.channel, phase: "idle" });
        return check(true);
      case "automatic":
        if (!command.enabled && checking && !manual) {
          cancel();
          emit({ phase: "idle" });
        }
        emit({ automatic: command.enabled });
        await save({ automatic: command.enabled });
        return state;
      case "check":
        return state.phase === "downloading" ? state : check(true);
      case "later":
        if (
          state.mandatory ||
          command.version !== state.version ||
          state.phase !== "available"
        )
          return state;
        emit({ prompt: false });
        await save({
          laterVersion: command.version,
          laterUntil: Date.now() + 24 * HOUR,
        });
        return state;
      case "install":
        return install(command.version);
    }
  }

  return {
    getState: () => state,
    dispatch,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      disposed = true;
      listeners.clear();
      cancel();
    },
  };
}
