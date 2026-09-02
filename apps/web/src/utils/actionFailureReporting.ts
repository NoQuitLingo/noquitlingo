import {
  getActionFailureDiagnostics,
  getActionFailureFeedback,
  type ActionFailureDiagnosticContext,
  type ActionFailureDiagnostics,
  type ActionFailureFallback,
  type ActionFailureFeedback,
} from "@lumoralingo/shared";

export function reportWebActionFailure(
  failure: unknown,
  context: ActionFailureDiagnosticContext,
): ActionFailureDiagnostics {
  const diagnostics = getActionFailureDiagnostics(failure, context);
  if (diagnostics.category === "cancelled") return diagnostics;

  const log = diagnostics.severity === "error" ? console.error : console.warn;
  log(`[${diagnostics.event}]`, diagnostics);
  return diagnostics;
}

export function resolveWebActionFailure(
  failure: unknown,
  fallback: ActionFailureFallback,
  context: ActionFailureDiagnosticContext,
): ActionFailureFeedback {
  reportWebActionFailure(failure, context);
  return getActionFailureFeedback(failure, fallback);
}
