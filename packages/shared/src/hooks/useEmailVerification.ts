import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  RequestTimeoutError,
  authService,
  type EmailVerificationStatus,
  type RegistrationStatus,
} from "@noquitlingo/api";

type Feedback =
  "sent" | "invalid" | "exhausted" | "failed" | "unavailable" | "wait";
type Pending = "status" | "send" | "confirm" | null;
interface Options {
  scope: string | null;
  enabled: boolean;
  required?: boolean;
  onVerified: () => Promise<unknown>;
}
interface Lifetime {
  owner: object;
  controller: AbortController;
  current: () => boolean;
  busy: boolean;
}
interface State {
  lifetime: Lifetime;
  scope: string;
  status: EmailVerificationStatus | null;
  pending: Pending;
  statusFailed: boolean;
  code: string;
  feedback: Feedback | null;
  retryAt: number;
  confirmRetryAt: number;
  sendFailures: number;
  confirmFailures: number;
}

const fallbackRetrySeconds = {
  send: [60, 120, 300],
  confirm: [0, 60, 60],
} as const;

const deadline = (seconds: number | undefined, now: number) =>
  seconds && seconds > 0 ? now + seconds * 1000 : 0;

async function confirmCode(code: string, active: Lifetime) {
  const { signal } = active.controller;
  try {
    const result = await authService.confirmEmailVerification(code, signal);
    if (result?.is_verified === true) return result;
  } catch (error) {
    const interrupted =
      error instanceof RequestTimeoutError ||
      error instanceof TypeError || // fetch transport failure
      error instanceof SyntaxError || // incomplete JSON
      (error instanceof ApiError &&
        (error.status === 408 || error.isServerError()) &&
        error.code !== "auth.email.verification.unavailable");
    if (!interrupted) throw error;
  }
  // The write may have committed even though its reply was lost. Reconcile
  // once against the same account, never by submitting the code again.
  if (!active.current()) return;
  return authService.getEmailVerificationStatus(signal);
}

