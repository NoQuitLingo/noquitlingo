import {
  compatibility,
  sameRelease,
  sanitizeContext,
  validateDecision,
} from "./catalog";
import type {
  UpdateCheckRequest,
  UpdateCheckResponse,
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
export { compareVersion, isRelease } from "./catalog";

const HOUR = 60 * 60 * 1000;
const CHECK_URL = "https://updates.noquitlingo.com/api/updates/check";
// This anonymous POST must never inherit an account, backend address or headers.
const CHECK_FIELDS: (keyof UpdateCheckRequest)[] = [
  "platform",
  "arch",
  "distribution",
  "channel",
  "installed_version",
  "installed_build",
  "deployment",
  "backend_version",
  "minimum_client_version",
  "minimum_server_version",
];

class CheckFailure extends Error {
  constructor(
    readonly issue: "limited" | "network" | "unavailable",
    readonly retryAt?: number,
  ) {
    super("Update check failed");
  }
}

function checkResponse(response: Response) {
  if (response.redirected || response.url !== CHECK_URL)
    throw new CheckFailure("unavailable");
  if (response.status === 200) return;
  const retry = response.headers.get("retry-after");
  const reset = response.headers.get("x-ratelimit-reset");
  if (
    response.status === 429 ||
    (response.status === 403 &&
      response.headers.get("x-ratelimit-remaining") === "0")
  ) {
    const now = Date.now();
    const until =
      retry === null
        ? Number(reset) * 1000
        : /^\d+$/.test(retry)
          ? now + Number(retry) * 1000
          : Date.parse(retry);
    throw new CheckFailure(
      "limited",
      until > now && until <= now + 24 * HOUR ? until : undefined,
    );
  }
  throw new CheckFailure("unavailable");
}

function readPreferences(raw: unknown): UpdatePreferences {
  const saved = raw as Partial<UpdatePreferences> | null;
  const { highestRevision = 0 } = saved ?? {};
  if (!Number.isSafeInteger(highestRevision) || highestRevision < 0)
    throw new Error("Invalid saved update revision");
  return {
    automatic: saved?.automatic !== false,
    channel: saved?.channel === "preview" ? "preview" : "stable",
    lastCheck: typeof saved?.lastCheck === "number" ? saved.lastCheck : 0,
    highestRevision,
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
  let retryAt: number | undefined;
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
    issue: undefined,
    retryAt: undefined,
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
  let writes = Promise.resolve(true);
  function save(change: Partial<UpdatePreferences>) {
    const next = { ...prefs, ...change };
    prefs = next;
    writes = writes
      .then(async () => {
        await options.savePreferences(next);
        return true;
      })
      .catch(() => {
        if (!disposed && prefs === next)
          emit({ ...empty, phase: "error", issue: "preferences" });
        return false;
      });
    return writes;
  }

  function cancel() {
    active?.abort();
    active = undefined;
    checking = undefined;
    offer = null;
  }

  async function discover(
    input: UpdateCheckRequest,
    operation: AbortController,
  ) {
    const lastCheck = Date.now();
    const { signal } = operation;
    const timeout = setTimeout(() => operation.abort(), 12_000);
    let result: UpdateCheckResponse;
    let proof;
    let received = false;
    try {
      const response = await options.fetch(CHECK_URL, {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
        body: JSON.stringify(input, CHECK_FIELDS),
        signal,
      });
      received = true;
      checkResponse(response);
      result = await response.json();
      proof = await validateDecision(input, result);
      if (
        active !== operation ||
        signal.aborted ||
        (proof && proof.revision < prefs.highestRevision)
      )
        throw new Error("Stale update decision");
    } catch (error) {
      if (active === operation) {
        if (error instanceof CheckFailure) retryAt = error.retryAt;
        await save({ lastCheck });
      }
      if (error instanceof CheckFailure) throw error;
      throw new CheckFailure(
        !received || signal.aborted ? "network" : "unavailable",
      );
    } finally {
      clearTimeout(timeout);
    }

    // Persist the installation-wide high-water mark before exposing any offer.
    const saved = await save({
      lastCheck,
      highestRevision: proof?.revision ?? prefs.highestRevision,
    });
    if (
      !saved ||
      signal.aborted ||
      (proof && proof.expiresAt <= Date.now() / 1000)
    )
      throw new Error("Update decision unavailable");
    return { result, proof };
  }

  function check(fromUser: boolean): Promise<UpdateState> {
    if (checking) {
      manual ||= fromUser;
      return checking;
    }
    const start = Date.now();
    if (retryAt && retryAt > start) {
      return Promise.resolve(
        emit({
          ...empty,
          phase: fromUser ? "error" : "idle",
          issue: "limited",
          retryAt,
        }),
      );
    }
    retryAt = undefined;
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
    checking = Promise.resolve().then(async () => {
      try {
        const { result, proof } = await discover(input, operation);
        if (active !== operation) return state;
        offer = result.recommended;
        const delay = prefs.laterUntil - start;
        const suppressed =
          prefs.laterVersion === offer?.version &&
          delay > 0 &&
          delay <= 24 * HOUR;
        const { status } = result;
        const incompatible =
          status === "client_too_old" || status === "server_too_old";
        const unpublished =
          input.platform !== "android" &&
          result.latest_version === null &&
          !incompatible;
        emit({
          phase: offer ? "available" : unpublished ? "unpublished" : "current",
          compatibility:
            incompatible || (status === "unknown" && !unpublished)
              ? status
              : compatibility(input),
          version: offer?.version ?? null,
          mandatory: result.mandatory,
          prompt: !!offer && (manual || result.mandatory || !suppressed),
          channels: result.enabled_channels,
          notes: proof?.notes ?? [],
          latestVersion: result.latest_version,
          latestMinimumServerVersion: result.latest_minimum_server_version,
        });
      } catch (error) {
        if (active === operation)
          emit({
            phase: manual ? "error" : "idle",
            issue: error instanceof CheckFailure ? error.issue : "unavailable",
            retryAt,
          });
      } finally {
        if (active === operation) {
          active = undefined;
          checking = undefined;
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
    const approved = offer;
    const operation = new AbortController();
    active = operation;
    emit({ phase: "downloading", prompt: false });
    const recheck = async () => {
      const { result, proof } = await discover(request(), operation);
      if (
        active !== operation ||
        !proof ||
        !result.recommended ||
        !sameRelease(approved, result.recommended)
      )
        throw new Error("Update no longer available");
      return proof.expiresAt;
    };
    try {
      // A prompt may be old, and a release may be withdrawn during a long
      // download. Recheck both before transfer and before native handoff.
      await recheck();
      if (active !== operation) return state;
      await options.install(
        approved,
        operation.signal,
        async () => {
          const expiresAt = await recheck();
          return () => {
            if (active !== operation || expiresAt <= Date.now() / 1000)
              throw new Error("Update authorization expired");
            emit({ phase: "installing" });
          };
        },
        (phase) => {
          if (active === operation) emit({ phase });
        },
      );
      // Android returns after opening system confirmation. Desktop restarts.
      if (active === operation && options.target.platform === "android")
        emit({ phase: "available" });
    } catch (error) {
      if (active === operation) {
        offer = null;
        emit({
          ...empty,
          phase: "error",
          issue: error instanceof CheckFailure ? error.issue : "install",
          retryAt,
        });
      }
    } finally {
      if (active === operation) active = undefined;
    }
    return state;
  }

  async function dispatch(command: UpdateCommand): Promise<UpdateState> {
    if (
      disposed ||
      state.phase === "installing" ||
      state.phase === "restarting"
    )
      return state;
    if (
      (state.phase === "downloading" || state.phase === "verifying") &&
      (command.type === "check" ||
        (options.target.platform !== "android" &&
          command.type !== "context" &&
          command.type !== "startup"))
    )
      return state;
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
        return check(true);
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
