import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, authService } from "@noquitlingo/api";

/** Countdown is advisory; backend counters remain authoritative across reloads. */
export function useRetryCountdown(scope: string, initialSeconds = 0) {
  const state = useRef({ scope, failures: 0, until: 0 });
  if (state.current.scope !== scope)
    state.current = { scope, failures: 0, until: 0 };
  const [now, setNow] = useState(Date.now);
  const [until, setUntil] = useState(0);
  const wait = useCallback((seconds: number) => {
    const instant = Date.now();
    state.current.until = Math.max(
      state.current.until,
      instant + Math.max(0, seconds) * 1000,
    );
    setNow(instant);
    setUntil(state.current.until);
    return Math.ceil((state.current.until - instant) / 1000);
  }, []);
  useEffect(() => {
    if (initialSeconds > 0) wait(initialSeconds);
  }, [scope, initialSeconds, wait]);
  useEffect(() => {
    if (until <= Date.now()) {
      // The app can be suspended between recording the wait and this effect.
      if (until) setNow(until);
      return;
    }
    const timer = setInterval(() => {
      const instant = Date.now();
      setNow(instant);
      if (instant >= until) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [until]);
  const fail = useCallback(
    (error?: unknown) => {
      state.current.failures = Math.min(3, state.current.failures + 1);
      const seconds =
        error instanceof ApiError &&
        typeof error.params.retry_after_seconds === "number"
          ? error.params.retry_after_seconds
          : [60, 120, 300][state.current.failures - 1]!;
      return wait(seconds);
    },
    [wait],
  );
  return {
    retrySeconds: Math.max(0, Math.ceil((state.current.until - now) / 1000)),
    wait,
    fail,
  };
}

/** A widget failure can add a server wait, but can never produce security proof. */
export function useSecurityRetry(
  scope: string,
  attempt: number,
  origin?: string,
  reportFailure?: () => void,
) {
  const countdown = useRetryCountdown(scope);
  const [revision, setRevision] = useState(0);
  const key = `${scope}\u0000${origin ?? ""}\u0000${attempt}\u0000${revision}`;
  const [phase, setPhase] = useState<{
    key: string;
    status: "loading" | "ready" | "waiting" | "failed";
  }>({ key: "", status: "loading" });
  const active = useRef<{
    key: string;
    current: () => boolean;
    controller: AbortController;
    failed: boolean;
  } | null>(null);
  const wait = countdown.wait;
  const fail = countdown.fail;
  useEffect(() => {
    const controller = new AbortController();
    const runtimeCurrent = authService.captureRuntimeGuard();
    const owner = {
      key,
      controller,
      failed: false,
      current: () =>
        !controller.signal.aborted &&
        active.current === owner &&
        runtimeCurrent(),
    };
    active.current = owner;
    setPhase({ key, status: "loading" });
    void authService.getSecurityRetry(controller.signal, origin).then(
      (result) => {
        if (!owner.current()) return;
        const seconds = result.retry_after_seconds ?? 0;
        wait(seconds);
        setPhase({ key, status: seconds > 0 ? "waiting" : "ready" });
      },
      () => {
        if (!owner.current()) return;
        fail();
        setPhase({ key, status: "failed" });
      },
    );
    return () => controller.abort();
  }, [key, origin, wait, fail]);
  const failure = useCallback(() => {
    const owner = active.current;
    if (!owner?.current() || owner.failed) return;
    owner.failed = true;
    setPhase({ key: owner.key, status: "failed" });
    // Hold the UI immediately, even if the failure-report request cannot connect.
    fail();
    // A dismissible sheet can hand the report to its longer-lived form.
    if (reportFailure) return reportFailure();
    void authService
      .reportSecurityFailure(owner.controller.signal, origin)
      .then(
        (result) => {
          if (owner.current()) wait(result.retry_after_seconds ?? 60);
        },
        () => undefined,
      );
  }, [fail, origin, reportFailure, wait]);
  return {
    ready:
      phase.key === key &&
      phase.status === "ready" &&
      countdown.retrySeconds === 0,
    loading: phase.key !== key || phase.status === "loading",
    // A pre-existing pause still requires an explicit retry, but it isn't a
    // failed challenge: the widget hasn't even opened yet.
    blocked:
      phase.key === key &&
      (phase.status === "waiting" || phase.status === "failed")
        ? phase.status
        : null,
    retrySeconds: countdown.retrySeconds,
    failure,
    retry: () => {
      // Check the actual deadline on tap, even before the next timer tick.
      if (wait(0) === 0) setRevision((value) => value + 1);
    },
  };
}