/** Account-scoped UI state; only the backend can grant learning access. */
export function useEmailVerification({
  scope,
  enabled,
  required = false,
  onVerified,
}: Options) {
  const [revision, setRevision] = useState(0);
  const owner = useMemo(
    () => ({ scope, enabled, revision }),
    [scope, enabled, revision],
  );
  const lifetime = useRef<Lifetime | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [now, setNow] = useState(Date.now);
  const verifiedCallback = useRef(onVerified);
  verifiedCallback.current = onVerified;
  const reload = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    if (!enabled) return;
    return authService.subscribeAccessToken(reload);
  }, [enabled, reload]);

  useEffect(() => {
    if (!enabled || !scope) return;
    const controller = new AbortController();
    const runtimeCurrent = authService.captureRuntimeGuard();
    const active: Lifetime = {
      owner,
      controller,
      current: () =>
        !controller.signal.aborted &&
        lifetime.current === active &&
        runtimeCurrent(),
      busy: true,
    };
    lifetime.current = active;
    setState((previous) => ({
      lifetime: active,
      scope,
      status:
        previous?.scope === scope && previous.status?.is_verified
          ? previous.status
          : null,
      pending: "status",
      statusFailed: false,
      code: previous?.scope === scope ? previous.code : "",
      feedback: null,
      retryAt: 0,
      confirmRetryAt: 0,
      sendFailures: previous?.scope === scope ? previous.sendFailures : 0,
      confirmFailures: previous?.scope === scope ? previous.confirmFailures : 0,
    }));
    void authService.getEmailVerificationStatus(controller.signal).then(
      (status) => {
        if (!active.current()) return;
        active.busy = false;
        const instant = Date.now();
        setNow(instant);
        setState((value) =>
          value?.lifetime === active
            ? {
                ...value,
                status,
                pending: null,
                feedback:
                  status.code_active &&
                  status.attempts_remaining === 3 &&
                  !status.verification_retry_after_seconds
                    ? "sent"
                    : value.feedback,
                retryAt: deadline(status.retry_after_seconds, instant),
                confirmRetryAt: deadline(
                  status.verification_retry_after_seconds,
                  instant,
                ),
              }
            : value,
        );
        if (status.is_verified === true)
          void verifiedCallback.current().catch(() => undefined);
      },
      () => {
        if (!active.current()) return;
        active.busy = false;
        setState((value) =>
          value?.lifetime === active
            ? {
                ...value,
                pending: null,
                statusFailed: true,
                feedback: "failed",
              }
            : value,
        );
      },
    );
    return () => controller.abort();
  }, [enabled, scope, owner]);

  const current =
    state?.lifetime.owner === owner && state.lifetime.current() ? state : null;
  const retryAt = current?.retryAt ?? 0;
  const confirmRetryAt = current?.confirmRetryAt ?? 0;
  useEffect(() => {
    const lastDeadline = Math.max(retryAt, confirmRetryAt);
    if (lastDeadline <= Date.now()) return;
    const timer = setInterval(() => {
      const instant = Date.now();
      setNow(instant);
      if (instant >= lastDeadline) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [retryAt, confirmRetryAt]);

  const setCode = (value: string) => {
    const active = lifetime.current;
    if (!active?.current() || active.owner !== owner) return;
    setState((previous) =>
      previous?.lifetime === active
        ? {
            ...previous,
            code: value.replace(/[^0-9]/g, "").slice(0, 6),
            feedback: previous.feedback === "exhausted" ? "exhausted" : null,
          }
        : previous,
    );
  };

  const perform = async (
    kind: "send" | "confirm",
    token: string | null = null,
  ) => {
    const active = lifetime.current;
    if (
      !active?.current() ||
      active.owner !== owner ||
      active.busy ||
      !current?.status ||
      current.status.is_verified
    )
      return;
    if (
      kind === "send" &&
      (!current.status.available || current.retryAt > Date.now())
    )
      return;
    if (kind === "confirm" && current.confirmRetryAt > Date.now()) return;
    if (kind === "confirm" && !/^[0-9]{6}$/.test(current.code)) {
      setState((value) =>
        value?.lifetime === active ? { ...value, feedback: "invalid" } : value,
      );
      return;
    }
    active.busy = true;
    setState((value) =>
      value?.lifetime === active
        ? { ...value, pending: kind, feedback: null }
        : value,
    );
    try {
      if (kind === "send") {
        const result = await authService.sendEmailVerification(
          active.controller.signal,
          token,
        );
        if (!active.current()) return;
        const instant = Date.now();
        setNow(instant);
        setState((value) =>
          value?.lifetime === active
            ? {
                ...value,
                code: "",
                feedback: result.is_verified ? null : "sent",
                status: {
                  ...current.status!,
                  is_verified: result.is_verified,
                  code_active: !result.is_verified,
                  attempts_remaining: 3,
                },
                retryAt: deadline(result.retry_after_seconds, instant),
                // A resend does not clear the wrong-code retry deadline.
              }
            : value,
        );
        if (result.is_verified === true)
          await verifiedCallback.current().catch(() => undefined);
      } else {
        const result = await confirmCode(current.code, active);
        if (!active.current()) return;
        if (result?.is_verified !== true)
          throw new Error("Email verification not confirmed");
        setState((value) =>
          value?.lifetime === active
            ? {
                ...value,
                code: "",
                feedback: null,
                status: { ...current.status!, is_verified: true },
              }
            : value,
        );
        await verifiedCallback.current().catch(() => undefined);
      }
    } catch (error) {
      if (!active.current()) return;
      const api = error instanceof ApiError ? error : null;
      const attempts =
        typeof api?.params.attempts_remaining === "number"
          ? api.params.attempts_remaining
          : undefined;
      const feedback: Feedback =
        api?.code === "auth.email.verification.invalid"
          ? attempts === 0
            ? "exhausted"
            : "invalid"
          : api?.status === 422
            ? "invalid"
            : api?.status === 429
              ? "wait"
              : api?.code === "auth.email.verification.unavailable"
                ? "unavailable"
                : "failed";
      const waits = fallbackRetrySeconds[kind];
      const failures = Math.min(
        waits.length,
        (kind === "send" ? current.sendFailures : current.confirmFailures) + 1,
      );
      const seconds =
        typeof api?.params.retry_after_seconds === "number"
          ? Math.max(0, api.params.retry_after_seconds)
          : waits[failures - 1]!;
      const instant = Date.now();
      setNow(instant);
      setState((value) =>
        value?.lifetime === active
          ? {
              ...value,
              feedback,
              ...(kind === "send"
                ? {
                    sendFailures: failures,
                    retryAt: deadline(seconds, instant),
                  }
                : {
                    confirmFailures: failures,
                    confirmRetryAt: deadline(seconds, instant),
                  }),
              ...(attempts !== undefined
                ? {
                    status: {
                      ...value.status!,
                      attempts_remaining: attempts,
                      code_active:
                        api?.params.code_active === false
                          ? false
                          : (value.status?.code_active ?? true),
                    },
                  }
                : {}),
            }
          : value,
      );
    } finally {
      active.busy = false;
      if (active.current())
        setState((value) =>
          value?.lifetime === active ? { ...value, pending: null } : value,
        );
    }
  };

  const status = current?.status;
  const challengeSettings: RegistrationStatus | null = status
    ? {
        registration_allowed: true,
        message: "",
        retry_after_seconds: 0,
        email_verification_required: required,
        turnstile_required: status.turnstile_required,
        turnstile_site_key: status.turnstile_site_key,
        challenge_page_url: status.challenge_page_url,
      }
    : null;
  return {
    visible: Boolean(
      enabled &&
      current &&
      (required ||
        status?.available ||
        status?.is_verified ||
        current.statusFailed),
    ),
    verified: status?.is_verified === true,
    available: status?.available === true,
    statusFailed: current?.statusFailed ?? false,
    pending: current?.pending ?? null,
    code: current?.code ?? "",
    feedback: current?.feedback ?? null,
    retrySeconds: Math.max(0, Math.ceil((retryAt - now) / 1000)),
    confirmRetrySeconds: Math.max(0, Math.ceil((confirmRetryAt - now) / 1000)),
    attemptsRemaining: status?.attempts_remaining,
    codeActive: status?.code_active !== false,
    challengeSettings,
    setCode,
    reload,
    send: (token: string | null = null) => perform("send", token),
    confirm: () => perform("confirm"),
  };
}
