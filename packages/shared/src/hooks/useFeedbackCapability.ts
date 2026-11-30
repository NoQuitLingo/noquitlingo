import { useEffect, useState } from "react";
import {
  authService,
  feedbackApi,
  type FeedbackCapability,
} from "@lumoralingo/api";

/** Fail closed on old/self-hosted servers; network failures remain retryable in the form. */
export function useFeedbackCapability(scope: string | null) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{
    scope: string | null;
    data: FeedbackCapability | null;
    error: boolean;
    retrying: boolean;
  }>({ scope, data: null, error: false, retrying: false });
  useEffect(() => {
    const controller = new AbortController();
    const current = authService.captureRuntimeGuard();
    setState((previous) => ({
      scope,
      data: null,
      error: false,
      retrying:
        previous.scope === scope && (previous.error || previous.retrying),
    }));
    if (scope) {
      void (async () => {
        try {
          const data = await feedbackApi.capability(controller.signal);
          if (!controller.signal.aborted) {
            const admitted = current();
            setState({
              scope,
              data: admitted ? data : null,
              error: !admitted,
              retrying: false,
            });
          }
        } catch {
          // Retirement cannot authorize stale data, but must leave a retryable
          // state rather than an indefinitely loading form for the same owner.
          if (!controller.signal.aborted)
            setState({ scope, data: null, error: true, retrying: false });
        }
      })();
    }
    return () => controller.abort();
  }, [scope, attempt]);
  return {
    data: state.scope === scope ? state.data : null,
    error: state.scope === scope && state.error,
    retrying: state.scope === scope && state.retrying,
    reload: () => {
      if (!state.retrying) setAttempt((value) => value + 1);
    },
  };
}
