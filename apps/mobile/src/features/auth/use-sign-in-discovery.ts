import { useCallback, useState } from "react";
import { useFocusEffect } from "expo-router";
import { focusManager, onlineManager } from "@tanstack/react-query";
import {
  ApiError,
  RequestTimeoutError,
  authService,
  getSocialSignInOptions,
  type SocialSignInOptions,
} from "@lumoralingo/api";
import { getActionFailureDiagnostics } from "@lumoralingo/shared";
import { refreshMobileQueryConnectivity } from "../../lib/queryLifecycle";
import {
  mobileSocialChannel,
  supportsMobileProvider,
} from "./mobileProviderSignIn";

type Discovery = SocialSignInOptions & { origin: string };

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

  const channel = mobileSocialChannel();
  let options: SocialSignInOptions | undefined;
  if (channel) {
    try {
      options = await read(() =>
        getSocialSignInOptions(origin, channel, signal),
      );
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

  const status = await read(() =>
    authService.checkRegistrationStatus({ origin, signal }),
  );
  if (!signal.aborted)
    publish({
      ...result,
      emailRegistrationAllowed: status.registration_allowed,
      emailInviteSignupAvailable: status.invite_signup_available === true,
    });
}

export function useSignInDiscovery(origin: string) {
  const [result, setResult] = useState<Discovery | null>(null);
  useFocusEffect(
    useCallback(() => {
      setResult(null);
      if (!origin) return;
      const controller = new AbortController();
      void discover(origin, controller.signal, setResult).catch(() => {
        // Password login remains available. Only publish confirmed options.
      });
      return () => controller.abort();
    }, [origin]),
  );
  return result?.origin === origin ? result : null;
}
