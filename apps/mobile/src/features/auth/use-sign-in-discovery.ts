import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useFocusEffect } from "expo-router";
import { focusManager, onlineManager } from "@tanstack/react-query";
import {
  ApiError,
  AuthRuntimeChangedError,
  RequestTimeoutError,
  authService,
  getSocialSignInOptions,
  runWithRequestDeadline,
  type RegistrationStatus,
  type SocialSignInOptions,
} from "@noquitlingo/api";
import { getActionFailureDiagnostics } from "@noquitlingo/shared";
import { refreshMobileQueryConnectivity } from "../../lib/queryLifecycle";
import {
  mobileSocialChannel,
  supportsMobileProvider,
} from "./mobileProviderSignIn";

type Discovery = SocialSignInOptions & { origin: string };

const STATUS_FRESH_MS = 30_000;
const STATUS_TIMEOUT_MS = 5_000;

// One public policy read belongs to the auth stack, not to a screen's focus.
// Never share a challenge response, invitation code or account submission.
export function createRegistrationChecks() {
  let entry:
    | {
        origin: string;
        addAccount: boolean;
        current: () => boolean;
        controller: AbortController;
        request: Promise<RegistrationStatus>;
        result?: { status: RegistrationStatus; at: number };
      }
    | undefined;

  function clear() {
    entry?.controller.abort();
    entry = undefined;
  }

  function lookup(origin: string, addAccount: boolean) {
    return entry?.origin === origin &&
      entry.addAccount === addAccount &&
      entry.current()
      ? entry
      : undefined;
  }

  function peek(origin: string, addAccount: boolean) {
    const result = lookup(origin, addAccount)?.result;
    if (!result) return null;
    const age = Date.now() - result.at;
    if (age < 0 || age >= STATUS_FRESH_MS) return null;
    // A wait starts when the server answered, not when the form opens.
    return {
      ...result.status,
      retry_after_seconds: Math.max(
        0,
        result.status.retry_after_seconds - age / 1000,
      ),
    };
  }

  function read(origin: string, addAccount: boolean) {
    const cached = peek(origin, addAccount);
    if (cached) return Promise.resolve(cached);
    const existing = lookup(origin, addAccount);
    if (existing && !existing.result) return existing.request;

    clear();
    const controller = new AbortController();
    const current = authService.captureRuntimeGuard();
    const request = runWithRequestDeadline(
      (signal) => authService.checkRegistrationStatus({ origin, signal }),
      STATUS_TIMEOUT_MS,
      controller.signal,
    )
      .then((status) => {
        if (entry?.controller !== controller || !current())
          throw new AuthRuntimeChangedError();
        entry.result = { status, at: Date.now() };
        return status;
      })
      .catch((error) => {
        if (entry?.controller === controller) entry = undefined;
        throw error;
      });
    entry = { origin, addAccount, controller, current, request };
    return request;
  }
  return { read, peek, clear };
}

type RegistrationChecks = ReturnType<typeof createRegistrationChecks>;
export const RegistrationChecksContext =
  createContext<RegistrationChecks | null>(null);

export function useRegistrationChecks() {
  const shared = useContext(RegistrationChecksContext);
  const checks = useMemo(() => shared ?? createRegistrationChecks(), [shared]);
  useEffect(() => {
    if (!shared) return checks.clear;
  }, [checks, shared]);
  return checks;
}

function transientFailure(error: unknown) {
  if (error instanceof ApiError) {
    return (
      [408, 500, 502, 503, 504].includes(error.status) &&
      !error.response?.headers.has("Retry-After")
    );
  }
  return (
    error instanceof TypeError ||
    error instanceof RequestTimeoutError ||
    getActionFailureDiagnostics(error, { operation: "auth.sign_in.discovery" })
      .category === "connection"
  );
}

// A cold launch can precede native connectivity. A reconnect or foreground can
// wake the pending retry, but neither event starts another retry budget.
function waitForRetry(delay: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      if (!onlineManager.isOnline()) refreshMobileQueryConnectivity();
      resume();
    }, delay);
    const offFocus = focusManager.subscribe(resume);
    const offOnline = onlineManager.subscribe(resume);
    signal.addEventListener("abort", resume, { once: true });

    function resume() {
      if (
        !signal.aborted &&
        (!focusManager.isFocused() || !onlineManager.isOnline())
      )
        return;
      clearTimeout(timer);
      offFocus();
      offOnline();
      signal.removeEventListener("abort", resume);
      resolve();
    }
  });
}

async function discover(
  origin: string,
  signal: AbortSignal,
  publish: (options: Discovery) => void,
  checks: RegistrationChecks,
  addAccount: boolean,
) {
  // Share two retries across the public GETs. Never replay a sign-in or
  // rediscover providers just because an older server's email check failed.
  const retryDelays = [1_000, 3_000];
  async function read<T>(request: () => Promise<T>): Promise<T> {
    for (;;) {
      try {
        return await request();
      } catch (error) {
        if (signal.aborted || !transientFailure(error)) throw error;
        const delay = retryDelays.shift();
        if (delay === undefined) throw error;
        await waitForRetry(delay, signal);
        if (signal.aborted) throw error;
      }
    }
  }

  // A fresh sign-in visit can discover that a previously closed server
  // reopened. Do not let an earlier denial hide the new sign-up path.
  const previous = checks.peek(origin, addAccount);
  if (
    previous &&
    !previous.registration_allowed &&
    !previous.invite_signup_available
  )
    checks.clear();

  const channel = mobileSocialChannel();
  let options: SocialSignInOptions | undefined;
  let prefetched: Promise<RegistrationStatus> | undefined;
  if (channel) {
    const providers = read(() =>
      getSocialSignInOptions(origin, channel, signal),
    );
    // Do not delay provider sign-in or override a denial with email policy.
    prefetched = checks.read(origin, addAccount);
    void prefetched.catch(() => {});
    try {
      options = await providers;
    } catch (error) {
      // A missing endpoint can be a legacy server. A denial is not.
      if (!(error instanceof ApiError && error.is(404))) throw error;
    }
  }
  if (signal.aborted) return;
  const supported = await Promise.all(
    (options?.providers ?? []).map(async (name) =>
      (await supportsMobileProvider(name).catch(() => false)) ? name : null,
    ),
  );
  if (signal.aborted) return;
  const result = {
    ...options,
    origin,
    providers: supported.filter((name) => name !== null),
    providerRegistrationAllowed: options?.providerRegistrationAllowed ?? null,
    emailRegistrationAllowed: options?.emailRegistrationAllowed ?? null,
  };
  if (options) publish(result);
  if (result.emailRegistrationAllowed !== null) return;

  const status = await read(() => {
    const request = prefetched ?? checks.read(origin, addAccount);
    prefetched = undefined;
    return request;
  });
  if (!signal.aborted)
    publish({
      ...result,
      emailRegistrationAllowed: status.registration_allowed,
      emailInviteSignupAvailable: status.invite_signup_available === true,
    });
}

export function useSignInDiscovery(origin: string, addAccount: boolean) {
  const checks = useRegistrationChecks();
  const [result, setResult] = useState<Discovery | null>(null);
  useFocusEffect(
    useCallback(() => {
      setResult(null);
      if (!origin) return;
      const controller = new AbortController();
      void discover(
        origin,
        controller.signal,
        setResult,
        checks,
        addAccount,
      ).catch(() => {
        // Password login remains available. Only publish confirmed options.
      });
      return () => controller.abort();
    }, [origin, checks, addAccount]),
  );
  return result?.origin === origin ? result : null;
}
