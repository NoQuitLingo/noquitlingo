import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  authService,
  type EmailVerificationStatus,
} from "@lumoralingo/api";

type Feedback = "sent" | "invalid" | "failed" | "unavailable" | "wait";
type Pending = "status" | "send" | "confirm" | null;
interface Options {
  scope: string | null;
  enabled: boolean;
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
  status: EmailVerificationStatus | null;
  pending: Pending;
  statusFailed: boolean;
  code: string;
  feedback: Feedback | null;
  retryAt: number;
}

/** Connection-local verification state. Never grants client-side AI authority. */
export function useEmailVerification({ scope, enabled, onVerified }: Options) {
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
    setState({
      lifetime: active,
      status: null,
      pending: "status",
      statusFailed: false,
      code: "",
      feedback: null,
      retryAt: 0,
    });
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
                retryAt:
                  status.retry_after_seconds > 0
                    ? instant + status.retry_after_seconds * 1000
                    : 0,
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
  useEffect(() => {
    if (retryAt <= Date.now()) return;
    const timer = setInterval(() => {
      const instant = Date.now();
      setNow(instant);
      if (instant >= retryAt) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [retryAt]);

  const setCode = (value: string) => {
    const active = lifetime.current;
    if (!active?.current() || active.owner !== owner) return;
    setState((previous) =>
      previous?.lifetime === active
        ? {
            ...previous,
            code: value.replace(/[^0-9]/g, "").slice(0, 6),
            feedback: null,
          }
        : previous,
    );
  };

  const perform = async (kind: "send" | "confirm") => {
    const active = lifetime.current;
    if (
      !active?.current() ||
      active.owner !== owner ||
      active.busy ||
      !current?.status?.available ||
      current.status.is_verified
    )
      return;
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
                status: { ...current.status!, is_verified: result.is_verified },
                retryAt:
                  result.retry_after_seconds > 0
                    ? instant + result.retry_after_seconds * 1000
                    : 0,
              }
            : value,
        );
        if (result.is_verified === true)
          await verifiedCallback.current().catch(() => undefined);
      } else {
        const result = await authService.confirmEmailVerification(
          current.code,
          active.controller.signal,
        );
        if (!active.current() || result.is_verified !== true) return;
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
        // Verification already committed. A temporary display refresh failure must
        // not tell the user that confirmation failed or undo the successful state.
        await verifiedCallback.current().catch(() => undefined);
      }
    } catch (error) {
      if (!active.current()) return;
      const feedback: Feedback =
        error instanceof ApiError
          ? error.code === "auth.email.verification.invalid" ||
            error.status === 422
            ? "invalid"
            : error.code === "auth.email.verification.rate.limited"
              ? "wait"
              : error.code === "auth.email.verification.unavailable"
                ? "unavailable"
                : "failed"
          : "failed";
      const seconds =
        error instanceof ApiError &&
        typeof error.params.retry_after_seconds === "number"
          ? Math.min(3600, Math.max(0, error.params.retry_after_seconds))
          : 0;
      const instant = Date.now();
      setNow(instant);
      setState((value) =>
        value?.lifetime === active
          ? {
              ...value,
              feedback,
              ...(seconds ? { retryAt: instant + seconds * 1000 } : {}),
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

  return {
    visible: Boolean(
      enabled &&
      current &&
      (current.status?.available ||
        current.status?.is_verified ||
        current.statusFailed),
    ),
    verified: current?.status?.is_verified === true,
    statusFailed: current?.statusFailed ?? false,
    pending: current?.pending ?? null,
    code: current?.code ?? "",
    feedback: current?.feedback ?? null,
    retrySeconds: Math.max(0, Math.ceil((retryAt - now) / 1000)),
    setCode,
    reload,
    send: () => perform("send"),
    confirm: () => perform("confirm"),
  };
}
